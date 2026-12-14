import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';
import { DATA_DIR } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DB_PATH = path.join(DATA_DIR, 'rb.sqlite');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS regionals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'regional',
  cost_center TEXT,
  address TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT,
  phone_number TEXT,
  bank_account_number TEXT,
  bank_name TEXT,
  role TEXT NOT NULL DEFAULT 'regional',
  regional_id INTEGER REFERENCES regionals(id),
  title TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT NOT NULL,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  header TEXT,
  nature TEXT
);

CREATE TABLE IF NOT EXISTS approval_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  regional_id INTEGER NOT NULL REFERENCES regionals(id) ON DELETE CASCADE,
  level INTEGER NOT NULL,
  title TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'approver',
  user_id INTEGER REFERENCES users(id),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  regional_id INTEGER NOT NULL REFERENCES regionals(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  period TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  saldo_awal REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  requested_amount REAL NOT NULL DEFAULT 0,
  approved_amount REAL NOT NULL DEFAULT 0,
  approved_amount_set INTEGER NOT NULL DEFAULT 0,
  approved_week1 REAL,
  approved_week2 REAL,
  approved_week3 REAL,
  approved_week4 REAL,
  note TEXT,
  submitted_at TEXT,
  decided_at TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS submission_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  uraian TEXT NOT NULL,
  account_code TEXT,
  keterangan TEXT,
  week1 REAL NOT NULL DEFAULT 0,
  week2 REAL NOT NULL DEFAULT 0,
  week3 REAL NOT NULL DEFAULT 0,
  week4 REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS submission_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  level INTEGER NOT NULL,
  title TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'approver',
  approver_user_id INTEGER REFERENCES users(id),
  approver_name TEXT,
  signature_data TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  acted_at TEXT
);

CREATE TABLE IF NOT EXISTS journals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  regional_id INTEGER NOT NULL REFERENCES regionals(id),
  journal_no TEXT,
  date TEXT NOT NULL,
  account_code TEXT,
  uraian TEXT NOT NULL,
  keterangan TEXT,
  pemberi TEXT,
  penerima TEXT,
  employee_code TEXT,
  project_code TEXT,
  project_name TEXT,
  po_number TEXT,
  method TEXT,
  flow TEXT NOT NULL DEFAULT 'credit',
  debit REAL NOT NULL DEFAULT 0,
  credit REAL NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS employees (
  code TEXT,
  name TEXT NOT NULL,
  category TEXT
);

CREATE TABLE IF NOT EXISTS projects (
  code TEXT,
  type TEXT,
  regional TEXT,
  year TEXT,
  site TEXT,
  site_id TEXT,
  operator TEXT,
  po_number TEXT,
  purchase_name TEXT,
  amount REAL,
  status TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS email_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS email_approval_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  approval_id INTEGER NOT NULL REFERENCES submission_approvals(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_status ON email_outbox(status, id);
CREATE INDEX IF NOT EXISTS idx_email_approval_token ON email_approval_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_email_approval_pending ON email_approval_tokens(approval_id, used_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  user_name TEXT,
  action TEXT,
  entity TEXT,
  entity_id TEXT,
  detail TEXT,
  created_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_submissions_regional ON submissions(regional_id, period);
CREATE INDEX IF NOT EXISTS idx_journals_regional_date ON journals(regional_id, date);
CREATE INDEX IF NOT EXISTS idx_journal_account ON journals(account_code);
CREATE INDEX IF NOT EXISTS idx_employee_code ON employees(code);
`);

/* Migrasi nilai pengajuan yang dipenuhi per minggu */
{
  const cols = db.prepare('PRAGMA table_info(submissions)').all().map((c) => c.name);
  if (!cols.includes('approved_amount_set')) db.exec('ALTER TABLE submissions ADD COLUMN approved_amount_set INTEGER NOT NULL DEFAULT 0');
  for (const col of ['approved_week1', 'approved_week2', 'approved_week3', 'approved_week4']) {
    if (!cols.includes(col)) db.exec(`ALTER TABLE submissions ADD COLUMN ${col} REAL`);
  }
  db.exec('UPDATE submissions SET approved_amount_set = 1 WHERE approved_amount > 0 AND COALESCE(approved_amount_set, 0) = 0');
}

/* Migrasi ringan untuk database yang sudah ada */
{
  const cols = db.prepare('PRAGMA table_info(journals)').all().map((c) => c.name);
  if (!cols.includes('employee_code')) {
    db.exec('ALTER TABLE journals ADD COLUMN employee_code TEXT');
  }
  db.exec(`UPDATE journals SET employee_code = (
      SELECT e.code FROM employees e
      WHERE lower(e.name) = lower(journals.penerima) AND e.code LIKE '01.%'
      ORDER BY e.code LIMIT 1
    )
    WHERE (employee_code IS NULL OR employee_code = '') AND penerima IS NOT NULL AND penerima <> ''`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_journal_employee ON journals(employee_code)');
}

/* Migrasi pengguna (pembatasan menu & tautan karyawan) */
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('menu_access')) db.exec('ALTER TABLE users ADD COLUMN menu_access TEXT');
  if (!cols.includes('employee_code')) db.exec('ALTER TABLE users ADD COLUMN employee_code TEXT');
  if (!cols.includes('phone_number')) db.exec('ALTER TABLE users ADD COLUMN phone_number TEXT');
  if (!cols.includes('bank_account_number')) db.exec('ALTER TABLE users ADD COLUMN bank_account_number TEXT');
  if (!cols.includes('bank_name')) db.exec('ALTER TABLE users ADD COLUMN bank_name TEXT');
  db.exec(`UPDATE users SET employee_code = (
      SELECT e.code FROM employees e
      WHERE lower(e.name) = lower(users.name) AND e.code LIKE '01.%'
      ORDER BY e.code LIMIT 1
    )
    WHERE (employee_code IS NULL OR employee_code = '')`);
}

/* Migrasi karyawan (kolom tambahan) */
{
  const cols = db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name);
  if (!cols.includes('position')) db.exec('ALTER TABLE employees ADD COLUMN position TEXT');
  if (!cols.includes('phone')) db.exec('ALTER TABLE employees ADD COLUMN phone TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_user_employee ON users(employee_code)');
}

/* Migrasi menu Buku Besar Project untuk pengguna yang sudah punya akses jurnal */
{
  const done = db.prepare("SELECT value FROM settings WHERE key = 'menu_project_v1'").get();
  if (!done) {
    const rows = db.prepare("SELECT id, menu_access FROM users WHERE COALESCE(menu_access, '') <> ''").all();
    const upd = db.prepare('UPDATE users SET menu_access = ? WHERE id = ?');
    for (const row of rows) {
      let keys = null;
      try { keys = JSON.parse(row.menu_access); } catch { keys = null; }
      if (!Array.isArray(keys) || !keys.includes('jurnal') || keys.includes('buku-besar-project')) continue;
      keys.push('buku-besar-project');
      upd.run(JSON.stringify(keys), row.id);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('menu_project_v1', '1')").run();
  }
}

/* Migrasi menu Daftar Proyek untuk pengguna yang sudah memiliki akses transaksi */
{
  const done = db.prepare("SELECT value FROM settings WHERE key = 'menu_project_list_v1'").get();
  if (!done) {
    const rows = db.prepare("SELECT id, menu_access FROM users WHERE COALESCE(menu_access, '') <> ''").all();
    const upd = db.prepare('UPDATE users SET menu_access = ? WHERE id = ?');
    for (const row of rows) {
      let keys = null;
      try { keys = JSON.parse(row.menu_access); } catch { keys = null; }
      if (!Array.isArray(keys) || keys.includes('master-project')) continue;
      if (!keys.some((key) => ['pengajuan', 'persetujuan', 'jurnal'].includes(key))) continue;
      keys.push('master-project');
      upd.run(JSON.stringify(keys), row.id);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('menu_project_list_v1', '1')").run();
  }
}

/* Migrasi menu transaksi terbaru untuk hak akses lama */
{
  const done = db.prepare("SELECT value FROM settings WHERE key = 'menu_transaction_addons_v2'").get();
  if (!done) {
    const rows = db.prepare("SELECT id, menu_access FROM users WHERE COALESCE(menu_access, '') <> ''").all();
    const upd = db.prepare('UPDATE users SET menu_access = ? WHERE id = ?');
    for (const row of rows) {
      let keys = null;
      try { keys = JSON.parse(row.menu_access); } catch { keys = null; }
      if (!Array.isArray(keys)) continue;
      if (!keys.some((key) => ['pengajuan', 'persetujuan', 'jurnal'].includes(key))) continue;
      for (const key of ['buku-besar-project', 'master-project']) {
        if (!keys.includes(key)) keys.push(key);
      }
      upd.run(JSON.stringify(keys), row.id);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('menu_transaction_addons_v2', '1')").run();
  }
}

/* Migrasi nota / bukti transaksi jurnal */
{
  const cols = db.prepare('PRAGMA table_info(journals)').all().map((c) => c.name);
  if (!cols.includes('nota_name')) db.exec('ALTER TABLE journals ADD COLUMN nota_name TEXT');
  if (!cols.includes('nota_path')) db.exec('ALTER TABLE journals ADD COLUMN nota_path TEXT');
  if (!cols.includes('nota_mime')) db.exec('ALTER TABLE journals ADD COLUMN nota_mime TEXT');
  if (!cols.includes('nota_size')) db.exec('ALTER TABLE journals ADD COLUMN nota_size INTEGER');
  if (!cols.includes('nota_drive_url')) db.exec('ALTER TABLE journals ADD COLUMN nota_drive_url TEXT');
}

/* Migrasi alur approval — approver diambil dari daftar karyawan */
{
  const cols = db.prepare('PRAGMA table_info(approval_steps)').all().map((c) => c.name);
  if (!cols.includes('employee_code')) db.exec('ALTER TABLE approval_steps ADD COLUMN employee_code TEXT');
  if (!cols.includes('approver_name')) db.exec('ALTER TABLE approval_steps ADD COLUMN approver_name TEXT');

  // Perbaikan satu kali: tahap Admin Keuangan / PM Regional harus menunjuk user regional yang sama.
  const repaired = db.prepare("SELECT value FROM settings WHERE key = 'approval_region_fix_v1'").get();
  if (!repaired) {
    const bad = db.prepare(`
      SELECT a.id, a.role, a.regional_id
      FROM approval_steps a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.role IN ('admin_reg', 'regional')
        AND (a.user_id IS NULL OR u.regional_id IS NULL OR u.regional_id <> a.regional_id)
    `).all();
    const fix = db.prepare('UPDATE approval_steps SET user_id = ?, employee_code = ?, approver_name = ? WHERE id = ?');
    for (const row of bad) {
      const u = db.prepare('SELECT id, employee_code, name FROM users WHERE role = ? AND regional_id = ? AND active = 1 ORDER BY id LIMIT 1')
        .get(row.role, row.regional_id);
      if (u) fix.run(u.id, u.employee_code || null, u.name, row.id);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('approval_region_fix_v1', '1')").run();
  }

  db.exec(`UPDATE approval_steps SET employee_code = (
      SELECT u.employee_code FROM users u WHERE u.id = approval_steps.user_id
    )
    WHERE (employee_code IS NULL OR employee_code = '') AND user_id IS NOT NULL`);
  db.exec(`UPDATE approval_steps SET approver_name = (
      SELECT u.name FROM users u WHERE u.id = approval_steps.user_id
    )
    WHERE (approver_name IS NULL OR approver_name = '') AND user_id IS NOT NULL`);

  const acols = db.prepare('PRAGMA table_info(submission_approvals)').all().map((c) => c.name);
  if (!acols.includes('approver_employee_code')) db.exec('ALTER TABLE submission_approvals ADD COLUMN approver_employee_code TEXT');
  if (!acols.includes('signature_data')) db.exec('ALTER TABLE submission_approvals ADD COLUMN signature_data TEXT');
  db.exec(`UPDATE submission_approvals SET approver_employee_code = (
      SELECT u.employee_code FROM users u WHERE u.id = submission_approvals.approver_user_id
    )
    WHERE (approver_employee_code IS NULL OR approver_employee_code = '') AND approver_user_id IS NOT NULL`);
}

/* Migrasi tanda tangan profil pengguna */
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('signature_data')) db.exec('ALTER TABLE users ADD COLUMN signature_data TEXT');
}

/* Normalisasi alur approval standar 4 tahap untuk semua regional */
{
  const done = db.prepare("SELECT value FROM settings WHERE key = 'approval_flow_v2'").get();
  if (!done) {
    const regionRows = db.prepare('SELECT id FROM regionals ORDER BY id').all();
    const userForRegional = (role, regionalId) => db.prepare(
      'SELECT id, name, employee_code FROM users WHERE role = ? AND regional_id = ? AND active = 1 ORDER BY id LIMIT 1'
    ).get(role, regionalId);
    const anyUser = (role) => db.prepare(
      'SELECT id, name, employee_code FROM users WHERE role = ? AND active = 1 ORDER BY id LIMIT 1'
    ).get(role);
    const employeeName = (code) => {
      if (!code) return null;
      const row = db.prepare('SELECT name FROM employees WHERE code = ?').get(code);
      return row ? row.name : null;
    };
    const del = db.prepare('DELETE FROM approval_steps WHERE regional_id = ?');
    const ins = db.prepare(`
      INSERT INTO approval_steps (regional_id, level, title, role, user_id, employee_code, approver_name, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `);
    const approver = anyUser('approver');
    const gmOps = anyUser('gm_ops');
    tx(() => {
      for (const region of regionRows) {
        const adm = userForRegional('admin_reg', region.id);
        const pm = userForRegional('regional', region.id);
        del.run(region.id);
        const chain = [
          { level: 1, title: 'Dibuat oleh Admin Keuangan Reg', role: 'admin_reg', user: adm },
          { level: 2, title: 'Diperiksa oleh PM Regional masing-masing', role: 'regional', user: pm },
          { level: 3, title: 'Diketahui oleh Head Finance', role: 'finance head office', user: finance },
          { level: 4, title: 'Disetujui oleh Direktur', role: 'approver Head Office', user: approver },
        ];
        for (const step of chain) {
          const code = step.user?.employee_code || null;
          const name = employeeName(code) || step.user?.name || null;
          ins.run(region.id, step.level, step.title, step.role, step.user?.id ?? null, code, name);
        }
      }
      db.prepare("INSERT INTO settings (key, value) VALUES ('approval_flow_v2', '1')").run();
    });
  }
}

/* Riwayat file Excel yang pernah diimpor (fitur muat ulang data) */
db.exec(`
CREATE TABLE IF NOT EXISTS journal_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  regional_id INTEGER,
  created_by INTEGER,
  created_at TEXT,
  last_imported_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_journal_imports_created ON journal_imports(created_at);
`);
{
  const cols = db.prepare('PRAGMA table_info(journal_imports)').all().map((c) => c.name);
  if (!cols.includes('sheet_name')) db.exec('ALTER TABLE journal_imports ADD COLUMN sheet_name TEXT');
}

/* Folder arsip nota Google Drive */
{
  const row = db.prepare("SELECT value FROM settings WHERE key = 'nota_drive_folder'").get();
  if (!row) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('nota_drive_folder', ?)")
      .run('https://drive.google.com/drive/folders/1hGGbr_DGD_wPZkYASiahVtnd7ihdk9d7');
  }
}

export const nowIso = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);
export const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function audit(user, action, entity, entityId, detail = '') {
  db.prepare(
    `INSERT INTO audit_log (user_id, user_name, action, entity, entity_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(user?.id ?? null, user?.name ?? 'system', action, entity, String(entityId ?? ''), detail, nowIso());
}

export function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value ?? ''));
}

export function countRows(table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

export function initDatabase() {
  if (countRows('users') === 0) {
    seedDatabase();
  }
}

/* ------------------------------------------------------------------ */
/* Seed                                                                */
/* ------------------------------------------------------------------ */

function loadSeedJson() {
  const file = path.join(__dirname, 'seed-data.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REGIONS = [
  { code: 'HO', name: 'Head Office', type: 'head_office', cost_center: '0111.01', address: 'Jl. Soekarno Hatta, Bandung' },
  { code: 'JABAR', name: 'Regional Jawa Barat', type: 'regional', cost_center: '0112.01', address: 'Bandung, Jawa Barat' },
  { code: 'JATENG', name: 'Regional Jawa Tengah', type: 'regional', cost_center: '0112.02', address: 'Semarang, Jawa Tengah' },
  { code: 'JATIM', name: 'Regional Jawa Timur', type: 'regional', cost_center: '0112.04', address: 'Surabaya, Jawa Timur' },
  { code: 'BALINUSRA', name: 'Regional Bali Nusra', type: 'regional', cost_center: '0112.04', address: 'Denpasar, Bali' },
  { code: 'SUMBAGSEL', name: 'Regional Sumbagsel', type: 'regional', cost_center: '0112.03', address: 'Palembang, Sumatera Selatan' },
  { code: 'KALIMANTAN', name: 'Regional Kalimantan', type: 'regional', cost_center: '0112.05', address: 'Balikpapan, Kalimantan Timur' },
];

const SEED_USERS = [
  { username: 'admin', name: 'Administrator', role: 'admin', region: 'HO', title: 'Administrator Sistem', password: 'admin123' },
  { username: 'finance', name: 'Okeu Nur Andini P', role: 'finance', region: 'HO', title: 'Project Finance', password: 'finance123' },
  { username: 'approver', name: 'Cecep Kanda', role: 'approver', region: 'HO', title: 'Direktur', password: 'approver123' },
  { username: 'gmdev', name: 'Arief Nugroho', role: 'gm_dev', region: 'HO', title: 'GM Development', password: 'gmdev123' },
  { username: 'gmops', name: 'Irawan Setiadi', role: 'gm_ops', region: 'HO', title: 'GM Operasional', password: 'gmops123' },
  { username: 'keu.ho', name: 'Seri Wahyuni', role: 'admin_reg', region: 'HO', title: 'Admin Keuangan Head Office', password: 'keu123' },
  { username: 'jabar', name: 'Acep Hilman Murdiansyah', role: 'regional', region: 'JABAR', title: 'PM Regional Jawa Barat', password: 'jabar123' },
  { username: 'jateng', name: 'Andy Wilyam', role: 'regional', region: 'JATENG', title: 'PM Regional Jawa Tengah', password: 'jateng123' },
  { username: 'jatim', name: 'Cecep Arip S (Asep)', role: 'regional', region: 'JATIM', title: 'PM Regional Jawa Timur', password: 'jatim123' },
  { username: 'balinusra', name: 'Aditya Khaerul Akmal', role: 'regional', region: 'BALINUSRA', title: 'PM Regional Bali Nusra', password: 'balinusra123' },
  { username: 'sumbagsel', name: 'Doddi ridwansyah', role: 'regional', region: 'SUMBAGSEL', title: 'PM Regional Sumbagsel', password: 'sumbagsel123' },
  { username: 'kalimantan', name: 'Yono suryono', role: 'regional', region: 'KALIMANTAN', title: 'PM Regional Kalimantan', password: 'kalimantan123' },
  { username: 'headoffice', name: 'Riska Fauziah', role: 'regional', region: 'HO', title: 'PM Regional Head Office', password: 'headoffice123' },
  { username: 'keu.jabar', name: 'Admin Keuangan Jawa Barat', role: 'admin_reg', region: 'JABAR', title: 'Admin Keuangan Regional', password: 'jabar123' },
  { username: 'keu.jateng', name: 'Admin Keuangan Jawa Tengah', role: 'admin_reg', region: 'JATENG', title: 'Admin Keuangan Regional', password: 'jateng123' },
  { username: 'keu.jatim', name: 'Admin Keuangan Jawa Timur', role: 'admin_reg', region: 'JATIM', title: 'Admin Keuangan Regional', password: 'jatim123' },
  { username: 'keu.balinusra', name: 'Admin Keuangan Bali Nusra', role: 'admin_reg', region: 'BALINUSRA', title: 'Admin Keuangan Regional', password: 'balinusra123' },
  { username: 'keu.sumbagsel', name: 'Admin Keuangan Sumbagsel', role: 'admin_reg', region: 'SUMBAGSEL', title: 'Admin Keuangan Regional', password: 'sumbagsel123' },
  { username: 'keu.kalimantan', name: 'Admin Keuangan Kalimantan', role: 'admin_reg', region: 'KALIMANTAN', title: 'Admin Keuangan Regional', password: 'kalimantan123' },
];

const SUBMISSION_SEED = [
  {
    region: 'JABAR', username: 'jabar', period: '2026-11', status: 'approved', saldo: 12500000,
    approved: 51000000, submittedDaysAgo: 9, approvedLevels: 2,
    items: [
      ['Gaji / Manajemen Proyek Regional', '10-216.02.01', 'Gaji tim proyek + tunjangan', 4500000, 4500000, 4500000, 4500000],
      ['BBM, Parkir, Tol & Transport Lokal', '10-216.02.06', 'Operasional survey & supervisi', 1200000, 1500000, 1300000, 1500000],
      ['Sewa Mess & Site Office', '10-216.02.07', 'Sewa mess Cimahi dan site office', 3000000, 3000000, 3000000, 3000000],
      ['Upah Tenaga Harian', '10-213.02.01', 'Upah harian tim instalasi', 5000000, 6000000, 5000000, 6000000],
      ['Transportasi Material', '10-212.04.01', 'Ongkos angkut material ke site', 1000000, 1500000, 1000000, 500000],
      ['ATK, Copy, Pos dan Materai', '10-222.02.03', 'Kebutuhan administrasi regional', 500000, 500000, 500000, 500000],
    ],
  },
  {
    region: 'JABAR', username: 'jabar', period: '2026-10', status: 'approved', saldo: 6500000,
    approved: 50000000, submittedDaysAgo: 34, approvedLevels: 2,
    items: [
      ['Upah Pek. Galian berikut pemasangan HDPE', '10-213.01.01', 'Paket Cimahi - Padalarang', 8000000, 9000000, 8000000, 9000000],
      ['Kabel FO', '10-212.01.01', 'Pengadaan kabel FO 24 core', 6000000, 4000000, 5000000, 3000000],
      ['Transportasi Material', '10-212.04.01', 'Distribusi material gudang - site', 2000000, 2000000, 2000000, 2000000],
      ['Asuransi Proyek (Premi Surety, Performance Bond)', '10-211.03', 'Premi asuransi paket proyek', 3000000, 0, 0, 0],
    ],
  },
  {
    region: 'JATENG', username: 'jateng', period: '2026-11', status: 'submitted', saldo: 8000000,
    submittedDaysAgo: 2, approvedLevels: 0,
    items: [
      ['Gaji / Manajemen Proyek Regional', '10-216.02.01', 'Gaji tim proyek Semarang', 3000000, 3000000, 3000000, 3000000],
      ['BBM, Parkir, Tol & Transport Lokal', '10-216.02.06', 'Operasional survey Purwokerto', 1500000, 1500000, 1500000, 1500000],
      ['Sewa Mess & Site Office', '10-216.02.07', 'Sewa mess Pemalang', 2500000, 2500000, 2500000, 2500000],
      ['Upah Tenaga Harian', '10-213.02.01', 'Upah harian tim galian', 4000000, 4500000, 4000000, 4500000],
      ['ATK, Copy, Pos dan Materai', '10-222.02.03', 'Administrasi kantor regional', 750000, 750000, 750000, 750000],
    ],
  },
  {
    region: 'JATIM', username: 'jatim', period: '2026-11', status: 'submitted', saldo: 12000000,
    submittedDaysAgo: 5, approvedLevels: 1,
    items: [
      ['Gaji / Manajemen Proyek Regional', '10-216.02.01', 'Gaji tim proyek Surabaya', 3500000, 3500000, 3500000, 3500000],
      ['Material Utama - Kabel FO', '10-212.01.01', 'Material paket Jatim', 6000000, 6000000, 5000000, 5000000],
      ['Upah Tenaga Harian', '10-213.02.01', 'Upah harian instalasi', 5000000, 5000000, 5000000, 5000000],
      ['Transportasi Material', '10-212.04.01', 'Mob-demob material', 2000000, 2000000, 2000000, 2000000],
      ['Listrik & PDAM', '10-222.02.05', 'Tagihan kantor regional', 2000000, 2000000, 2000000, 2000000],
    ],
  },
  {
    region: 'BALINUSRA', username: 'balinusra', period: '2026-11', status: 'draft', saldo: 5000000,
    items: [
      ['Gaji / Manajemen Proyek Regional', '10-216.02.01', 'Gaji tim proyek Denpasar', 3000000, 3000000, 3000000, 3000000],
      ['Sewa Kendaraan Operasional', '10-216.02.07', 'Sewa kendaraan survey', 2500000, 2500000, 2500000, 2500000],
      ['Upah Tenaga Harian', '10-213.02.01', 'Upah tim harian', 3500000, 3500000, 3500000, 3500000],
      ['Koordinasi dan Jamuan Makan', '10-216.02.08', 'Koordinasi dengan mitra lokal', 1000000, 1000000, 1000000, 1000000],
    ],
  },
  {
    region: 'SUMBAGSEL', username: 'sumbagsel', period: '2026-10', status: 'approved', saldo: 4000000,
    approved: 35000000, submittedDaysAgo: 40, approvedLevels: 2,
    items: [
      ['Upah Pek. Penanaman Tiang', '10-213.01.05', 'Paket Palembang - Ogan Ilir', 6000000, 6000000, 6000000, 6000000],
      ['HDPE / Subduct', '10-212.01.02', 'Pengadaan subduct', 5000000, 4000000, 4000000, 3000000],
      ['Perijinan & SITAC', '10-211.02.05', 'Pengurusan ijin lintasan', 2500000, 0, 0, 0],
      ['Transportasi Material', '10-212.04.01', 'Distribusi material site', 2000000, 2000000, 2000000, 2000000],
    ],
  },
  {
    region: 'KALIMANTAN', username: 'kalimantan', period: '2026-10', status: 'rejected', saldo: 3000000,
    submittedDaysAgo: 20, approvedLevels: 1, rejectNote: 'Anggaran melebihi pagu regional bulan ini. Mohon revisi menjadi maksimal Rp 40.000.000.',
    items: [
      ['Upah Pek. Galian berikut pemasangan HDPE', '10-213.01.01', 'Paket Balikpapan - Samarinda', 10000000, 10000000, 10000000, 10000000],
      ['Kabel FO', '10-212.01.01', 'Pengadaan kabel FO', 7000000, 7000000, 6000000, 6000000],
      ['Sewa Alat', '10-214.01', 'Sewa alat berat', 4000000, 4000000, 4000000, 4000000],
    ],
  },
  {
    region: 'HO', username: 'headoffice', period: '2026-11', status: 'submitted', saldo: 25000000,
    submittedDaysAgo: 1, approvedLevels: 0,
    items: [
      ['Keperluan RT Kantor Pusat', '10-216.01.01', 'Kebutuhan rumah tangga kantor', 5000000, 5000000, 5000000, 5000000],
      ['Biaya Adm. Bank / Provisi', '10-216.01.04', 'Biaya administrasi rekening', 2000000, 2000000, 2000000, 2000000],
      ['Komunikasi (Telephone, Faximile & Internet)', '10-216.02.04', 'Internet kantor pusat', 6000000, 6000000, 6000000, 6000000],
      ['Perjalanan Dinas', '10-216.02.02', 'Perjalanan dinas direksi & finance', 8000000, 8000000, 8000000, 8000000],
      ['Jasa Profesional', '10-222.01.07', 'Konsultan pajak & audit', 10000000, 10000000, 10000000, 10000000],
    ],
  },
];

const REGIONAL_PIC = {
  JABAR: 'Acep Hilman Murdiansyah',
  JATENG: 'Andy Wilyam',
  JATIM: 'Cecep Arip S (Asep)',
  BALINUSRA: 'Aditya Khaerul Akmal',
  SUMBAGSEL: 'Doddi ridwansyah',
  KALIMANTAN: 'Yono suryono',
  HO: 'Riska Fauziah',
};

export function seedDatabase({ reset = false } = {}) {
  if (reset) {
    db.exec(`
      DELETE FROM submission_approvals; DELETE FROM submission_items; DELETE FROM submissions;
      DELETE FROM journals; DELETE FROM sessions; DELETE FROM approval_steps; DELETE FROM users;
      DELETE FROM regionals; DELETE FROM accounts; DELETE FROM employees; DELETE FROM projects;
      DELETE FROM audit_log; DELETE FROM settings;
      DELETE FROM sqlite_sequence;
    `);
  }
  const seed = loadSeedJson();
  const ts = nowIso();

  tx(() => {
    // Regionals
    const insRegion = db.prepare(
      'INSERT INTO regionals (code, name, type, cost_center, address, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
    );
    const regionIds = {};
    for (const r of REGIONS) {
      regionIds[r.code] = Number(insRegion.run(r.code, r.name, r.type, r.cost_center, r.address, ts).lastInsertRowid);
    }

    // Users
    const insUser = db.prepare(
      'INSERT INTO users (username, name, email, role, regional_id, title, active, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
    );
    const userIds = {};
    for (const u of SEED_USERS) {
      const email = `${u.username}@raihbintang.co.id`;
      userIds[u.username] = Number(
        insUser.run(u.username, u.name, email, u.role, regionIds[u.region], u.title, hashPassword(u.password), ts).lastInsertRowid
      );
    }
    const adminId = userIds.admin;

    // Alur approval 4 tahap per regional:
    // 1. Dibuat oleh Admin Keuangan Regional (otomatis terisi saat diajukan)
    // 2. Diperiksa oleh PM Regional
    // 3. Diketahui oleh Head Finance
    // 4. Disetujui oleh Direktur
    const insStep = db.prepare(
      'INSERT INTO approval_steps (regional_id, level, title, role, user_id, active) VALUES (?, ?, ?, ?, ?, 1)'
    );
    const stepChain = (regionCode) => {
      const adm = SEED_USERS.find((u) => u.region === regionCode && u.role === 'admin_reg');
      const pm = SEED_USERS.find((u) => u.region === regionCode && u.role === 'regional');
      return [
        { level: 1, title: 'Dibuat oleh Admin Keuangan Reg', role: 'admin_reg', uid: userIds[adm?.username] },
        { level: 2, title: 'Diperiksa oleh PM Regional masing-masing', role: 'regional', uid: userIds[pm?.username] },
        { level: 3, title: 'Diketahui oleh Head Finance', role: 'finance head office', uid: userIds.finance },
        { level: 4, title: 'Disetujui oleh Direktur', role: 'approver Head Office ', uid: userIds.direktur },
      ];
    };
    for (const r of REGIONS) {
      const rid = regionIds[r.code];
      for (const st of stepChain(r.code)) insStep.run(rid, st.level, st.title, st.role, st.uid);
    }

    // Accounts, employees, projects
    const insAccount = db.prepare('INSERT OR IGNORE INTO accounts (code, name, header, nature) VALUES (?, ?, ?, ?)');
    for (const a of seed.accounts) insAccount.run(a.code, a.name, a.header, a.nature);

    const insEmp = db.prepare('INSERT INTO employees (code, name, category) VALUES (?, ?, ?)');
    for (const e of seed.employees) insEmp.run(e.code, e.name, e.category);

    const insProject = db.prepare(
      'INSERT INTO projects (code, type, regional, year, site, site_id, operator, po_number, purchase_name, amount, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const p of seed.projects) {
      insProject.run(p.code, p.type, p.regional, p.year, p.site, p.site_id, p.operator, p.po_number, p.purchase_name, p.amount, p.status);
    }

    // Settings
    setSetting('company_name', seed.company);
    setSetting('tagline', seed.tagline);
    setSetting('address', 'Bandung - Indonesia');
    setSetting('app_name', 'Aplikasi Pengajuan Anggaran & Jurnal');

    // Submissions
    const insSub = db.prepare(
      `INSERT INTO submissions
        (number, regional_id, user_id, period, status, saldo_awal, total_amount, requested_amount, approved_amount, note, submitted_at, decided_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insItem = db.prepare(
      `INSERT INTO submission_items (submission_id, line_no, uraian, account_code, keterangan, week1, week2, week3, week4)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insAppr = db.prepare(
      `INSERT INTO submission_approvals (submission_id, level, title, role, approver_user_id, approver_name, status, note, acted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const counters = {};
    const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

    for (const s of SUBMISSION_SEED) {
      const rid = regionIds[s.region];
      const key = `${s.region}-${s.period}`;
      counters[key] = (counters[key] || 0) + 1;
      const number = `PGJ/${s.region}/${s.period}/${String(counters[key]).padStart(3, '0')}`;
      const total = s.items.reduce((sum, it) => sum + it[3] + it[4] + it[5] + it[6], 0);
      const requested = Math.max(0, total - Number(s.saldo || 0));
      const approved = s.approved != null ? s.approved : 0;
      const submittedAt = s.status === 'draft' ? null : daysAgo(s.submittedDaysAgo ?? 3);
      const decidedAt = s.status === 'approved' || s.status === 'rejected' ? daysAgo((s.submittedDaysAgo ?? 3) - 2) : null;
      const note = s.status === 'rejected' ? s.rejectNote : null;

      // Pengajuan regional dibuat oleh Admin Keuangan Regional masing-masing.
      const creator = SEED_USERS.find((u) => u.region === s.region && u.role === 'admin_reg')
        || SEED_USERS.find((u) => u.username === s.username);
      const subId = Number(
        insSub.run(
          number, rid, userIds[creator.username], s.period, s.status, Number(s.saldo || 0),
          total, requested, s.status === 'approved' ? approved : 0, note,
          submittedAt, decidedAt, daysAgo((s.submittedDaysAgo ?? 3) + 4), ts
        ).lastInsertRowid
      );
      s.items.forEach((it, idx) => insItem.run(subId, idx + 1, it[0], it[1], it[2], it[3], it[4], it[5], it[6]));

      if (s.status !== 'draft') {
        const steps = stepChain(s.region).map((st) => ({
          ...st,
          name: st.role === 'admin_reg'
            ? creator.name
            : SEED_USERS.find((u) => userIds[u.username] === st.uid)?.name || st.title,
        }));
        steps.forEach((st, idx) => {
          let status = 'pending';
          let sNote = null;
          if (st.role === 'admin_reg') status = 'approved';
          if (idx < (s.approvedLevels || 0)) status = 'approved';
          if (s.status === 'approved') status = 'approved';
          if (s.status === 'rejected' && idx === Math.max(1, s.approvedLevels || 0)) {
            status = 'rejected';
            sNote = s.rejectNote;
          }
          insAppr.run(
            subId, st.level, st.title, st.role, st.uid, st.name, status, sNote,
            status === 'pending' ? null : daysAgo(Math.max(0, (s.submittedDaysAgo ?? 3) - idx))
          );
        });
      }
    }

    // Head office journal — data asli dari buku jurnal
    const insJournal = db.prepare(
      `INSERT INTO journals (regional_id, journal_no, date, account_code, uraian, keterangan, pemberi, penerima, employee_code, project_code, project_name, po_number, method, flow, debit, credit, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const seq = {};
    for (const j of seed.headOfficeJournals) {
      const ym = j.date.slice(0, 7).replace('-', '');
      const k = `HO-${ym}`;
      seq[k] = (seq[k] || 0) + 1;
      const no = `JM/HO/${ym}/${String(seq[k]).padStart(4, '0')}`;
      const flow = j.debit > 0 ? 'debit' : 'credit';
      const u = String(j.uraian || '');
      const method = /kasbon|\bUM\b/i.test(u) ? 'Kasbon' : /tunai|cash/i.test(u) ? 'Tunai' : 'Transfer';
      insJournal.run(
        regionIds.HO, no, j.date, j.account, u, j.account_name, 'Head Office', j.penerima || '-',
        j.penerima_code || null, null, null, null, method, flow, j.debit, j.credit, adminId, ts
      );
    }

    // Jurnal pemakaian regional (data contoh realistis)
    const usageAccounts = [
      ['10-216.02.01', 'Gaji / Manajemen Proyek Regional', 'Pembayaran gaji tim proyek'],
      ['10-216.02.06', 'BBM, Parkir, Tol & Transport Lokal', 'Operasional kendaraan tim'],
      ['10-216.02.07', 'Sewa Mess & Site Office', 'Sewa mess dan site office'],
      ['10-213.02.01', 'Upah Tenaga Harian', 'Upah harian tenaga kerja'],
      ['10-212.04.01', 'Transportasi Material', 'Ongkos angkut material'],
      ['10-222.02.03', 'ATK, Copy, Pos dan Materai', 'Kebutuhan administrasi'],
      ['10-222.02.04', 'Komunikasi (Telephone, Faximile & Internet)', 'Internet dan telepon kantor'],
      ['10-222.02.05', 'Listrik & PDAM', 'Tagihan listrik dan air'],
      ['10-214.05', 'Transportasi Alat (Mob-demob alat, dll)', 'Mob-demob alat kerja'],
      ['10-216.02.08', 'Koordinasi dan Jamuan Makan (Evaluasi)', 'Koordinasi dengan mitra'],
      ['10-225.03.02', 'Uang Muka Proyek (Kas Beredar/Kasbon)', 'Kasbon pelaksanaan'],
      ['10-211.02.05', 'SITAC', 'Pengurusan perijinan lintasan'],
    ];
    const methods = ['Transfer', 'Transfer', 'Tunai', 'Kasbon'];
    const employeePool = seed.employees.filter((e) => /^01\.\d{2}\.\d{3}$/.test(String(e.code || '')));
    let journalSeedId = 1000;
    for (const r of REGIONS) {
      if (r.code === 'HO') continue;
      const rid = regionIds[r.code];
      const rnd = mulberry32(journalSeedId++);
      const pic = REGIONAL_PIC[r.code] || 'Regional';
      const picEmp = employeePool.find((e) => e.name === pic);
      const months = ['2026-09', '2026-10', '2026-11'];
      let opening = 280000000 + Math.floor(rnd() * 220000000);
      let jseq = 0;
      const add = (date, account, uraian, keterangan, flow, amount, method, recipient = null) => {
        const ym = date.slice(0, 7).replace('-', '');
        jseq += 1;
        insJournal.run(
          rid, `JM/${r.code}/${ym}/${String(jseq).padStart(4, '0')}`, date, account, uraian, keterangan,
          'Head Office', recipient?.name || 'Head Office', recipient?.code || null,
          null, null, null, method, flow, flow === 'debit' ? amount : 0, flow === 'credit' ? amount : 0,
          userIds[SEED_USERS.find((u) => u.region === r.code && u.role === 'regional')?.username || 'admin'], ts
        );
      };
      add('2026-09-01', '10-110', 'Saldo awal kas regional', 'Saldo awal periode', 'debit', opening, 'Transfer');
      for (const m of months) {
        const [yy, mm] = m.split('-').map(Number);
        const now = new Date();
        const maxDay = (yy === now.getFullYear() && mm === now.getMonth() + 1) ? Math.max(2, now.getDate() - 1) : 28;
        const txCount = 14 + Math.floor(rnd() * 5);
        for (let i = 0; i < txCount; i += 1) {
          const day = 2 + Math.floor(rnd() * Math.max(1, maxDay - 1));
          const date = `${yy}-${String(mm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const acc = usageAccounts[Math.floor(rnd() * usageAccounts.length)];
          const amount = Math.round((500000 + rnd() * 11500000) / 50000) * 50000;
          const recipient = rnd() < 0.35 && picEmp ? picEmp : employeePool[Math.floor(rnd() * employeePool.length)];
          add(date, acc[0], acc[1], acc[2], 'credit', amount, methods[Math.floor(rnd() * methods.length)], recipient);
        }
        if (m !== '2026-09') {
          const topup = 120000000 + Math.floor(rnd() * 100000000);
          add(`${yy}-${String(mm).padStart(2, '0')}-03`, '10-110', 'Penerimaan dana regional dari Head Office', 'Top up kas regional', 'debit', topup, 'Transfer');
        }
      }
    }

    // Anggaran bulanan disetujui — diselaraskan dengan realisasi jurnal tiap regional
    const budgetMonths = ['2026-09', '2026-10', '2026-11'];
    const budgetLines = [
      ['Gaji / Manajemen Proyek Regional', '10-216.02.01', 'Alokasi gaji, tunjangan & manajemen proyek', 0.32],
      ['BBM, Parkir, Tol & Transport Lokal', '10-216.02.06', 'Operasional kendaraan, perjalanan & survey', 0.16],
      ['Upah Tenaga Harian', '10-213.02.01', 'Upah harian pelaksanaan pekerjaan', 0.24],
      ['Sewa Mess & Site Office', '10-216.02.07', 'Sewa mess, kendaraan & site office', 0.15],
      ['ATK, Listrik, Komunikasi & Administrasi', '10-222.02.03', 'Biaya administrasi dan operasional kantor', 0.13],
    ];
    const stamp = (m, day, hour = 8) => `${m}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
    for (const r of REGIONS) {
      const rid = regionIds[r.code];
      const regionalUser = SEED_USERS.find((u) => u.region === r.code && u.role === 'regional');
      const uid = userIds[regionalUser?.username || 'admin'];
      for (const m of budgetMonths) {
        const used = db.prepare(
          'SELECT COALESCE(SUM(credit), 0) AS c FROM journals WHERE regional_id = ? AND substr(date, 1, 7) = ?'
        ).get(rid, m).c;
        if (!used) continue;
        const approved = Math.ceil((used * 1.25) / 5000000) * 5000000;
        const key = `${r.code}-${m}`;
        counters[key] = (counters[key] || 0) + 1;
        const number = `PGJ/${r.code}/${m}/${String(counters[key]).padStart(3, '0')}`;
        const subId = Number(insSub.run(
          number, rid, uid, m, 'approved', 0, approved, approved, approved,
          'Alokasi anggaran operasional bulanan yang telah disetujui Head Office.',
          stamp(m, 4), stamp(m, 5, 10), stamp(m, 3), stamp(m, 5, 10)
        ).lastInsertRowid);

        const raw = budgetLines.map((b) => Math.round((approved * b[3]) / 50000) * 50000);
        raw[raw.length - 1] += approved - raw.reduce((a, b) => a + b, 0);
        budgetLines.forEach((b, idx) => {
          const amount = raw[idx];
          const w = Math.floor(amount / 4 / 50000) * 50000;
          insItem.run(subId, idx + 1, b[0], b[1], b[2], w, w, w, amount - w * 3);
        });
        const chain = stepChain(r.code);
        chain.forEach((st, idx) => {
          const approverName = st.role === 'admin_reg'
            ? (regionalUser?.name || st.title)
            : SEED_USERS.find((u) => userIds[u.username] === st.uid)?.name || st.title;
          insAppr.run(subId, st.level, st.title, st.role, st.uid, approverName,
            'approved', idx === 0 ? 'Dibuat dan diajukan' : 'Disetujui', stamp(m, 3 + idx, 9 + idx));
        });
      }
    }
  });
}
