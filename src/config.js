import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const APP_DIR = path.join(__dirname, '..');
export const BUNDLED_DATA_DIR = path.join(APP_DIR, 'data');

function resolveDataDir(value) {
  let dir = String(value || '').trim();
  if (dir === '~') dir = os.homedir();
  else if (dir.startsWith('~/') || dir.startsWith('~\\')) dir = path.join(os.homedir(), dir.slice(2));
  return path.resolve(dir);
}

// Di Hostinger/Niagahoster, kode berada di .../hbuilds/current/nodejs dan
// folder build diganti setiap deploy. Simpan data di folder home agar permanen.
const hostingBuild = APP_DIR.split(path.sep).includes('hbuilds');
const fallbackDataDir = hostingBuild
  ? path.join(os.homedir(), 'rb-data-aplikasi-rb')
  : BUNDLED_DATA_DIR;

export const DATA_DIR = process.env.RB_DATA_DIR
  ? resolveDataDir(process.env.RB_DATA_DIR)
  : fallbackDataDir;

function copyBundledData(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    // Jangan salin WAL/SHM: salinan database harus berupa satu file yang konsisten.
    if (entry.name === 'rb.sqlite-wal' || entry.name === 'rb.sqlite-shm') continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyBundledData(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

fs.mkdirSync(DATA_DIR, { recursive: true });

// Di hosting, folder aplikasi bisa diganti saat deploy ulang. Jika RB_DATA_DIR
// diarahkan ke folder permanen dan masih kosong, salin database bawaan paket
// (beserta nota/import) ke folder tersebut satu kali.
const externalData = DATA_DIR !== BUNDLED_DATA_DIR;
const externalDb = path.join(DATA_DIR, 'rb.sqlite');
const bundledDb = path.join(BUNDLED_DATA_DIR, 'rb.sqlite');
const hasExternalDb = fs.existsSync(externalDb) && fs.statSync(externalDb).size > 0;
if (externalData && !hasExternalDb && fs.existsSync(bundledDb)) {
  try {
    copyBundledData(BUNDLED_DATA_DIR, DATA_DIR);
  } catch (err) {
    console.error(`[config] Gagal menyalin data awal ke ${DATA_DIR}: ${err.message}`);
    throw err;
  }
}
