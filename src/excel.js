import zlib from 'node:zlib';

/* ------------------------------------------------------------------ */
/* Pembaca spreadsheet sederhana tanpa dependency (xlsx / csv)         */
/* ------------------------------------------------------------------ */

function readZip(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('File bukan arsip XLSX yang valid');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('Struktur XLSX rusak (central directory)');
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error('Struktur XLSX rusak (local header)');
    const lnlen = buf.readUInt16LE(lho + 26);
    const lelen = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + lnlen + lelen;
    if (!name.endsWith('/')) {
      const raw = buf.subarray(dataStart, dataStart + csize);
      entries.set(name, method === 0 ? raw : zlib.inflateRawSync(raw));
    }
    off += 46 + nlen + elen + clen;
  }
  return entries;
}

function decodeXml(text) {
  return String(text || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

function plainText(xml) {
  const clean = String(xml || '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  const parts = [...clean.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1]));
  return parts.join('');
}

function attr(attrs, name) {
  const m = new RegExp(`${name}="([^"]*)"`).exec(attrs || '');
  return m ? m[1] : null;
}

function colIndex(ref) {
  const letters = String(ref || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!letters) return -1;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function serialToDate(n) {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  return d.toISOString().slice(0, 10);
}

const DATE_FMT_IDS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function formatIsDate(code) {
  if (!code) return false;
  const clean = String(code)
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '');
  return /[dy]/i.test(clean) || /m{1,4}/i.test(clean) && /[dy]/i.test(clean);
}

function readStyles(xml) {
  if (!xml) return { xfs: [], fmts: new Map() };
  const fmts = new Map();
  for (const m of xml.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"[^>]*\/>/g)) {
    fmts.set(Number(m[1]), decodeXml(m[2]));
  }
  const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  const xfs = [];
  if (block) {
    for (const m of block[1].matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)) {
      xfs.push(Number(attr(m[1], 'numFmtId') || 0));
    }
  }
  return { xfs, fmts };
}

function sheetTargets(entries) {
  const get = (name) => (entries.has(name) ? entries.get(name).toString('utf8') : '');
  const workbookXml = get('xl/workbook.xml');
  const relsXml = get('xl/_rels/workbook.xml.rels');
  const relMap = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const id = attr(m[1], 'Id');
    const target = attr(m[1], 'Target');
    if (id && target) relMap.set(id, target);
  }
  const list = [];
  for (const m of workbookXml.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const name = decodeXml(attr(m[1], 'name') || '');
    const rid = attr(m[1], 'r:id') || '';
    let target = relMap.get(rid) || '';
    if (target.startsWith('/')) target = target.slice(1);
    else if (target && !target.startsWith('xl/')) target = `xl/${target}`;
    list.push({ name, path: target });
  }
  return list.filter((s) => s.path);
}

function parseXlsx(buf, options = {}) {
  const entries = readZip(buf);
  const get = (name) => (entries.has(name) ? entries.get(name).toString('utf8') : '');
  const sharedXml = get('xl/sharedStrings.xml');
  const shared = [];
  for (const m of sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(plainText(m[1]));
  const styles = readStyles(get('xl/styles.xml'));
  const names = [...entries.keys()];
  const wanted = String(options.sheetName || '').trim().toLowerCase();
  const sheets = sheetTargets(entries);
  let sheetName = '';
  if (wanted) {
    const match = sheets.find((s) => s.name.toLowerCase() === wanted)
      || sheets.find((s) => s.name.toLowerCase().includes(wanted));
    if (match) sheetName = match.path;
  }
  if (!sheetName) {
    sheetName = names.find((n) => /^xl\/worksheets\/sheet1\.xml$/i.test(n))
      || names.filter((n) => /^xl\/worksheets\/.+\.xml$/i.test(n)).sort()[0];
  }
  if (!sheetName) {
    sheetName = names.find((n) => /^xl\/worksheets\/.+$/.test(n));
  }
  if (!sheetName) throw new Error('Sheet Excel tidak ditemukan');
  if (!entries.has(sheetName)) {
    throw new Error(wanted ? `Sheet "${options.sheetName}" tidak ditemukan di file Excel` : 'Sheet Excel tidak ditemukan');
  }
  const sheetXml = entries.get(sheetName).toString('utf8');
  const dataBlock = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(sheetXml);
  if (!dataBlock) return [];

  const rows = [];
  for (const rowMatch of dataBlock[1].matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowAttrs = rowMatch[1];
    const rowNumber = Number(attr(rowAttrs, 'r') || rows.length + 1);
    const cells = [];
    let cursor = 0;
    for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*?)\/>|<c\b([^>]*?)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1] || cellMatch[2] || '';
      const inner = cellMatch[3] || '';
      const ref = attr(attrs, 'r');
      const idx = ref ? colIndex(ref) : cursor;
      cursor = idx + 1;
      const type = attr(attrs, 't');
      const styleIdx = Number(attr(attrs, 's') || 0);
      let value = '';
      if (type === 'inlineStr') {
        const isBlock = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner);
        value = plainText(isBlock ? isBlock[1] : inner);
      } else {
        const vBlock = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        if (vBlock) {
          const raw = decodeXml(vBlock[1]);
          if (type === 's') value = shared[Number(raw)] ?? '';
          else if (type === 'b') value = raw === '1';
          else if (type === 'str' || type === 'e') value = raw;
          else {
            const n = Number(raw);
            const fmtId = styles.xfs[styleIdx] ?? 14;
            const isDate = DATE_FMT_IDS.has(fmtId) || formatIsDate(styles.fmts.get(fmtId));
            value = Number.isFinite(n) && isDate && n > 1000 ? serialToDate(n) : (Number.isFinite(n) ? n : raw);
          }
        }
      }
      cells[idx] = typeof value === 'string' ? value.trim() : value;
    }
    const compact = [];
    for (let i = 0; i < cells.length; i += 1) compact[i] = cells[i] === undefined ? '' : cells[i];
    if (compact.some((v) => v !== '' && v != null)) {
      compact.__row = rowNumber;
      rows.push(compact);
    }
  }
  return rows;
}

function parseCsv(text) {
  let src = String(text || '').replace(/^\uFEFF/, '');
  if (!src.trim()) return [];
  const firstLine = src.split(/\r?\n/)[0] || '';
  const counts = {
    ';': (firstLine.match(/;/g) || []).length,
    ',': (firstLine.match(/,/g) || []).length,
    '\t': (firstLine.match(/\t/g) || []).length,
  };
  const delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || ';';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delim) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((v) => String(v).trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((v) => String(v).trim() !== '')) rows.push(row);
  return rows;
}

export function parseSpreadsheet(buf, filename = '', options = {}) {
  const ext = String(filename).toLowerCase().split('.').pop();
  if (ext === 'csv' || ext === 'txt') return parseCsv(buf.toString('utf8'));
  if (ext === 'xls' || ext === 'xlsb') {
    throw new Error('Format .xls lama tidak didukung. Simpan file sebagai .xlsx atau .csv');
  }
  if (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b) return parseXlsx(buf, options);
  if (ext === 'xlsx') throw new Error('File XLSX tidak valid');
  return parseCsv(buf.toString('utf8'));
}

export function listSpreadsheetSheets(buf) {
  if (!(buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b)) return [];
  return sheetTargets(readZip(buf)).map((s) => s.name);
}

export const spreadsheetDate = serialToDate;
