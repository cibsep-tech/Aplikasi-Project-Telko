import fs from 'node:fs';
import { parseSpreadsheet } from './excel.js';

/* ------------------------------------------------------------------ */
/* Sinkronisasi daftar project dari sheet "daftar proyek" file Excel   */
/* ------------------------------------------------------------------ */

export const PROJECT_SHEET = 'daftar proyek';

const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

const HEADER_LABELS = new Set([
  'so number', 'nama proyek', 'id', 'no. urut', 'no', 'pekerjaan', 'regional',
  'purchase order number', 'purchase name', 'amount po', 'status site',
]);

function toAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const n = Number(String(value ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function parseProjectSheet(rows = []) {
  let header = -1;
  for (let i = 0; i < Math.min(rows.length, 60); i += 1) {
    const cells = (rows[i] || []).map(norm);
    if (cells.includes('so number') && cells.includes('purchase order number')) {
      header = i;
      break;
    }
  }
  if (header < 0) throw new Error(`Header daftar project (SO Number) tidak ditemukan pada sheet "${PROJECT_SHEET}"`);

  const labels = (rows[header] || []).map(norm);
  const col = (name) => labels.indexOf(name);
  const cCode = col('so number');
  const cType = col('pekerjaan');
  const cRegion = col('regional');
  const cYear = col('tahun');
  const cSiteId = col('site id');
  const cOperator = col('operator');
  const cSite = col('site name');
  const cPo = col('purchase order number');
  const cName = col('purchase name');
  const cAmount = col('amount po');
  const cStatus = col('status site');
  if (cCode < 0) throw new Error(`Kolom SO Number tidak ditemukan pada sheet "${PROJECT_SHEET}"`);

  const text = (row, idx) => (idx >= 0 && row[idx] != null ? String(row[idx]).trim() : '');
  const projects = [];
  for (let i = header + 1; i < rows.length; i += 1) {
    const row = rows[i] || [];
    const code = text(row, cCode);
    if (!code || HEADER_LABELS.has(norm(code))) continue;
    const year = text(row, cYear);
    const poNumber = text(row, cPo);
    if (!/^\d{4}$/.test(year) && !poNumber) continue;
    projects.push({
      code,
      type: text(row, cType),
      regional: text(row, cRegion),
      year,
      site: text(row, cSite),
      site_id: text(row, cSiteId) || null,
      operator: text(row, cOperator) || null,
      po_number: poNumber,
      purchase_name: text(row, cName),
      amount: toAmount(cAmount >= 0 ? row[cAmount] : ''),
      status: text(row, cStatus) || null,
    });
  }
  return projects;
}

/*
 * Baca file Excel dan sinkronkan sheet "daftar proyek". Data yang tidak ada
 * di Excel dipertahankan agar proyek yang ditambahkan manual tidak hilang.
 * Tabel projects hanya data referensi; jurnal menyimpan project_code,
 * project_name, dan po_number sendiri sehingga tetap aman.
 */
export function syncProjects(db, filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  const rows = parseSpreadsheet(buf, filePath, { sheetName: PROJECT_SHEET });
  const projects = parseProjectSheet(rows);
  if (!projects.length) throw new Error(`Sheet "${PROJECT_SHEET}" tidak berisi daftar project`);

  const before = db.prepare('SELECT COUNT(*) AS n FROM projects').get().n;
  db.exec('BEGIN');
  try {
    const find = db.prepare(`SELECT rowid AS id FROM projects
      WHERE lower(code) = lower(?) AND lower(COALESCE(po_number, '')) = lower(?) AND lower(COALESCE(regional, '')) = lower(?)
      ORDER BY rowid LIMIT 1`);
    const insert = db.prepare(`
      INSERT INTO projects (code, type, regional, year, site, site_id, operator, po_number, purchase_name, amount, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const update = db.prepare(`
      UPDATE projects SET code = ?, type = ?, regional = ?, year = ?, site = ?, site_id = ?, operator = ?,
        po_number = ?, purchase_name = ?, amount = ?, status = ? WHERE rowid = ?
    `);
    for (const p of projects) {
      const existing = find.get(p.code, p.po_number, p.regional);
      const values = [p.code, p.type, p.regional, p.year, p.site, p.site_id, p.operator, p.po_number, p.purchase_name, p.amount, p.status];
      if (existing) update.run(...values, existing.id);
      else insert.run(...values);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return {
    source: filePath,
    sheet: PROJECT_SHEET,
    total: projects.length,
    before,
    updated_at: new Date().toISOString(),
  };
}
