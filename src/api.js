import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { APP_DIR, BUNDLED_DATA_DIR, DATA_DIR } from './config.js';
import { db, DB_PATH, tx, nowIso, num, audit, getSetting, setSetting } from './db.js';
import {
  verifyPassword, hashPassword, newToken, tokenFromRequest,
  buildSessionCookie, clearSessionCookie, SESSION_DAYS,
} from './auth.js';
import { parseSpreadsheet } from './excel.js';
import { syncProjects, PROJECT_SHEET } from './projects.js';
import { createZip, readZip, isSafeArchivePath, collectDataFiles } from './backup.js';
import { createXlsx } from './xlsx.js';
import {
  getPublicEmailConfig, updateEmailSettings, sendTestEmail, getEmailQueueStatus,
  getEmailApprovalToken, consumeEmailApprovalToken, invalidateApprovalTokens,
  notifyPendingApproval, notifyRequesterSubmission, notifyRequesterDecision,
} from './email.js';

const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const NOTA_DIR = path.join(UPLOADS_DIR, 'nota');
const IMPORT_DIR = path.join(DATA_DIR, 'imports');
fs.mkdirSync(NOTA_DIR, { recursive: true });
fs.mkdirSync(IMPORT_DIR, { recursive: true });

const NOTA_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf',
};
const DEFAULT_NOTA_DRIVE = 'https://drive.google.com/drive/folders/1hGGbr_DGD_wPZkYASiahVtnd7ihdk9d7';

function cleanDriveUrl(value) {
  const s = String(value ?? '').trim().slice(0, 600);
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    const e = new Error('Link Google Drive harus diawali http:// atau https://');
    e.status = 400;
    throw e;
  }
  return s;
}

function notaExtension(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return NOTA_MIME[ext] ? ext : null;
}

function isSecureRequest(req) {
  if (process.env.COOKIE_SECURE === '1') return true;
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return forwarded === 'https' || Boolean(req.socket.encrypted);
}

/* ------------------------------------------------------------------ */
/* Router helpers                                                      */
/* ------------------------------------------------------------------ */

const routes = [];

function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const regex = new RegExp(
    '^' + pattern.replace(/\/:([A-Za-z_]+)/g, (_, key) => {
      keys.push(key);
      return '/([^/]+)';
    }) + '/?$'
  );
  routes.push({ method, regex, keys, handler, opts });
}

function matchRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.regex.exec(pathname);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    return { route: r, params };
  }
  return null;
}

function json(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload ?? null);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Payload terlalu besar'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Format JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

function readBinaryBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) {
      reject(new Error('Ukuran file backup melebihi batas 250 MB'));
      req.resume();
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Ukuran file backup melebihi batas 250 MB'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ */
/* Session / user helpers                                               */
/* ------------------------------------------------------------------ */

const PUBLIC_USER_FIELDS_SQL = `
  u.signature_data,
  u.id, u.username, u.name, u.email, u.phone_number, u.bank_account_number, u.bank_name,
  u.role, u.regional_id, u.title, u.active,
  u.menu_access, u.employee_code,
  r.name AS regional_name, r.code AS regional_code, r.type AS regional_type
`;

function sessionUser(req) {
  const token = tokenFromRequest(req);
  if (!token) return null;
  const row = db.prepare(`
    SELECT ${PUBLIC_USER_FIELDS_SQL}
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN regionals r ON r.id = u.regional_id
    WHERE s.token = ? AND s.expires_at > ? AND u.active = 1
  `).get(token, nowIso());
  return row || null;
}

const REGIONAL_ROLES = ['regional', 'admin_reg'];
const ROLE_LABELS = {
  admin: 'Administrator',
  admin_reg: 'Admin Keuangan Regional',
  regional: 'PM Regional',
  finance: 'Finance Head Office',
  approver: 'Approver Head Office',
  gm_dev: 'GM Development',
  gm_ops: 'GM Operasional',
};
function isGlobal(user) {
  return !REGIONAL_ROLES.includes(user.role);
}
function isRegional(user) {
  return REGIONAL_ROLES.includes(user.role);
}
function canWriteJournal(user) {
  return ['admin', 'finance', 'regional', 'admin_reg'].includes(user.role);
}

const MENU_LABELS = {
  dashboard: 'Dashboard',
  pengajuan: 'Daftar Pengajuan',
  'pengajuan-baru': 'Buat Pengajuan',
  persetujuan: 'Persetujuan',
  jurnal: 'Jurnal Pemakaian',
  'buku-besar-akun': 'Buku Besar Akun',
  'buku-besar-penerima': 'Buku Besar Penerima',
  'buku-besar-project': 'Buku Besar Project',
  'rincian-pemakaian': 'Rincian Pemakaian',
  rekap: 'Rekap Jurnal',
  'master-regional': 'Master Regional',
  'master-pengguna': 'Pengguna & Akses',
  'master-approval': 'Alur Approval',
  'master-project': 'Daftar Proyek',
  akun: 'Akun & COA',
  karyawan: 'Daftar Karyawan',
  'import-jurnal': 'Import Jurnal Excel',
  'kosongkan-jurnal': 'Kosongkan Jurnal',
  'kosongkan-pengajuan': 'Kosongkan Pengajuan',
  'backup-restore': 'Backup & Restore Data',
  pengaturan: 'Pengaturan',
  profil: 'Profil Saya',
};
const ALL_MENU_KEYS = Object.keys(MENU_LABELS);
const ADMIN_ONLY_MENU_KEYS = [
  'master-regional', 'master-pengguna', 'master-approval', 'import-jurnal',
  'kosongkan-jurnal', 'kosongkan-pengajuan', 'backup-restore', 'pengaturan',
];
const ROLE_MENU_DEFAULTS = {
  admin: ALL_MENU_KEYS,
  admin_reg: ['dashboard', 'pengajuan', 'pengajuan-baru', 'persetujuan', 'master-project', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
  regional: ['dashboard', 'pengajuan', 'persetujuan', 'master-project', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
  finance: ['dashboard', 'pengajuan', 'persetujuan', 'master-project', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'rekap', 'akun', 'karyawan'],
  approver: ['dashboard', 'pengajuan', 'persetujuan', 'master-project', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
  gm_dev: ['dashboard', 'pengajuan', 'persetujuan', 'master-project', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
  gm_ops: ['dashboard', 'pengajuan', 'persetujuan', 'master-project', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
};

function parseMenuAccess(raw) {
  if (raw == null || raw === '') return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

function menuAllowedForRole(key, role) {
  return role === 'admin' || !ADMIN_ONLY_MENU_KEYS.includes(key);
}

function effectiveMenuKeys(user) {
  const base = ROLE_MENU_DEFAULTS[user.role] || ['dashboard'];
  if (user.role === 'admin') return ALL_MENU_KEYS.slice();
  const custom = parseMenuAccess(user.menu_access);
  if (!custom) return [...new Set([...base, 'profil'])];
  const set = new Set(custom.filter((k) => ALL_MENU_KEYS.includes(k) && menuAllowedForRole(k, user.role)));
  set.add('profil');
  set.add('dashboard');
  return [...set];
}

function hasMenu(user, key) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return effectiveMenuKeys(user).includes(key);
}

function requireMenu(user, key) {
  if (!hasMenu(user, key)) {
    const e = new Error('Menu ini tidak tersedia untuk akun Anda');
    e.status = 403;
    throw e;
  }
}

function sanitizeMenuAccess(input, role) {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input)) return null;
  const set = new Set(input.map(String).filter((k) => ALL_MENU_KEYS.includes(k) && menuAllowedForRole(k, role)));
  set.add('dashboard');
  return JSON.stringify([...set]);
}
function scopedRegionalId(user, q) {
  if (isRegional(user)) return user.regional_id;
  return q.regional_id ? Number(q.regional_id) : null;
}
function currentPeriod() {
  return new Date().toISOString().slice(0, 7);
}
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const failMap = new Map();

function cleanUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    email: row.email,
    phone_number: row.phone_number || '',
    bank_account_number: row.bank_account_number || '',
    bank_name: row.bank_name || '',
    role: row.role,
    regional_id: row.regional_id,
    regional_name: row.regional_name,
    regional_code: row.regional_code,
    regional_type: row.regional_type,
    title: row.title,
     signature_data: row.signature_data || null,
    active: row.active,
    employee_code: row.employee_code || null,
    menu_keys: effectiveMenuKeys(row),
  };
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

route('POST', '/api/auth/login', async (ctx) => {
  const { req, res, body } = ctx;
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const regionId = body.region_id ? Number(body.region_id) : null;
  if (!username || !password) return json(res, 400, { error: 'Username dan password wajib diisi' });

  const ip = req.socket.remoteAddress || 'local';
  const key = `${ip}:${username}`;
  const state = failMap.get(key);
  if (state && state.count >= 8 && Date.now() - state.ts < 10 * 60 * 1000) {
    return json(res, 429, { error: 'Terlalu banyak percobaan login. Coba lagi 10 menit lagi.' });
  }

  const user = db.prepare(`
    SELECT u.*, r.name AS regional_name, r.code AS regional_code, r.type AS regional_type
    FROM users u LEFT JOIN regionals r ON r.id = u.regional_id
    WHERE lower(u.username) = ?
  `).get(username);

  if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
    const prev = failMap.get(key) || { count: 0, ts: Date.now() };
    failMap.set(key, { count: prev.count + 1, ts: Date.now() });
    return json(res, 401, { error: 'Username atau password salah' });
  }
  if (regionId && user.regional_id !== regionId) {
    return json(res, 403, { error: 'Akun ini tidak terdaftar pada regional yang dipilih' });
  }
  if (isRegional(user) && !user.regional_id) {
    return json(res, 403, { error: 'Akun regional belum terhubung ke regional. Hubungi administrator.' });
  }
  failMap.delete(key);

  const token = newToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, user.id, nowIso(), expires);
  audit(user, 'login', 'session', user.id, `Login dari ${ip}`);

  return json(res, 200, { user: cleanUser(user) }, { 'Set-Cookie': buildSessionCookie(token, isSecureRequest(req)) });
}, { auth: false });

route('POST', '/api/auth/logout', ({ req, res }) => {
  const token = tokenFromRequest(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  return json(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(isSecureRequest(req)) });
}, { auth: false });

route('GET', '/api/auth/me', ({ user }) => ({ user: cleanUser(user) }), { auth: false });

route('PUT', '/api/auth/signature', ({ user, body }) => {
  const signature = String(body.signature_data || '').trim();
  if (signature && (!signature.startsWith('data:image/') || signature.length > 2 * 1024 * 1024)) {
    const err = new Error('Format atau ukuran tanda tangan tidak valid');
    err.status = 400;
    throw err;
  }
  db.prepare('UPDATE users SET signature_data = ? WHERE id = ?').run(signature || null, user.id);
  audit(user, 'update', 'profile_signature', user.id, signature ? 'Simpan tanda tangan profil' : 'Hapus tanda tangan profil');
  return { ok: true, signature_data: signature || null };
});

route('PUT', '/api/auth/profile', ({ user, body }) => {
  const email = String(body.email || '').trim();
  const phoneNumber = String(body.phone_number || '').trim();
  const bankAccountNumber = String(body.bank_account_number || '').trim();
  const bankName = String(body.bank_name || '').trim();

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const err = new Error('Format email tidak valid');
    err.status = 400;
    throw err;
  }
  if (phoneNumber && !/^[0-9+().\s-]{6,30}$/.test(phoneNumber)) {
    const err = new Error('Format nomor HP tidak valid');
    err.status = 400;
    throw err;
  }
  if (bankAccountNumber && !/^[0-9\s-]{6,30}$/.test(bankAccountNumber)) {
    const err = new Error('Format nomor rekening tidak valid');
    err.status = 400;
    throw err;
  }

  db.prepare(`
    UPDATE users
    SET email = ?, phone_number = ?, bank_account_number = ?, bank_name = ?
    WHERE id = ?
  `).run(email || null, phoneNumber || null, bankAccountNumber || null, bankName || null, user.id);
  audit(user, 'update', 'profile', user.id, 'Perbarui data profil');
  return {
    ok: true,
    email: email || null,
    phone_number: phoneNumber,
    bank_account_number: bankAccountNumber,
    bank_name: bankName,
  };
});

route('GET', '/api/public/regionals', () => ({
  regionals: db.prepare('SELECT id, code, name, type FROM regionals WHERE active = 1 ORDER BY type DESC, name').all(),
}), { auth: false });

route('POST', '/api/auth/password', ({ user, body }) => {
  if (String(body.new_password || '').length < 6) {
    const err = new Error('Password baru minimal 6 karakter');
    err.status = 400;
    throw err;
  }
  const full = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  if (!verifyPassword(String(body.current_password || ''), full.password_hash)) {
    const err = new Error('Password lama tidak sesuai');
    err.status = 400;
    throw err;
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(body.new_password), user.id);
  audit(user, 'update', 'password', user.id, 'Ubah password sendiri');
  return { ok: true };
});

/* ------------------------------------------------------------------ */
/* Meta                                                               */
/* ------------------------------------------------------------------ */

const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function periodOptions() {
  const out = [];
  const d = new Date();
  d.setDate(1);
  for (let i = -15; i <= 2; i += 1) {
    const dt = new Date(d.getFullYear(), d.getMonth() + i, 1);
    const value = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    out.push({ value, label: `${MONTHS_ID[dt.getMonth()]} ${dt.getFullYear()}` });
  }
  return out;
}

route('GET', '/api/meta', ({ user }) => {
  const regionals = isRegional(user)
    ? db.prepare('SELECT id, code, name, type, cost_center, address, active FROM regionals WHERE id = ?').all(user.regional_id)
    : db.prepare('SELECT id, code, name, type, cost_center, address, active FROM regionals ORDER BY type DESC, name').all();

  const accounts = db.prepare('SELECT code, name, header, nature FROM accounts ORDER BY code').all();
  const settings = {
    company_name: getSetting('company_name', 'PT. RAIH BINTANG'),
    tagline: getSetting('tagline', 'CONTINUES IMPROVEMENT'),
    address: getSetting('address', 'Bandung - Indonesia'),
    app_name: getSetting('app_name', 'Aplikasi Pengajuan Anggaran & Jurnal'),
    nota_drive_folder: getSetting('nota_drive_folder', DEFAULT_NOTA_DRIVE),
    ...(user.role === 'admin' ? { email: getPublicEmailConfig() } : {}),
  };
  return {
    user: cleanUser(user),
    regionals,
    accounts,
    settings,
    periods: periodOptions(),
    current_period: currentPeriod(),
    today: new Date().toISOString().slice(0, 10),
    menu_keys: effectiveMenuKeys(user),
    menu_labels: MENU_LABELS,
    menu_defaults: ROLE_MENU_DEFAULTS,
    menu_admin_only: ADMIN_ONLY_MENU_KEYS,
  };
});

/* ------------------------------------------------------------------ */
/* Regionals                                                          */
/* ------------------------------------------------------------------ */

route('GET', '/api/regionals', ({ user, query }) => {
  if (isRegional(user)) {
    const row = db.prepare(`
      SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.regional_id = r.id) AS user_count,
             (SELECT COUNT(*) FROM submissions s WHERE s.regional_id = r.id) AS submission_count,
             (SELECT COUNT(*) FROM journals j WHERE j.regional_id = r.id) AS journal_count
      FROM regionals r WHERE r.id = ?
    `).get(user.regional_id);
    return { regionals: row ? [row] : [] };
  }
  const rows = db.prepare(`
    SELECT r.*,
      (SELECT COUNT(*) FROM users u WHERE u.regional_id = r.id) AS user_count,
      (SELECT COUNT(*) FROM submissions s WHERE s.regional_id = r.id) AS submission_count,
      (SELECT COUNT(*) FROM journals j WHERE j.regional_id = r.id) AS journal_count,
      (SELECT COUNT(*) FROM approval_steps a WHERE a.regional_id = r.id AND a.active = 1) AS step_count
    FROM regionals r ORDER BY r.type DESC, r.name
  `).all();
  return { regionals: rows };
});

route('POST', '/api/regionals', ({ user, body }) => {
  const code = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
  const name = String(body.name || '').trim();
  const type = body.type === 'head_office' ? 'head_office' : 'regional';
  if (!code || !name) { const e = new Error('Kode dan nama regional wajib diisi'); e.status = 400; throw e; }
  if (db.prepare('SELECT id FROM regionals WHERE code = ?').get(code)) {
    const e = new Error('Kode regional sudah digunakan'); e.status = 400; throw e;
  }
  const info = db.prepare(
    'INSERT INTO regionals (code, name, type, cost_center, address, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
  ).run(code, name, type, String(body.cost_center || ''), String(body.address || ''), nowIso());
  const id = Number(info.lastInsertRowid);
  if (body.copy_approval !== false) {
    const steps = db.prepare(`SELECT level, title, role, user_id FROM approval_steps
      WHERE regional_id = (SELECT id FROM regionals WHERE type = 'head_office' ORDER BY id LIMIT 1) ORDER BY level`).all();
    const ins = db.prepare('INSERT INTO approval_steps (regional_id, level, title, role, user_id, active) VALUES (?, ?, ?, ?, ?, 1)');
    for (const s of steps) ins.run(id, s.level, s.title, s.role, s.user_id);
  }
  audit(user, 'create', 'regional', id, `${code} - ${name}`);
  return { id, ok: true };
}, { roles: ['admin'] });

route('PUT', '/api/regionals/:id', ({ user, params, body }) => {
  const id = Number(params.id);
  const row = db.prepare('SELECT * FROM regionals WHERE id = ?').get(id);
  if (!row) { const e = new Error('Regional tidak ditemukan'); e.status = 404; throw e; }
  const code = body.code != null ? String(body.code).trim().toUpperCase().replace(/[^A-Z0-9_]/g, '') : row.code;
  if (!code) { const e = new Error('Kode regional wajib diisi'); e.status = 400; throw e; }
  const dup = db.prepare('SELECT id FROM regionals WHERE code = ? AND id <> ?').get(code, id);
  if (dup) { const e = new Error('Kode regional sudah digunakan'); e.status = 400; throw e; }
  db.prepare(`UPDATE regionals SET code = ?, name = ?, type = ?, cost_center = ?, address = ?, active = ? WHERE id = ?`)
    .run(
      code,
      body.name != null ? String(body.name).trim() : row.name,
      body.type === 'head_office' ? 'head_office' : (body.type === 'regional' ? 'regional' : row.type),
      body.cost_center != null ? String(body.cost_center) : row.cost_center,
      body.address != null ? String(body.address) : row.address,
      body.active === undefined ? row.active : (body.active ? 1 : 0),
      id
    );
  audit(user, 'update', 'regional', id, `${code} - ${body.name ?? row.name}`);
  return { ok: true };
}, { roles: ['admin'] });

/* ------------------------------------------------------------------ */
/* Users                                                              */
/* ------------------------------------------------------------------ */

route('GET', '/api/users', ({ query }) => {
  const where = [];
  const params = [];
  if (query.regional_id) { where.push('u.regional_id = ?'); params.push(Number(query.regional_id)); }
  if (query.role) { where.push('u.role = ?'); params.push(String(query.role)); }
  if (!query.include_inactive) where.push('u.active = 1');
  const rows = db.prepare(`
    SELECT u.id, u.username, u.name, u.email, u.role, u.regional_id, u.title, u.active, u.created_at,
           u.menu_access, u.employee_code,
           (SELECT e.name FROM employees e WHERE e.code = u.employee_code LIMIT 1) AS employee_name,
           (SELECT e.category FROM employees e WHERE e.code = u.employee_code LIMIT 1) AS employee_category,
           (SELECT COUNT(*) FROM submissions s WHERE s.user_id = u.id) AS submission_count,
           (SELECT COUNT(*) FROM journals j WHERE j.created_by = u.id) AS journal_count,
           r.name AS regional_name, r.code AS regional_code
    FROM users u LEFT JOIN regionals r ON r.id = u.regional_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY u.active DESC, r.name, u.name
  `).all(...params);
  return { users: rows };
}, { roles: ['admin', 'finance'] });

function validateUserPayload(body, isNew) {
  const username = String(body.username || '').trim().toLowerCase();
  const name = String(body.name || '').trim();
  const role = ['admin', 'finance', 'approver', 'regional', 'admin_reg', 'gm_dev', 'gm_ops'].includes(body.role) ? body.role : null;
  const regionalId = body.regional_id ? Number(body.regional_id) : null;
  if (isNew && !username) { const e = new Error('Username wajib diisi'); e.status = 400; throw e; }
  if (!name) { const e = new Error('Nama lengkap wajib diisi'); e.status = 400; throw e; }
  if (!role) { const e = new Error('Role tidak valid'); e.status = 400; throw e; }
  if (REGIONAL_ROLES.includes(role) && !regionalId) {
    const e = new Error('User regional wajib memiliki regional'); e.status = 400; throw e;
  }
  if (regionalId && !db.prepare('SELECT id FROM regionals WHERE id = ?').get(regionalId)) {
    const e = new Error('Regional tidak ditemukan'); e.status = 400; throw e;
  }
  const employeeCode = String(body.employee_code || '').trim();
  if (employeeCode && !db.prepare('SELECT code FROM employees WHERE code = ?').get(employeeCode)) {
    const e = new Error('Karyawan yang ditautkan tidak ditemukan'); e.status = 400; throw e;
  }
  const menuAccess = sanitizeMenuAccess(body.menu_keys, role);
  return { username, name, role, regionalId, employeeCode: employeeCode || null, menuAccess };
}

route('POST', '/api/users', ({ user, body }) => {
  const { username, name, role, regionalId, employeeCode, menuAccess } = validateUserPayload(body, true);
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    const e = new Error('Username 3-40 karakter (huruf kecil, angka, titik, garis)'); e.status = 400; throw e;
  }
  if (db.prepare('SELECT id FROM users WHERE lower(username) = ?').get(username)) {
    const e = new Error('Username sudah digunakan'); e.status = 400; throw e;
  }
  const password = String(body.password || '');
  if (password.length < 6) { const e = new Error('Password minimal 6 karakter'); e.status = 400; throw e; }
  const info = db.prepare(`
    INSERT INTO users (username, name, email, role, regional_id, title, active, password_hash, created_at, employee_code, menu_access)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    username, name, String(body.email || ''), role, regionalId, String(body.title || ''), body.active === false ? 0 : 1,
    hashPassword(password), nowIso(), employeeCode, menuAccess
  );
  audit(user, 'create', 'user', info.lastInsertRowid, `${username} (${role})`);
  return { id: Number(info.lastInsertRowid), ok: true };
}, { roles: ['admin'] });

route('PUT', '/api/users/:id', ({ user, params, body }) => {
  const id = Number(params.id);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!row) { const e = new Error('User tidak ditemukan'); e.status = 404; throw e; }
  const { username, name, role, regionalId, employeeCode, menuAccess } = validateUserPayload({ ...body, username: body.username ?? row.username }, false);
  if (body.username && username !== row.username) {
    if (db.prepare('SELECT id FROM users WHERE lower(username) = ? AND id <> ?').get(username, id)) {
      const e = new Error('Username sudah digunakan'); e.status = 400; throw e;
    }
  }
  const active = body.active === undefined ? row.active : (body.active ? 1 : 0);
  if (id === user.id && !active) { const e = new Error('Tidak dapat menonaktifkan akun sendiri'); e.status = 400; throw e; }
  if (id === user.id && role !== 'admin') { const e = new Error('Tidak dapat menurunkan role akun sendiri'); e.status = 400; throw e; }
  const nextMenu = body.menu_keys !== undefined ? menuAccess : (role !== row.role ? null : row.menu_access);
  const nextEmployee = body.employee_code !== undefined ? employeeCode : (row.employee_code || null);
  db.prepare(`
    UPDATE users SET username = ?, name = ?, email = ?, role = ?, regional_id = ?, title = ?, active = ?,
      employee_code = ?, menu_access = ?
    WHERE id = ?
  `).run(
    body.username ? username : row.username, name, body.email != null ? String(body.email) : row.email,
    role, regionalId, body.title != null ? String(body.title) : row.title, active,
    nextEmployee, nextMenu, id
  );
  if (body.password) {
    if (String(body.password).length < 6) { const e = new Error('Password minimal 6 karakter'); e.status = 400; throw e; }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(body.password), id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(user, 'update', 'user', id, `${username} (${role})`);
  return { ok: true };
}, { roles: ['admin'] });

route('DELETE', '/api/users/:id', ({ user, params }) => {
  const id = Number(params.id);
  const row = db.prepare('SELECT id, username, name, role FROM users WHERE id = ?').get(id);
  if (!row) { const e = new Error('User tidak ditemukan'); e.status = 404; throw e; }
  if (id === user.id) { const e = new Error('Tidak dapat menghapus akun sendiri'); e.status = 400; throw e; }
  if (row.role === 'admin') {
    const others = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?").get(id).n;
    if (!others) { const e = new Error('Minimal harus ada satu administrator aktif'); e.status = 400; throw e; }
  }
  const submissionCount = db.prepare('SELECT COUNT(*) n FROM submissions WHERE user_id = ?').get(id).n;
  const journalCount = db.prepare('SELECT COUNT(*) n FROM journals WHERE created_by = ?').get(id).n;
  tx(() => {
    db.prepare('UPDATE approval_steps SET user_id = NULL WHERE user_id = ?').run(id);
    db.prepare('UPDATE submission_approvals SET approver_user_id = NULL WHERE approver_user_id = ?').run(id);
    db.prepare('UPDATE journals SET created_by = NULL WHERE created_by = ?').run(id);
    db.prepare('UPDATE journal_imports SET created_by = NULL WHERE created_by = ?').run(id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    if (submissionCount) db.prepare('DELETE FROM submissions WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    audit(user, 'delete', 'user', id, `${row.username} (${row.role})${submissionCount ? ` · ${submissionCount} pengajuan dihapus` : ''}${journalCount ? ` · ${journalCount} jurnal dipertahankan` : ''}`);
  });
  return { ok: true, deleted_submissions: submissionCount, kept_journals: journalCount };
}, { roles: ['admin'] });

/* ------------------------------------------------------------------ */
/* Approval configuration                                             */
/* ------------------------------------------------------------------ */

route('GET', '/api/regionals/:id/approvers', ({ params }) => {
  const steps = db.prepare(`
    SELECT a.*, u.name AS user_name, u.role AS user_role, u.active AS user_active,
           u.employee_code AS user_employee_code, e.name AS employee_name, e.category AS employee_category
    FROM approval_steps a
    LEFT JOIN users u ON u.id = a.user_id
    LEFT JOIN employees e ON e.code = a.employee_code
    WHERE a.regional_id = ? ORDER BY a.level
  `).all(Number(params.id));
  return { steps };
}, { roles: ['admin', 'finance'] });

route('PUT', '/api/regionals/:id/approvers', ({ user, params, body }) => {
  const rid = Number(params.id);
  const region = db.prepare('SELECT * FROM regionals WHERE id = ?').get(rid);
  if (!region) { const e = new Error('Regional tidak ditemukan'); e.status = 404; throw e; }
  const steps = Array.isArray(body.steps) ? body.steps : [];
  if (steps.length === 0) { const e = new Error('Minimal satu tahap approval'); e.status = 400; throw e; }
  if (steps.length > 5) { const e = new Error('Maksimal 5 tahap approval'); e.status = 400; throw e; }
  const clean = steps.map((s, i) => {
    const title = String(s.title || '').trim();
    const role = ['admin_reg', 'regional', 'gm_dev', 'gm_ops', 'finance', 'approver', 'admin'].includes(s.role) ? s.role : null;
    if (!title || !role) { const e = new Error(`Tahap ${i + 1}: judul dan role wajib diisi`); e.status = 400; throw e; }
    const employeeCode = String(s.employee_code || '').trim();
    let employee = null;
    if (employeeCode) {
      employee = db.prepare('SELECT code, name FROM employees WHERE code = ?').get(employeeCode);
      if (!employee) { const e = new Error(`Tahap ${i + 1}: karyawan ${employeeCode} tidak ditemukan di Daftar Karyawan`); e.status = 400; throw e; }
    }
    const uidInput = s.user_id ? Number(s.user_id) : null;
    let uid = null;
    let approverName = employee?.name || null;
    let empCode = employee?.code || null;
    if (uidInput) {
      const u = db.prepare('SELECT id, name, employee_code FROM users WHERE id = ? AND active = 1').get(uidInput);
      if (u) {
        uid = u.id;
        approverName = employee?.name || u.name;
        empCode = employee?.code || u.employee_code || null;
      }
    }
    if (!uid && employeeCode) {
      const linked = db.prepare(`
        SELECT id, name, employee_code FROM users
        WHERE employee_code = ? AND active = 1
        ORDER BY (role = ?) DESC, (regional_id = ?) DESC, id LIMIT 1
      `).get(employeeCode, role, rid);
      if (linked) { uid = linked.id; approverName = employee.name; empCode = employee.code; }
    }
    if (!uid && !employeeCode && uidInput) {
      const e = new Error(`Tahap ${i + 1}: user approver tidak ditemukan / nonaktif`); e.status = 400; throw e;
    }
    return { level: i + 1, title, role, uid, employeeCode: empCode, approverName };
  });
  tx(() => {
    db.prepare('DELETE FROM approval_steps WHERE regional_id = ?').run(rid);
    const ins = db.prepare('INSERT INTO approval_steps (regional_id, level, title, role, user_id, employee_code, approver_name, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)');
    for (const s of clean) ins.run(rid, s.level, s.title, s.role, s.uid, s.employeeCode, s.approverName);
  });
  audit(user, 'update', 'approval_steps', rid, `${clean.length} tahap`);
  return { ok: true, steps: clean.length };
}, { roles: ['admin'] });

/* ------------------------------------------------------------------ */
/* Accounts                                                           */
/* ------------------------------------------------------------------ */

route('GET', '/api/accounts', () => {
  const accounts = db.prepare('SELECT code, name, header, nature FROM accounts ORDER BY code').all();
  return { accounts };
});

route('GET', '/api/accounts/summary', () => {
  const accounts = db.prepare(`
    SELECT a.code, a.name, a.header, a.nature,
      (SELECT COUNT(*) FROM journals j WHERE j.account_code = a.code) AS journal_count,
      (SELECT COUNT(*) FROM submission_items i WHERE i.account_code = a.code) AS item_count,
      (SELECT COUNT(*) FROM accounts c WHERE c.header = a.code) AS child_count
    FROM accounts a ORDER BY a.code
  `).all();
  return { accounts };
}, { roles: ['admin'] });

function validateAccount(body, existing) {
  const code = String(body.code ?? existing?.code ?? '').trim();
  const name = String(body.name ?? existing?.name ?? '').trim();
  const header = String(body.header ?? existing?.header ?? '').trim();
  const nature = String(body.nature ?? existing?.nature ?? '').trim();
  if (!code) { const e = new Error('Kode akun wajib diisi'); e.status = 400; throw e; }
  if (!/^[0-9A-Za-z][0-9A-Za-z.\-/]{1,40}$/.test(code)) {
    const e = new Error('Kode akun 2-41 karakter (huruf, angka, titik, garis, miring)'); e.status = 400; throw e;
  }
  if (!name) { const e = new Error('Nama akun wajib diisi'); e.status = 400; throw e; }
  if (header) {
    if (header === code) { const e = new Error('Akun header tidak boleh dirinya sendiri'); e.status = 400; throw e; }
    if (!db.prepare('SELECT code FROM accounts WHERE code = ?').get(header)) {
      const e = new Error(`Akun header ${header} tidak ditemukan`); e.status = 400; throw e;
    }
  }
  return { code, name, header: header || null, nature: nature || null };
}

route('POST', '/api/accounts', ({ user, body }) => {
  const data = validateAccount(body, null);
  if (db.prepare('SELECT code FROM accounts WHERE code = ?').get(data.code)) {
    const e = new Error('Kode akun sudah digunakan'); e.status = 400; throw e;
  }
  db.prepare('INSERT INTO accounts (code, name, header, nature) VALUES (?, ?, ?, ?)')
    .run(data.code, data.name, data.header, data.nature);
  audit(user, 'create', 'account', data.code, `${data.code} - ${data.name}`);
  return { ok: true, code: data.code };
}, { roles: ['admin'] });

route('PUT', '/api/accounts/:code', ({ user, params, body }) => {
  const oldCode = String(params.code || '');
  const row = db.prepare('SELECT code, name, header, nature FROM accounts WHERE code = ?').get(oldCode);
  if (!row) { const e = new Error('Akun tidak ditemukan'); e.status = 404; throw e; }
  const data = validateAccount(body, row);
  if (data.code !== oldCode) {
    if (db.prepare('SELECT code FROM accounts WHERE code = ?').get(data.code)) {
      const e = new Error('Kode akun sudah digunakan'); e.status = 400; throw e;
    }
    tx(() => {
      db.prepare('UPDATE accounts SET header = ? WHERE header = ?').run(data.code, oldCode);
      db.prepare('UPDATE journals SET account_code = ? WHERE account_code = ?').run(data.code, oldCode);
      db.prepare('UPDATE submission_items SET account_code = ? WHERE account_code = ?').run(data.code, oldCode);
      db.prepare('UPDATE accounts SET code = ? WHERE code = ?').run(data.code, oldCode);
    });
  }
  db.prepare('UPDATE accounts SET name = ?, header = ?, nature = ? WHERE code = ?')
    .run(data.name, data.header, data.nature, data.code);
  audit(user, 'update', 'account', data.code, `${data.code} - ${data.name}`);
  return { ok: true, code: data.code };
}, { roles: ['admin'] });

route('DELETE', '/api/accounts/:code', ({ user, params }) => {
  const code = String(params.code || '');
  const row = db.prepare('SELECT code, name FROM accounts WHERE code = ?').get(code);
  if (!row) { const e = new Error('Akun tidak ditemukan'); e.status = 404; throw e; }
  const usage = db.prepare(`
    SELECT (SELECT COUNT(*) FROM journals WHERE account_code = ?) AS journals,
           (SELECT COUNT(*) FROM submission_items WHERE account_code = ?) AS items,
           (SELECT COUNT(*) FROM accounts WHERE header = ?) AS children
  `).get(code, code, code);
  if (usage.journals || usage.items || usage.children) {
    const e = new Error(`Tidak dapat dihapus: akun dipakai ${usage.journals} jurnal, ${usage.items} rincian pengajuan, ${usage.children} sub-akun`); e.status = 400; throw e;
  }
  db.prepare('DELETE FROM accounts WHERE code = ?').run(code);
  audit(user, 'delete', 'account', code, `${code} - ${row.name}`);
  return { ok: true };
}, { roles: ['admin'] });

/* ------------------------------------------------------------------ */
/* Karyawan / penerima jurnal                                         */
/* ------------------------------------------------------------------ */

route('GET', '/api/employees', ({ user, query }) => {
  const rid = scopedRegionalId(user, query);
  const prefix = String(query.prefix || '').replace(/[^0-9.]/g, '');
  const period = PERIOD_RE.test(query.period || '') ? query.period : null;
  const where = ["e.code LIKE '%.%.%'"];
  const params = [];
  if (/^\d{2}$/.test(prefix)) { where.push('e.code LIKE ?'); params.push(`${prefix}.%`); }
  let join = 'LEFT JOIN journals j ON j.employee_code = e.code';
  const joinParams = [];
  if (period) { join += ' AND substr(j.date, 1, 7) = ?'; joinParams.push(period); }
  if (rid) { join += ' AND j.regional_id = ?'; joinParams.push(rid); }
  const rows = db.prepare(`
    SELECT e.code, e.name, e.category,
      COUNT(j.id) AS tx,
      COALESCE(SUM(CASE WHEN j.flow = 'debit' THEN j.debit ELSE 0 END), 0) AS debit,
      COALESCE(SUM(CASE WHEN j.flow = 'credit' THEN j.credit ELSE 0 END), 0) AS credit,
      MAX(j.date) AS last_date
    FROM employees e ${join}
    WHERE ${where.join(' AND ')}
    GROUP BY e.code, e.name, e.category
    ORDER BY e.category, e.name
  `).all(...joinParams, ...params);
  const categories = [...new Set(rows.map((r) => r.category).filter(Boolean))];
  return { employees: rows, categories, total: rows.length, period, regional_id: rid };
});

route('GET', '/api/employees/master', () => {
  const rows = db.prepare(`
    SELECT e.rowid AS id, e.code, e.name, e.category, e.position, e.phone,
           (SELECT COUNT(*) FROM journals j WHERE j.employee_code = e.code) AS tx
    FROM employees e
    WHERE e.code IS NOT NULL AND trim(e.code) <> '' AND lower(e.code) <> 'kode'
    ORDER BY e.code, e.name
  `).all();
  const categories = [...new Set(rows.map((r) => r.category).filter(Boolean))];
  return { employees: rows, categories, total: rows.length };
}, { roles: ['admin'] });

function nextEmployeeCode() {
  const rows = db.prepare("SELECT code FROM employees WHERE code LIKE '01.99.%'").all();
  let max = 0;
  for (const r of rows) {
    const n = Number(String(r.code).split('.').pop());
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `01.99.${String(max + 1).padStart(3, '0')}`;
}

function validateEmployee(body, existing) {
  let code = String(body.code ?? existing?.code ?? '').trim();
  if (!code) code = nextEmployeeCode();
  if (!/^[0-9A-Za-z][0-9A-Za-z.\-]{1,29}$/.test(code)) {
    const e = new Error('Kode karyawan 2-30 karakter (huruf, angka, titik, garis)'); e.status = 400; throw e;
  }
  const name = String(body.name ?? existing?.name ?? '').trim();
  if (!name) { const e = new Error('Nama karyawan wajib diisi'); e.status = 400; throw e; }
  const category = String(body.category ?? existing?.category ?? '').trim();
  const position = String(body.position ?? existing?.position ?? '').trim();
  const phone = String(body.phone ?? existing?.phone ?? '').trim();
  const dup = db.prepare('SELECT rowid AS id FROM employees WHERE code = ? AND lower(name) = lower(?) AND rowid <> ?')
    .get(code, name, existing?.id || -1);
  if (dup) { const e = new Error('Kode dan nama karyawan tersebut sudah ada'); e.status = 400; throw e; }
  return { code, name, category, position, phone };
}

route('POST', '/api/employees', ({ user, body }) => {
  const data = validateEmployee(body, null);
  const info = db.prepare('INSERT INTO employees (code, name, category, position, phone) VALUES (?, ?, ?, ?, ?)')
    .run(data.code, data.name, data.category, data.position, data.phone);
  audit(user, 'create', 'employee', data.code, `${data.code} - ${data.name}`);
  return { ok: true, id: Number(info.lastInsertRowid), code: data.code };
}, { roles: ['admin'] });

route('PUT', '/api/employees/:id', ({ user, params, body }) => {
  const id = Number(params.id);
  const row = db.prepare('SELECT rowid AS id, code, name, category, position, phone FROM employees WHERE rowid = ?').get(id);
  if (!row) { const e = new Error('Data karyawan tidak ditemukan'); e.status = 404; throw e; }
  const data = validateEmployee(body, row);
  if (data.code !== row.code) {
    const shared = db.prepare('SELECT COUNT(*) AS n FROM employees WHERE code = ?').get(row.code).n;
    if (shared > 1) {
      const e = new Error('Kode ini dipakai lebih dari satu baris data. Hapus/rapikan duplikat terlebih dahulu sebelum mengubah kode.'); e.status = 400; throw e;
    }
    tx(() => {
      db.prepare('UPDATE journals SET employee_code = ? WHERE employee_code = ?').run(data.code, row.code);
      db.prepare('UPDATE users SET employee_code = ? WHERE employee_code = ?').run(data.code, row.code);
      db.prepare('UPDATE employees SET code = ?, name = ?, category = ?, position = ?, phone = ? WHERE rowid = ?')
        .run(data.code, data.name, data.category, data.position, data.phone, id);
    });
  } else {
    db.prepare('UPDATE employees SET name = ?, category = ?, position = ?, phone = ? WHERE rowid = ?')
      .run(data.name, data.category, data.position, data.phone, id);
  }
  audit(user, 'update', 'employee', data.code, `${data.code} - ${data.name}`);
  return { ok: true, code: data.code };
}, { roles: ['admin'] });

route('DELETE', '/api/employees/:id', ({ user, params }) => {
  const id = Number(params.id);
  const row = db.prepare('SELECT rowid AS id, code, name FROM employees WHERE rowid = ?').get(id);
  if (!row) { const e = new Error('Data karyawan tidak ditemukan'); e.status = 404; throw e; }
  const used = db.prepare('SELECT COUNT(*) AS n FROM journals WHERE employee_code = ?').get(row.code).n;
  if (used > 0) {
    const e = new Error(`Tidak dapat dihapus: kode ${row.code} sudah dipakai pada ${used} jurnal`); e.status = 400; throw e;
  }
  tx(() => {
    db.prepare('UPDATE users SET employee_code = NULL WHERE employee_code = ?').run(row.code);
    db.prepare('DELETE FROM employees WHERE rowid = ?').run(id);
  });
  audit(user, 'delete', 'employee', row.code, `${row.code} - ${row.name}`);
  return { ok: true };
}, { roles: ['admin'] });

/* ------------------------------------------------------------------ */
/* Submissions                                                        */
/* ------------------------------------------------------------------ */

function normalizeItems(items, allowIncomplete = false) {
  if (!Array.isArray(items)) items = [];
  if (items.length > 60) { const e = new Error('Maksimal 60 baris rincian'); e.status = 400; throw e; }
  if (!allowIncomplete && items.length === 0) {
    const e = new Error('Minimal satu baris rincian pengajuan'); e.status = 400; throw e;
  }
  return items.map((it, i) => {
    const uraian = String(it?.uraian || '').trim();
    if (!allowIncomplete && !uraian) { const e = new Error(`Baris ${i + 1}: uraian wajib diisi`); e.status = 400; throw e; }
    const account = String(it?.account_code || '').trim();
    if (account && !db.prepare('SELECT code FROM accounts WHERE code = ?').get(account)) {
      const e = new Error(`Baris ${i + 1}: kode akun ${account} tidak ditemukan`); e.status = 400; throw e;
    }
    const weeks = [it?.week1, it?.week2, it?.week3, it?.week4].map((w) => Math.max(0, num(w)));
    if (weeks.some((w) => w > 1e13)) { const e = new Error(`Baris ${i + 1}: nilai tidak valid`); e.status = 400; throw e; }
    return {
      line_no: i + 1, uraian, account_code: account || null,
      keterangan: String(it?.keterangan || '').trim(), weeks,
    };
  });
}

function generateSubmissionNumber(regionalCode, period) {
  const base = `PGJ/${regionalCode}/${period}/`;
  const row = db.prepare("SELECT number FROM submissions WHERE number LIKE ? ORDER BY id DESC LIMIT 1").get(`${base}%`);
  let n = 1;
  if (row) {
    const parsed = Number(String(row.number).split('/').pop());
    if (Number.isFinite(parsed)) n = parsed + 1;
  }
  return `${base}${String(n).padStart(3, '0')}`;
}

function saveSubmissionItems(subId, items) {
  db.prepare('DELETE FROM submission_items WHERE submission_id = ?').run(subId);
  const ins = db.prepare(`INSERT INTO submission_items
    (submission_id, line_no, uraian, account_code, keterangan, week1, week2, week3, week4)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const it of items) {
    ins.run(subId, it.line_no, it.uraian, it.account_code, it.keterangan, ...it.weeks);
  }
}

function submissionScopeCheck(user, sub) {
  if (!sub) { const e = new Error('Pengajuan tidak ditemukan'); e.status = 404; throw e; }
  const scopedRegional = isRegional(user) && user.regional_type !== 'head_office';
  if (scopedRegional && sub.regional_id !== user.regional_id) {
    const e = new Error('Anda tidak memiliki akses ke pengajuan regional lain'); e.status = 403; throw e;
  }
}

function canManageSubmissionAmount(user) {
  return Boolean(user && (
    user.role === 'admin'
    || user.role === 'finance'
    || user.regional_type === 'head_office'
  ));
}

function canExportSubmissions(user) {
  return Boolean(user && (
    user.role === 'admin'
    || user.role === 'finance'
    || (['regional', 'admin_reg'].includes(user.role) && user.regional_type === 'head_office')
  ));
}

function normalizeApprovedAmount(value) {
  if (value == null || String(value).trim() === '') {
    const e = new Error('Nilai pengajuan yang dipenuhi wajib diisi');
    e.status = 400;
    throw e;
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e13) {
    const e = new Error('Nilai pengajuan tidak valid');
    e.status = 400;
    throw e;
  }
  return amount;
}

const FULFILLED_WEEK_KEYS = ['approved_week1', 'approved_week2', 'approved_week3', 'approved_week4'];

function normalizeFulfilledWeek(value) {
  if (value == null || String(value).trim() === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e13) {
    const e = new Error('Nilai pengajuan per minggu tidak valid');
    e.status = 400;
    throw e;
  }
  return amount;
}

function normalizeFulfilledInput(body) {
  const hasWeekKeys = FULFILLED_WEEK_KEYS.some((key) => Object.prototype.hasOwnProperty.call(body, key));
  const hasWeekArray = Array.isArray(body.approved_weeks);
  if (hasWeekKeys || hasWeekArray) {
    const source = hasWeekArray ? body.approved_weeks : FULFILLED_WEEK_KEYS.map((key) => body[key]);
    const weeks = FULFILLED_WEEK_KEYS.map((_, index) => normalizeFulfilledWeek(source[index]));
    if (weeks.some((value) => value !== null)) {
      return {
        amount: weeks.reduce((sum, value) => sum + (value || 0), 0),
        weeks,
        amount_set: 1,
      };
    }
  }
  return {
    amount: normalizeApprovedAmount(body.approved_amount),
    weeks: [null, null, null, null],
    amount_set: 1,
  };
}

function fulfilledSqlValues(data) {
  return [data.amount, data.amount_set, ...data.weeks.map((value) => value ?? null)];
}

function saveFulfilledAmount(subId, data, stamp = nowIso()) {
  db.prepare(`UPDATE submissions SET approved_amount = ?, approved_amount_set = ?,
    approved_week1 = ?, approved_week2 = ?, approved_week3 = ?, approved_week4 = ?, updated_at = ? WHERE id = ?`)
    .run(...fulfilledSqlValues(data), stamp, subId);
}

function normalizeSignatureData(value) {
  const raw = String(value || '').trim();
  if (!raw) {
    const e = new Error('Tanda tangan approver wajib diisi');
    e.status = 400;
    throw e;
  }
  const match = raw.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) {
    const e = new Error('Format tanda tangan harus PNG atau JPEG');
    e.status = 400;
    throw e;
  }
  const normalized = `data:image/${match[1]};base64,${match[2].replace(/\s+/g, '')}`;
  const bytes = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if ((match[1] === 'png' && !isPng) || (match[1] === 'jpeg' && !isJpeg)) {
    const e = new Error('Data tanda tangan bukan gambar PNG/JPEG yang valid');
    e.status = 400;
    throw e;
  }
  if (!bytes.length || bytes.length > 1024 * 1024) {
    const e = new Error('Ukuran tanda tangan maksimal 1 MB');
    e.status = 400;
    throw e;
  }
  return normalized;
}

function canDeleteSubmission(user, sub) {
  if (!user || !sub) return false;
  if (user.role === 'admin') return true;
  if (isRegional(user) && sub.regional_id === user.regional_id) return true;
  return sub.status === 'draft' && sub.user_id === user.id;
}

function submissionItemsReady(items) {
  const meaningful = items.filter((it) => String(it.uraian || '').trim()
    || String(it.keterangan || '').trim()
    || [it.week1, it.week2, it.week3, it.week4].some((w) => num(w) > 0));
  return meaningful.length > 0 && meaningful.every((it) => String(it.uraian || '').trim());
}

function loadSubmission(id) {
  return db.prepare(`
    SELECT s.*, r.name AS regional_name, r.code AS regional_code, u.name AS user_name, u.title AS user_title,
           u.employee_code AS user_employee_code, u.email AS user_email
    FROM submissions s
    JOIN regionals r ON r.id = s.regional_id
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).get(id);
}

function approvalEligible(user, appr) {
  if (user.role === 'admin') return true;
  if (appr.approver_user_id) return appr.approver_user_id === user.id;
  return appr.role === user.role;
}

function submissionDetailPayload(user, sub) {
  const items = db.prepare('SELECT * FROM submission_items WHERE submission_id = ? ORDER BY line_no').all(sub.id);
  const approvals = db.prepare(`
    SELECT a.*, u.name AS user_name, u.title AS user_title, u.employee_code AS user_employee_code
    FROM submission_approvals a LEFT JOIN users u ON u.id = a.approver_user_id
    WHERE a.submission_id = ? ORDER BY a.level
  `).all(sub.id);
  const pending = approvals.find((a) => a.status === 'pending');
  const canEdit = (sub.status === 'draft' || sub.status === 'rejected') &&
    (user.role === 'admin' || sub.user_id === user.id);
  return {
    submission: sub,
    items,
    approvals: approvals.map((a) => ({
      ...a,
      can_act: sub.status === 'submitted' && a.status === 'pending' && pending && a.id === pending.id && approvalEligible(user, a),
    })),
    can_edit: canEdit,
    can_delete: canDeleteSubmission(user, sub),
    can_manage_amount: canManageSubmissionAmount(user),
    can_submit: canEdit && submissionItemsReady(items),
    steps: db.prepare('SELECT level, title, role, user_id FROM approval_steps WHERE regional_id = ? AND active = 1 ORDER BY level').all(sub.regional_id),
  };
}

route('GET', '/api/submissions', ({ user, query }) => {
  const where = ['1=1'];
  const params = [];
  const scopedRegional = isRegional(user) && user.regional_type !== 'head_office';
  if (scopedRegional) { where.push('s.regional_id = ?'); params.push(user.regional_id); }
  else if (query.regional_id) { where.push('s.regional_id = ?'); params.push(Number(query.regional_id)); }
  if (query.period && PERIOD_RE.test(query.period)) { where.push('s.period = ?'); params.push(query.period); }
  if (query.status && query.status !== 'all') { where.push('s.status = ?'); params.push(String(query.status)); }
  if (query.q) {
    where.push(`(s.number LIKE ? OR u.name LIKE ? OR r.name LIKE ? OR EXISTS (
      SELECT 1 FROM submission_items si
      LEFT JOIN accounts sa ON sa.code = si.account_code
      WHERE si.submission_id = s.id AND (si.account_code LIKE ? OR sa.name LIKE ?)
    ))`);
    const like = `%${String(query.q).trim()}%`;
    params.push(like, like, like, like, like);
  }
  const rows = db.prepare(`
    SELECT s.*, r.name AS regional_name, r.code AS regional_code, u.name AS user_name,
      (SELECT COUNT(*) FROM submission_items i WHERE i.submission_id = s.id) AS item_count,
      (SELECT GROUP_CONCAT(DISTINCT COALESCE(si.account_code, '') || ' ' || COALESCE(a.name, ''))
       FROM submission_items si LEFT JOIN accounts a ON a.code = si.account_code
       WHERE si.submission_id = s.id) AS account_search,
      (SELECT a.title FROM submission_approvals a WHERE a.submission_id = s.id AND a.status = 'pending' ORDER BY a.level LIMIT 1) AS pending_step,
      (SELECT a.approver_name FROM submission_approvals a WHERE a.submission_id = s.id AND a.status = 'pending' ORDER BY a.level LIMIT 1) AS pending_approver
    FROM submissions s
    JOIN regionals r ON r.id = s.regional_id
    JOIN users u ON u.id = s.user_id
    WHERE ${where.join(' AND ')}
    ORDER BY s.created_at DESC, s.id DESC
    LIMIT 200
  `).all(...params);
  const rowsWithAccess = rows.map((row) => ({
    ...row,
    can_delete: canDeleteSubmission(user, row),
    can_manage_amount: canManageSubmissionAmount(user),
  }));

  const countsRows = db.prepare(`
    SELECT s.status, COUNT(*) AS n FROM submissions s
    ${scopedRegional ? 'WHERE s.regional_id = ?' : ''}
    GROUP BY s.status
  `).all(...(scopedRegional ? [user.regional_id] : []));
  const counts = { all: 0, draft: 0, submitted: 0, approved: 0, rejected: 0 };
  for (const c of countsRows) { counts[c.status] = c.n; counts.all += c.n; }
  return { submissions: rowsWithAccess, counts, can_export: canExportSubmissions(user) };
}, { menu: ['pengajuan', 'persetujuan'] });

route('GET', '/api/submissions/export.xlsx', ({ user, query, res }) => {
  if (!canExportSubmissions(user)) {
    const e = new Error('Anda tidak memiliki akses untuk export pengajuan'); e.status = 403; throw e;
  }
  const where = ['1=1'];
  const params = [];
  if (query.period && PERIOD_RE.test(query.period)) { where.push('s.period = ?'); params.push(query.period); }
  if (query.status && query.status !== 'all') { where.push('s.status = ?'); params.push(String(query.status)); }
  if (query.regional_id) { where.push('s.regional_id = ?'); params.push(Number(query.regional_id)); }
  if (query.q) {
    where.push(`(s.number LIKE ? OR u.name LIKE ? OR r.name LIKE ? OR EXISTS (
      SELECT 1 FROM submission_items si
      LEFT JOIN accounts sa ON sa.code = si.account_code
      WHERE si.submission_id = s.id AND (si.account_code LIKE ? OR sa.name LIKE ?)
    ))`);
    const like = `%${String(query.q).trim()}%`;
    params.push(like, like, like, like, like);
  }
  const rows = db.prepare(`
    SELECT s.*, r.name AS regional_name, r.code AS regional_code, u.name AS user_name,
      (SELECT a.title FROM submission_approvals a WHERE a.submission_id = s.id AND a.status = 'pending' ORDER BY a.level LIMIT 1) AS pending_step
    FROM submissions s
    JOIN regionals r ON r.id = s.regional_id
    JOIN users u ON u.id = s.user_id
    WHERE ${where.join(' AND ')}
    ORDER BY s.created_at DESC, s.id DESC
  `).all(...params);
  const items = db.prepare(`
    SELECT s.id AS submission_id, s.number, r.name AS regional_name,
           i.line_no, i.uraian, i.account_code, i.keterangan, i.week1, i.week2, i.week3, i.week4
    FROM submission_items i
    JOIN submissions s ON s.id = i.submission_id
    JOIN users u ON u.id = s.user_id
    JOIN regionals r ON r.id = s.regional_id
    WHERE ${where.join(' AND ')}
    ORDER BY s.created_at DESC, s.id DESC, i.line_no
  `).all(...params);
  const statusLabels = { draft: 'Draft', submitted: 'Menunggu Approval', approved: 'Disetujui', rejected: 'Ditolak' };
  const workbook = createXlsx([
    {
      name: 'Daftar Pengajuan',
      headers: ['No. Pengajuan', 'Periode', 'Regional', 'Pemohon', 'Status', 'Total Kebutuhan', 'Saldo Awal', 'Diajukan',
        'Dipenuhi Minggu 1', 'Dipenuhi Minggu 2', 'Dipenuhi Minggu 3', 'Dipenuhi Minggu 4', 'Total Dipenuhi',
        'Tanggal Dibuat', 'Tanggal Diajukan', 'Tanggal Diputuskan', 'Approver Berikutnya'],
      widths: [24, 12, 24, 24, 20, 18, 16, 18, 18, 18, 18, 18, 18, 22, 22, 22, 34],
      numericColumns: [5, 6, 7, 8, 9, 10, 11, 12],
      rows: rows.map((s) => [s.number, s.period, s.regional_name, s.user_name, statusLabels[s.status] || s.status,
        s.total_amount, s.saldo_awal, s.requested_amount,
        s.approved_week1, s.approved_week2, s.approved_week3, s.approved_week4,
        s.approved_amount_set || s.approved_amount > 0 ? s.approved_amount : '',
        s.created_at, s.submitted_at, s.decided_at, s.pending_step || '']),
    },
    {
      name: 'Rincian Pengajuan',
      headers: ['No. Pengajuan', 'Regional', 'No. Baris', 'Uraian', 'Kode Akun', 'Nama Proyek', 'Minggu 1', 'Minggu 2', 'Minggu 3', 'Minggu 4', 'Jumlah'],
      widths: [24, 24, 10, 42, 14, 32, 16, 16, 16, 16, 18],
      numericColumns: [2, 6, 7, 8, 9, 10],
      rows: items.map((it) => [it.number, it.regional_name, it.line_no, it.uraian, it.account_code, it.keterangan,
        it.week1, it.week2, it.week3, it.week4, it.week1 + it.week2 + it.week3 + it.week4]),
    },
  ]);
  const stamp = new Date().toISOString().slice(0, 10);
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="pengajuan-${stamp}.xlsx"`,
    'Content-Length': workbook.length,
    'Cache-Control': 'no-store',
  });
  res.end(workbook);
}, { menu: ['pengajuan', 'persetujuan'] });

route('GET', '/api/submissions/:id', ({ user, params }) => {
  const sub = loadSubmission(Number(params.id));
  submissionScopeCheck(user, sub);
  return submissionDetailPayload(user, sub);
}, { menu: ['pengajuan', 'persetujuan'] });

function canCreateForRegion(user, regionalId) {
  if (user.role === 'admin') return true;
  if (!hasMenu(user, 'pengajuan-baru')) return false;
  if (isRegional(user)) return user.regional_id === regionalId;
  return true;
}

route('POST', '/api/submissions', ({ user, body }) => {
  const period = String(body.period || currentPeriod());
  if (!PERIOD_RE.test(period)) { const e = new Error('Periode harus format YYYY-MM'); e.status = 400; throw e; }
  const regionalId = isRegional(user) ? user.regional_id : Number(body.regional_id || user.regional_id);
  if (!regionalId) { const e = new Error('Regional wajib dipilih'); e.status = 400; throw e; }
  if (!canCreateForRegion(user, regionalId)) {
    const e = new Error('Anda tidak memiliki hak Buat Pengajuan untuk regional ini'); e.status = 403; throw e;
  }
  const region = db.prepare('SELECT * FROM regionals WHERE id = ? AND active = 1').get(regionalId);
  if (!region) { const e = new Error('Regional tidak ditemukan / nonaktif'); e.status = 400; throw e; }
  const items = normalizeItems(body.items, true);
  const saldo = Math.max(0, num(body.saldo_awal));
  const total = items.reduce((s, it) => s + it.weeks.reduce((a, b) => a + b, 0), 0);
  const requested = Math.max(0, total - saldo);
  const number = generateSubmissionNumber(region.code, period);

  const id = Number(db.prepare(`
    INSERT INTO submissions (number, regional_id, user_id, period, status, saldo_awal, total_amount, requested_amount, approved_amount, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, 0, ?, ?, ?)
  `).run(number, regionalId, user.id, period, saldo, total, requested, String(body.note || ''), nowIso(), nowIso()).lastInsertRowid);
  saveSubmissionItems(id, items);
  audit(user, 'create', 'submission', id, number);
  return { id, number, ok: true };
}, { menu: ['pengajuan-baru'] });

route('PUT', '/api/submissions/:id', ({ user, params, body }) => {
  const sub = loadSubmission(Number(params.id));
  submissionScopeCheck(user, sub);
  if (sub.status !== 'draft' && sub.status !== 'rejected') {
    const e = new Error('Pengajuan yang sudah diajukan tidak dapat diubah'); e.status = 400; throw e;
  }
  if (user.role !== 'admin' && sub.user_id !== user.id) {
    const e = new Error('Hanya pembuat pengajuan yang dapat mengubah'); e.status = 403; throw e;
  }
  const period = body.period && PERIOD_RE.test(body.period) ? body.period : sub.period;
  const items = normalizeItems(body.items, true);
  const saldo = Math.max(0, num(body.saldo_awal));
  const total = items.reduce((s, it) => s + it.weeks.reduce((a, b) => a + b, 0), 0);
  const requested = Math.max(0, total - saldo);
  tx(() => {
    db.prepare(`UPDATE submissions SET period = ?, saldo_awal = ?, total_amount = ?, requested_amount = ?, note = ?, updated_at = ? WHERE id = ?`)
      .run(period, saldo, total, requested, body.note != null ? String(body.note) : sub.note, nowIso(), sub.id);
    saveSubmissionItems(sub.id, items);
  });
  audit(user, 'update', 'submission', sub.id, sub.number);
  return { ok: true };
});

route('PATCH', '/api/submissions/:id/amount', ({ user, params, body }) => {
  const sub = loadSubmission(Number(params.id));
  if (!canManageSubmissionAmount(user)) {
    const e = new Error('Hanya Head Office, Administrator, dan Finance yang dapat mengisi nilai pengajuan');
    e.status = 403;
    throw e;
  }
  submissionScopeCheck(user, sub);
  const fulfilled = normalizeFulfilledInput(body);
  saveFulfilledAmount(sub.id, fulfilled);
  audit(user, 'update_amount', 'submission', sub.id,
    `${sub.number} · ${sub.approved_amount} → ${fulfilled.amount} · minggu ${fulfilled.weeks.map((w) => w ?? 0).join('/')}`);
  return {
    ok: true,
    approved_amount: fulfilled.amount,
    approved_amount_set: fulfilled.amount_set,
    approved_week1: fulfilled.weeks[0],
    approved_week2: fulfilled.weeks[1],
    approved_week3: fulfilled.weeks[2],
    approved_week4: fulfilled.weeks[3],
  };
});

route('DELETE', '/api/submissions/:id', ({ user, params }) => {
  const sub = loadSubmission(Number(params.id));
  submissionScopeCheck(user, sub);
  if (!canDeleteSubmission(user, sub)) {
    const e = new Error('Anda tidak memiliki hak menghapus pengajuan ini');
    e.status = 403;
    throw e;
  }
  db.prepare('DELETE FROM submissions WHERE id = ?').run(sub.id);
  audit(user, 'delete', 'submission', sub.id, `${sub.number} · ${sub.status} · ${sub.regional_code}`);
  return { ok: true };
});

function currentPendingApproval(submissionId) {
  return db.prepare(`SELECT * FROM submission_approvals WHERE submission_id = ? AND status = 'pending' ORDER BY level LIMIT 1`).get(submissionId);
}

function performApproval(user, sub, pending, body = {}) {
  const note = String(body.note || '').trim();
  const signatureData = normalizeSignatureData(body.signature_data);
  const hasAmountOverride = (body.approved_amount != null && String(body.approved_amount).trim() !== '')
    || FULFILLED_WEEK_KEYS.some((key) => body[key] != null && String(body[key]).trim() !== '')
    || (Array.isArray(body.approved_weeks) && body.approved_weeks.some((value) => value != null && String(value).trim() !== ''));
  const approvedOverride = hasAmountOverride ? normalizeFulfilledInput(body) : null;
  const actedAt = nowIso();
  const storedNote = note || (approvedOverride != null ? `Disetujui Rp ${approvedOverride.amount.toLocaleString('id-ID')}` : 'Disetujui');
  db.prepare(`UPDATE submission_approvals SET status = 'approved', note = ?, acted_at = ?, approver_name = ?, approver_employee_code = ?, signature_data = ? WHERE id = ?`)
    .run(storedNote, actedAt, user.name, user.employee_code || pending.approver_employee_code || null, signatureData, pending.id);
  const remaining = db.prepare(`SELECT COUNT(*) AS n FROM submission_approvals WHERE submission_id = ? AND status = 'pending'`).get(sub.id).n;
  let final = false;
  if (remaining === 0) {
    final = true;
    const amount = approvedOverride?.amount
      ?? (sub.approved_amount_set || sub.approved_amount > 0 ? sub.approved_amount : sub.requested_amount);
    const weeks = approvedOverride?.weeks || [sub.approved_week1, sub.approved_week2, sub.approved_week3, sub.approved_week4];
    const finalData = { amount, weeks, amount_set: 1 };
    db.prepare(`UPDATE submissions SET status = 'approved', approved_amount = ?, approved_amount_set = ?,
      approved_week1 = ?, approved_week2 = ?, approved_week3 = ?, approved_week4 = ?, decided_at = ?, updated_at = ? WHERE id = ?`)
      .run(...fulfilledSqlValues(finalData), actedAt, actedAt, sub.id);
  }
  invalidateApprovalTokens(pending.id);
  return {
    final,
    nextPending: final ? null : currentPendingApproval(sub.id),
    approval: { ...pending, status: 'approved', note: storedNote, acted_at: actedAt },
  };
}

function performRejection(user, sub, pending, body = {}) {
  const note = String(body.note || '').trim();
  if (!note) { const e = new Error('Alasan penolakan wajib diisi'); e.status = 400; throw e; }
  const actedAt = nowIso();
  db.prepare(`UPDATE submission_approvals SET status = 'rejected', note = ?, acted_at = ?, approver_name = ?, approver_employee_code = ? WHERE id = ?`)
    .run(note, actedAt, user.name, user.employee_code || pending.approver_employee_code || null, pending.id);
  db.prepare(`UPDATE submissions SET status = 'rejected', note = ?, decided_at = ?, updated_at = ? WHERE id = ?`)
    .run(note, actedAt, actedAt, sub.id);
  invalidateApprovalTokens(pending.id);
  return { approval: { ...pending, status: 'rejected', note, acted_at: actedAt } };
}

function notifyAfterApproval(submissionId, result) {
  const sub = loadSubmission(submissionId);
  notifyRequesterDecision(sub, 'approved', result.approval, result.nextPending);
  if (result.nextPending) notifyPendingApproval(sub, result.nextPending);
}

function notifyAfterRejection(submissionId, result) {
  const sub = loadSubmission(submissionId);
  notifyRequesterDecision(sub, 'rejected', result.approval, null);
}

route('POST', '/api/submissions/:id/submit', ({ user, params, body }) => {
  const sub = loadSubmission(Number(params.id));
  submissionScopeCheck(user, sub);
  if (sub.status !== 'draft' && sub.status !== 'rejected') {
    const e = new Error('Pengajuan ini sudah diajukan'); e.status = 400; throw e;
  }
  if (user.role !== 'admin' && sub.user_id !== user.id) {
    const e = new Error('Hanya pembuat pengajuan yang dapat mengajukan'); e.status = 403; throw e;
  }
  const items = db.prepare('SELECT * FROM submission_items WHERE submission_id = ? ORDER BY line_no').all(sub.id);
  if (!submissionItemsReady(items)) {
    const e = new Error('Lengkapi uraian pada minimal satu baris rincian sebelum mengajukan');
    e.status = 400;
    throw e;
  }
  const steps = db.prepare('SELECT * FROM approval_steps WHERE regional_id = ? AND active = 1 ORDER BY level').all(sub.regional_id);
  if (steps.length === 0) {
    const e = new Error('Alur approval belum dikonfigurasi untuk regional ini. Hubungi administrator.');
    e.status = 400; throw e;
  }
  const note = body.note != null ? String(body.note) : sub.note;
  const stamp = nowIso();
  tx(() => {
    db.prepare('DELETE FROM submission_approvals WHERE submission_id = ?').run(sub.id);
    const ins = db.prepare(`INSERT INTO submission_approvals
      (submission_id, level, title, role, approver_user_id, approver_name, approver_employee_code, status, note, acted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const st of steps) {
      // Tahap "Dibuat oleh" otomatis terisi oleh pembuat pengajuan.
      if (st.role === 'admin_reg') {
        ins.run(sub.id, st.level, st.title, st.role, sub.user_id, sub.user_name, sub.user_employee_code || null, 'approved', 'Dibuat dan diajukan', stamp);
        continue;
      }
      let approverId = null;
      let approverName = null;
      let approverEmp = null;
      if (st.employee_code) {
        const employee = db.prepare('SELECT code, name FROM employees WHERE code = ?').get(st.employee_code);
        if (employee) { approverName = employee.name; approverEmp = employee.code; }
        const linked = db.prepare(`
          SELECT id, name, employee_code FROM users
          WHERE employee_code = ? AND active = 1
          ORDER BY (role = ?) DESC, (regional_id = ?) DESC, id LIMIT 1
        `).get(st.employee_code, st.role, sub.regional_id);
        if (linked) { approverId = linked.id; if (!approverName) approverName = linked.name; }
      }
      if (!approverId && !st.employee_code && st.user_id) {
        const u = db.prepare('SELECT id, name, employee_code, active FROM users WHERE id = ?').get(st.user_id);
        if (u && u.active) {
          approverId = u.id;
          approverName = u.name;
          approverEmp = u.employee_code || null;
        }
      }
      if (!approverId && !approverName) {
        const candidates = db.prepare('SELECT id, name, employee_code FROM users WHERE role = ? AND active = 1 ORDER BY id').all(st.role);
        if (candidates.length === 1) {
          approverId = candidates[0].id;
          approverName = candidates[0].name;
          approverEmp = candidates[0].employee_code || null;
        } else if (candidates.length > 1) {
          approverName = `Semua ${ROLE_LABELS[st.role] || st.role}`;
        }
      }
      ins.run(sub.id, st.level, st.title, st.role, approverId, approverName || st.title, approverEmp, 'pending', null, null);
    }
    db.prepare(`UPDATE submissions SET status = 'submitted', submitted_at = ?, decided_at = NULL, note = ?, updated_at = ? WHERE id = ?`)
      .run(stamp, note, stamp, sub.id);
  });
  audit(user, 'submit', 'submission', sub.id, sub.number);
  const fresh = loadSubmission(sub.id);
  const pending = currentPendingApproval(sub.id);
  notifyRequesterSubmission(fresh);
  if (pending) notifyPendingApproval(fresh, pending);
  return { ok: true };
});

route('POST', '/api/submissions/:id/approve', ({ user, params, body }) => {
  const sub = loadSubmission(Number(params.id));
  submissionScopeCheck(user, sub);
  if (sub.status !== 'submitted') { const e = new Error('Pengajuan tidak dalam status menunggu approval'); e.status = 400; throw e; }
  const pending = currentPendingApproval(sub.id);
  if (!pending) { const e = new Error('Tidak ada tahap approval yang menunggu'); e.status = 400; throw e; }
  if (!approvalEligible(user, pending)) {
    const e = new Error('Anda bukan approver untuk tahap ini'); e.status = 403; throw e;
  }
  const result = tx(() => performApproval(user, sub, pending, body));
  audit(user, 'approve', 'submission', sub.id, `${sub.number} level ${pending.level}`);
  notifyAfterApproval(sub.id, result);
  return { ok: true, status: result.final ? 'approved' : 'submitted' };
});

route('POST', '/api/submissions/:id/reject', ({ user, params, body }) => {
  const sub = loadSubmission(Number(params.id));
  submissionScopeCheck(user, sub);
  if (sub.status !== 'submitted') { const e = new Error('Pengajuan tidak dalam status menunggu approval'); e.status = 400; throw e; }
  const pending = currentPendingApproval(sub.id);
  if (!pending) { const e = new Error('Tidak ada tahap approval yang menunggu'); e.status = 400; throw e; }
  if (!approvalEligible(user, pending)) {
    const e = new Error('Anda bukan approver untuk tahap ini'); e.status = 403; throw e;
  }
  const result = tx(() => performRejection(user, sub, pending, body));
  audit(user, 'reject', 'submission', sub.id, sub.number);
  notifyAfterRejection(sub.id, result);
  return { ok: true, status: 'rejected' };
});

route('GET', '/api/public/email-approval', ({ query }) => {
  const data = getEmailApprovalToken(query.token);
  return {
    valid: true,
    expires_at: data.expires_at,
    approver: { name: data.user.name, email: data.user.email },
    submission: {
      id: data.submission.id,
      number: data.submission.number,
      regional_name: data.submission.regional_name,
      user_name: data.submission.user_name,
      period: data.submission.period,
      total_amount: data.submission.total_amount,
      saldo_awal: data.submission.saldo_awal,
      requested_amount: data.submission.requested_amount,
      note: data.submission.note,
      submitted_at: data.submission.submitted_at,
    },
    approval: {
      id: data.approval.id,
      level: data.approval.level,
      title: data.approval.title,
      role: data.approval.role,
      approver_name: data.approval.approver_name,
    },
    items: data.items,
  };
}, { auth: false });

route('POST', '/api/public/email-approval', ({ body }) => {
  const action = String(body.action || '').trim();
  if (!['approve', 'reject'].includes(action)) {
    const e = new Error('Aksi approval tidak valid'); e.status = 400; throw e;
  }
  const tokenData = getEmailApprovalToken(body.token);
  submissionScopeCheck(tokenData.user, tokenData.submission);
  const result = tx(() => {
    if (!consumeEmailApprovalToken(tokenData.token_hash)) {
      const e = new Error('Tautan approval sudah digunakan'); e.status = 410; throw e;
    }
    const sub = loadSubmission(tokenData.submission.id);
    submissionScopeCheck(tokenData.user, sub);
    if (sub.status !== 'submitted') {
      const e = new Error('Pengajuan tidak dalam status menunggu approval'); e.status = 409; throw e;
    }
    const pending = currentPendingApproval(sub.id);
    if (!pending || pending.id !== tokenData.approval.id) {
      const e = new Error('Tahap approval sudah berubah'); e.status = 409; throw e;
    }
    if (!approvalEligible(tokenData.user, pending)) {
      const e = new Error('Anda bukan approver untuk tahap ini'); e.status = 403; throw e;
    }
    return action === 'approve'
      ? performApproval(tokenData.user, sub, pending, body)
      : performRejection(tokenData.user, sub, pending, body);
  });
  audit(tokenData.user, action, 'submission', tokenData.submission.id,
    `${tokenData.submission.number} level ${tokenData.approval.level} melalui email`);
  if (action === 'approve') notifyAfterApproval(tokenData.submission.id, result);
  else notifyAfterRejection(tokenData.submission.id, result);
  return { ok: true, status: action === 'approve' ? (result.final ? 'approved' : 'submitted') : 'rejected' };
}, { auth: false });

route('GET', '/api/approvals/pending', ({ user }) => {
  const base = `
    SELECT sa.id AS approval_id, sa.level, sa.title AS step_title, sa.approver_name, sa.status,
           s.id AS submission_id, s.number, s.period, s.status AS submission_status,
           s.total_amount, s.requested_amount, s.approved_amount, s.submitted_at,
           r.name AS regional_name, r.code AS regional_code, u.name AS user_name
    FROM submission_approvals sa
    JOIN submissions s ON s.id = sa.submission_id
    JOIN regionals r ON r.id = s.regional_id
    JOIN users u ON u.id = s.user_id
    WHERE sa.status = 'pending' AND s.status = 'submitted'
      AND sa.level = (SELECT MIN(x.level) FROM submission_approvals x WHERE x.submission_id = s.id AND x.status = 'pending')
  `;
  let rows;
  if (user.role === 'admin') {
    rows = db.prepare(`${base} ORDER BY s.submitted_at`).all();
  } else {
    rows = db.prepare(`${base} AND (sa.approver_user_id = ? OR (sa.approver_user_id IS NULL AND sa.role = ?)) ORDER BY s.submitted_at`)
      .all(user.id, user.role);
  }
  return { approvals: rows };
}, { menu: ['persetujuan'] });

/* ------------------------------------------------------------------ */
/* Journals (jurnal pemakaian regional)                               */
/* ------------------------------------------------------------------ */

function journalNo(regionalCode, date) {
  const ym = date.slice(0, 7).replace('-', '');
  const prefix = `JM/${regionalCode}/${ym}/`;
  const row = db.prepare("SELECT journal_no FROM journals WHERE journal_no LIKE ? ORDER BY id DESC LIMIT 1").get(`${prefix}%`);
  let n = 1;
  if (row) {
    const parsed = Number(String(row.journal_no).split('/').pop());
    if (Number.isFinite(parsed)) n = parsed + 1;
  }
  return `${prefix}${String(n).padStart(4, '0')}`;
}

function journalFilters(user, query) {
  const where = ['1=1'];
  const params = [];
  const regionalId = scopedRegionalId(user, query);
  if (regionalId) { where.push('j.regional_id = ?'); params.push(regionalId); }
  if (query.period && PERIOD_RE.test(query.period)) { where.push('substr(j.date, 1, 7) = ?'); params.push(query.period); }
  if (query.from && DATE_RE.test(query.from)) { where.push('j.date >= ?'); params.push(query.from); }
  if (query.to && DATE_RE.test(query.to)) { where.push('j.date <= ?'); params.push(query.to); }
  if (query.account) { where.push('j.account_code LIKE ?'); params.push(`${String(query.account)}%`); }
  if (query.employee_code) { where.push('j.employee_code = ?'); params.push(String(query.employee_code)); }
  if (query.flow && ['debit', 'credit'].includes(query.flow)) { where.push('j.flow = ?'); params.push(query.flow); }
  if (query.q) {
    where.push(`(j.uraian LIKE ? OR j.penerima LIKE ? OR j.journal_no LIKE ? OR j.keterangan LIKE ?
      OR j.project_code LIKE ? OR j.project_name LIKE ? OR j.po_number LIKE ? OR j.account_code LIKE ?
      OR EXISTS (SELECT 1 FROM accounts qa WHERE qa.code = j.account_code AND qa.name LIKE ?))`);
    const like = `%${String(query.q).trim()}%`;
    params.push(like, like, like, like, like, like, like, like, like);
  }
  return { where, params };
}

route('GET', '/api/projects', ({ user, query }) => {
  const rid = scopedRegionalId(user, query);
  const where = [];
  const params = [];
  if (rid) {
    const region = db.prepare('SELECT code FROM regionals WHERE id = ?').get(rid);
    where.push('p.regional = ?');
    params.push(region?.code || '');
  }
  if (query.q) {
    where.push('(p.code LIKE ? OR p.purchase_name LIKE ? OR p.po_number LIKE ? OR p.site LIKE ?)');
    const like = `%${String(query.q).trim()}%`;
    params.push(like, like, like, like);
  }
  const limit = Math.min(1000, Math.max(20, Number(query.limit) || 500));
  const rows = db.prepare(`
    SELECT p.rowid AS id, p.code, p.type, p.regional, p.year, p.site, p.site_id, p.operator, p.po_number, p.purchase_name, p.status, p.amount
    FROM projects p
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY p.year DESC, p.code
    LIMIT ${limit}
  `).all(...params);
  return { projects: rows, source_sheet: PROJECT_SHEET };
}, { menu: ['jurnal', 'pengajuan', 'master-project'] });

route('POST', '/api/projects/sync', ({ user }) => {
  let result;
  try {
    result = syncProjects(db, SOURCE_WORKBOOK);
  } catch (err) {
    const e = new Error(`Gagal membaca sheet "${PROJECT_SHEET}": ${err.message}`);
    e.status = 400;
    throw e;
  }
  if (!result) {
    const e = new Error('File Excel sumber tidak ditemukan di server');
    e.status = 404;
    throw e;
  }
  audit(user, 'sync', 'project', 0, `${result.total} project dari sheet "${PROJECT_SHEET}"`);
  return { ok: true, ...result, source: path.basename(result.source) };
}, { roles: ['admin'] });

function validateProject(body, existing = null) {
  const code = String(body.code || '').trim();
  const purchaseName = String(body.purchase_name || '').trim();
  if (!code) { const e = new Error('SO Number / kode proyek wajib diisi'); e.status = 400; throw e; }
  if (!purchaseName) { const e = new Error('Nama proyek wajib diisi'); e.status = 400; throw e; }
  if (code.length > 80 || purchaseName.length > 255) { const e = new Error('Kode atau nama proyek terlalu panjang'); e.status = 400; throw e; }
  const year = String(body.year || '').trim();
  if (year && !/^\d{4}$/.test(year)) { const e = new Error('Tahun proyek tidak valid'); e.status = 400; throw e; }
  const amount = Number(body.amount || 0);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e15) { const e = new Error('Nilai proyek tidak valid'); e.status = 400; throw e; }
  const data = {
    code,
    type: String(body.type || '').trim(),
    regional: String(body.regional || '').trim().toUpperCase(),
    year,
    site: String(body.site || '').trim(),
    site_id: String(body.site_id || '').trim() || null,
    operator: String(body.operator || '').trim() || null,
    po_number: String(body.po_number || '').trim(),
    purchase_name: purchaseName,
    amount,
    status: String(body.status || '').trim() || null,
  };
  const duplicate = db.prepare(`SELECT rowid AS id FROM projects
    WHERE lower(code) = lower(?) AND lower(COALESCE(po_number, '')) = lower(?) AND lower(COALESCE(regional, '')) = lower(?)
      AND rowid <> ? LIMIT 1`).get(data.code, data.po_number, data.regional, existing?.id || 0);
  if (duplicate) { const e = new Error('Proyek dengan SO Number, PO, dan regional yang sama sudah ada'); e.status = 409; throw e; }
  return data;
}

function projectValues(data) {
  return [data.code, data.type, data.regional, data.year, data.site, data.site_id, data.operator,
    data.po_number, data.purchase_name, data.amount, data.status];
}

route('POST', '/api/projects', ({ user, body }) => {
  const data = validateProject(body);
  const result = db.prepare(`INSERT INTO projects (code, type, regional, year, site, site_id, operator, po_number, purchase_name, amount, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...projectValues(data));
  const id = Number(result.lastInsertRowid);
  audit(user, 'create', 'project', id, `${data.code} · ${data.purchase_name}`);
  return { ok: true, id };
}, { roles: ['admin', 'finance'] });

route('PUT', '/api/projects/:id', ({ user, params, body }) => {
  const existing = db.prepare('SELECT rowid AS id, * FROM projects WHERE rowid = ?').get(Number(params.id));
  if (!existing) { const e = new Error('Proyek tidak ditemukan'); e.status = 404; throw e; }
  const data = validateProject(body, existing);
  db.prepare(`UPDATE projects SET code = ?, type = ?, regional = ?, year = ?, site = ?, site_id = ?, operator = ?,
    po_number = ?, purchase_name = ?, amount = ?, status = ? WHERE rowid = ?`)
    .run(...projectValues(data), existing.id);
  audit(user, 'update', 'project', existing.id, `${data.code} · ${data.purchase_name}`);
  return { ok: true, id: existing.id };
}, { roles: ['admin', 'finance'] });

route('DELETE', '/api/projects/:id', ({ user, params }) => {
  const existing = db.prepare('SELECT rowid AS id, code, purchase_name FROM projects WHERE rowid = ?').get(Number(params.id));
  if (!existing) { const e = new Error('Proyek tidak ditemukan'); e.status = 404; throw e; }
  db.prepare('DELETE FROM projects WHERE rowid = ?').run(existing.id);
  audit(user, 'delete', 'project', existing.id, `${existing.code} · ${existing.purchase_name}`);
  return { ok: true };
}, { roles: ['admin', 'finance'] });

route('GET', '/api/journals', ({ user, query }) => {
  const { where, params } = journalFilters(user, query);
  const limit = Math.min(500, Math.max(20, Number(query.limit) || 200));
  const rows = db.prepare(`
    SELECT j.*, r.name AS regional_name, r.code AS regional_code, a.name AS account_name,
           e.category AS employee_category
    FROM journals j
    JOIN regionals r ON r.id = j.regional_id
    LEFT JOIN accounts a ON a.code = j.account_code
    LEFT JOIN employees e ON e.code = j.employee_code
    WHERE ${where.join(' AND ')}
    ORDER BY j.date DESC, j.id DESC
    LIMIT ${limit}
  `).all(...params);
  const summary = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(j.debit), 0) AS debit, COALESCE(SUM(j.credit), 0) AS credit
    FROM journals j WHERE ${where.join(' AND ')}
  `).get(...params);
  return { journals: rows, summary };
}, { menu: ['jurnal'] });

route('GET', '/api/journals/:id', ({ user, params }) => {
  const row = db.prepare(`
    SELECT j.*, r.name AS regional_name, a.name AS account_name, e.category AS employee_category
    FROM journals j JOIN regionals r ON r.id = j.regional_id
    LEFT JOIN accounts a ON a.code = j.account_code
    LEFT JOIN employees e ON e.code = j.employee_code
    WHERE j.id = ?
  `).get(Number(params.id));
  if (!row) { const e = new Error('Jurnal tidak ditemukan'); e.status = 404; throw e; }
  if (isRegional(user) && row.regional_id !== user.regional_id) {
    const e = new Error('Anda tidak memiliki akses ke jurnal regional lain'); e.status = 403; throw e;
  }
  return { journal: row };
}, { menu: ['jurnal'] });

function resolveJournalRegion(user, body, existing) {
  if (isRegional(user)) return user.regional_id;
  if (existing) return existing.regional_id;
  const rid = Number(body.regional_id);
  if (!rid) { const e = new Error('Regional wajib dipilih'); e.status = 400; throw e; }
  if (!db.prepare('SELECT id FROM regionals WHERE id = ? AND active = 1').get(rid)) {
    const e = new Error('Regional tidak ditemukan / nonaktif'); e.status = 400; throw e;
  }
  return rid;
}

function resolveEmployee(code) {
  const value = String(code || '').trim();
  if (!value) return null;
  const emp = db.prepare('SELECT code, name, category FROM employees WHERE code = ?').get(value);
  if (!emp) { const e = new Error('Karyawan / penerima tidak ditemukan'); e.status = 400; throw e; }
  return emp;
}

function resolveProject(code, poNumber = '') {
  const value = String(code || '').trim();
  if (!value) return null;
  const hint = String(poNumber || '').trim();
  const row = (hint && db.prepare('SELECT code, purchase_name, po_number FROM projects WHERE code = ? AND po_number = ?').get(value, hint))
    || db.prepare('SELECT code, purchase_name, po_number FROM projects WHERE code = ?').get(value);
  if (!row) { const e = new Error('Nama Proyek tidak ditemukan'); e.status = 400; throw e; }
  return row;
}

route('POST', '/api/journals', ({ user, body }) => {
  if (!canWriteJournal(user)) { const e = new Error('Anda tidak berhak menulis jurnal'); e.status = 403; throw e; }
  const date = String(body.date || '').slice(0, 10);
  if (!DATE_RE.test(date)) { const e = new Error('Tanggal tidak valid'); e.status = 400; throw e; }
  const uraian = String(body.uraian || '').trim();
  if (!uraian) { const e = new Error('Uraian jurnal wajib diisi'); e.status = 400; throw e; }
  const account = String(body.account_code || '').trim();
  if (account && !db.prepare('SELECT code FROM accounts WHERE code = ?').get(account)) {
    const e = new Error('Kode akun tidak ditemukan'); e.status = 400; throw e;
  }
  const amount = Math.abs(num(body.amount));
  if (!(amount > 0)) { const e = new Error('Jumlah harus lebih dari 0'); e.status = 400; throw e; }
  const flow = body.flow === 'debit' ? 'debit' : 'credit';
  const regionalId = resolveJournalRegion(user, body);
  const region = db.prepare('SELECT * FROM regionals WHERE id = ?').get(regionalId);
  const employee = resolveEmployee(body.employee_code);
  const penerima = employee
    ? String(body.penerima || '').trim() || employee.name
    : String(body.penerima || '');
  const project = resolveProject(body.project_code, body.po_number);
  const no = journalNo(region.code, date);
  const notaDriveUrl = cleanDriveUrl(body.nota_drive_url);
  const info = db.prepare(`
    INSERT INTO journals (regional_id, journal_no, date, account_code, uraian, keterangan, pemberi, penerima, employee_code,
      project_code, project_name, po_number, method, flow, debit, credit, nota_drive_url, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    regionalId, no, date, account || null, uraian, String(body.keterangan || ''),
    String(body.pemberi || ''), penerima, employee?.code || null,
    String(project?.code || ''), String(project?.purchase_name || ''), String(project?.po_number || ''),
    String(body.method || 'Transfer'), flow,
    flow === 'debit' ? amount : 0, flow === 'credit' ? amount : 0,
    notaDriveUrl || null, user.id, nowIso()
  );
  audit(user, 'create', 'journal', info.lastInsertRowid, `${no} ${uraian}`);
  return { id: Number(info.lastInsertRowid), journal_no: no, ok: true };
}, { menu: ['jurnal'] });

route('PUT', '/api/journals/:id', ({ user, params, body }) => {
  if (!canWriteJournal(user)) { const e = new Error('Anda tidak berhak mengubah jurnal'); e.status = 403; throw e; }
  const row = db.prepare('SELECT * FROM journals WHERE id = ?').get(Number(params.id));
  if (!row) { const e = new Error('Jurnal tidak ditemukan'); e.status = 404; throw e; }
  if (isRegional(user) && row.regional_id !== user.regional_id) {
    const e = new Error('Anda tidak memiliki akses ke jurnal regional lain'); e.status = 403; throw e;
  }
  const date = body.date ? String(body.date).slice(0, 10) : row.date;
  if (!DATE_RE.test(date)) { const e = new Error('Tanggal tidak valid'); e.status = 400; throw e; }
  const uraian = body.uraian != null ? String(body.uraian).trim() : row.uraian;
  if (!uraian) { const e = new Error('Uraian jurnal wajib diisi'); e.status = 400; throw e; }
  const account = body.account_code != null ? String(body.account_code).trim() : row.account_code;
  if (account && !db.prepare('SELECT code FROM accounts WHERE code = ?').get(account)) {
    const e = new Error('Kode akun tidak ditemukan'); e.status = 400; throw e;
  }
  const amount = body.amount != null ? Math.abs(num(body.amount)) : Math.max(row.debit, row.credit);
  if (!(amount > 0)) { const e = new Error('Jumlah harus lebih dari 0'); e.status = 400; throw e; }
  const flow = body.flow === 'debit' || body.flow === 'credit' ? body.flow : row.flow;
  const regionalId = resolveJournalRegion(user, body, row);
  let employeeCode = row.employee_code || null;
  let penerima = body.penerima != null ? String(body.penerima) : row.penerima;
  if (body.employee_code !== undefined) {
    const employee = resolveEmployee(body.employee_code);
    employeeCode = employee?.code || null;
    if (employee && body.penerima == null) penerima = employee.name;
  }
  const notaDriveUrl = body.nota_drive_url != null ? cleanDriveUrl(body.nota_drive_url) : (row.nota_drive_url || '');
  let projectCode = body.project_code != null ? String(body.project_code).trim() : (row.project_code || '');
  let projectName = body.project_code != null ? '' : (row.project_name || '');
  let poNumber = body.project_code != null ? '' : (row.po_number || '');
  if (projectCode) {
    const project = resolveProject(projectCode, body.po_number);
    projectName = project.purchase_name;
    poNumber = project.po_number;
  }
  db.prepare(`UPDATE journals SET regional_id = ?, date = ?, account_code = ?, uraian = ?, keterangan = ?,
    pemberi = ?, penerima = ?, employee_code = ?, project_code = ?, project_name = ?, po_number = ?, method = ?, flow = ?,
    debit = ?, credit = ?, nota_drive_url = ? WHERE id = ?`).run(
    regionalId, date, account || null, uraian,
    body.keterangan != null ? String(body.keterangan) : row.keterangan,
    body.pemberi != null ? String(body.pemberi) : row.pemberi,
    penerima, employeeCode,
    projectCode, projectName, poNumber,
    body.method != null ? String(body.method) : row.method,
    flow, flow === 'debit' ? amount : 0, flow === 'credit' ? amount : 0,
    notaDriveUrl || null, row.id
  );
  audit(user, 'update', 'journal', row.id, row.journal_no);
  return { ok: true };
}, { menu: ['jurnal'] });

route('DELETE', '/api/journals/:id', ({ user, params }) => {
  if (!canWriteJournal(user)) { const e = new Error('Anda tidak berhak menghapus jurnal'); e.status = 403; throw e; }
  const row = db.prepare('SELECT * FROM journals WHERE id = ?').get(Number(params.id));
  if (!row) { const e = new Error('Jurnal tidak ditemukan'); e.status = 404; throw e; }
  if (isRegional(user) && row.regional_id !== user.regional_id) {
    const e = new Error('Anda tidak memiliki akses ke jurnal regional lain'); e.status = 403; throw e;
  }
  db.prepare('DELETE FROM journals WHERE id = ?').run(row.id);
  if (row.nota_path) {
    const filePath = path.join(UPLOADS_DIR, row.nota_path);
    if (filePath.startsWith(NOTA_DIR)) {
      try { fs.unlinkSync(filePath); } catch { /* file sudah tidak ada */ }
    }
  }
  audit(user, 'delete', 'journal', row.id, row.journal_no);
  return { ok: true };
}, { menu: ['jurnal'] });

/* Nota / bukti transaksi jurnal */
route('GET', '/api/journals/:id/nota', ({ user, params, res }) => {
  const row = db.prepare('SELECT id, regional_id, journal_no, nota_path, nota_name, nota_mime FROM journals WHERE id = ?')
    .get(Number(params.id));
  if (!row) { const e = new Error('Jurnal tidak ditemukan'); e.status = 404; throw e; }
  if (isRegional(user) && row.regional_id !== user.regional_id) {
    const e = new Error('Anda tidak memiliki akses ke nota jurnal regional lain'); e.status = 403; throw e;
  }
  if (!row.nota_path) { const e = new Error('Jurnal ini belum memiliki nota'); e.status = 404; throw e; }
  const filePath = path.join(UPLOADS_DIR, row.nota_path);
  if (!filePath.startsWith(UPLOADS_DIR) || !fs.existsSync(filePath)) {
    const e = new Error('File nota tidak ditemukan di server'); e.status = 404; throw e;
  }
  const buf = fs.readFileSync(filePath);
  const fallback = String(row.nota_name || 'nota').replace(/[^\w.\- ]/g, '_');
  res.writeHead(200, {
    'Content-Type': row.nota_mime || NOTA_MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': buf.length,
    'Content-Disposition': `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(row.nota_name || 'nota')}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}, { menu: ['jurnal'] });

route('POST', '/api/journals/:id/nota', ({ user, params, body }) => {
  if (!canWriteJournal(user)) { const e = new Error('Anda tidak berhak mengubah nota jurnal'); e.status = 403; throw e; }
  const row = db.prepare('SELECT * FROM journals WHERE id = ?').get(Number(params.id));
  if (!row) { const e = new Error('Jurnal tidak ditemukan'); e.status = 404; throw e; }
  if (isRegional(user) && row.regional_id !== user.regional_id) {
    const e = new Error('Anda tidak memiliki akses ke jurnal regional lain'); e.status = 403; throw e;
  }
  const filename = String(body.filename || '').trim().slice(0, 200);
  const content = String(body.content || '');
  if (!content) { const e = new Error('File nota belum dipilih'); e.status = 400; throw e; }
  const buf = Buffer.from(content, 'base64');
  if (!buf.length) { const e = new Error('File nota kosong / tidak dapat dibaca'); e.status = 400; throw e; }
  if (buf.length > 5 * 1024 * 1024) { const e = new Error('Ukuran nota maksimal 5 MB'); e.status = 400; throw e; }
  const ext = notaExtension(filename);
  if (!ext) { const e = new Error('Format nota harus JPG, PNG, WEBP, GIF, atau PDF'); e.status = 400; throw e; }
  const stored = `${row.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  fs.writeFileSync(path.join(NOTA_DIR, stored), buf);
  if (row.nota_path) {
    try { fs.unlinkSync(path.join(UPLOADS_DIR, row.nota_path)); } catch { /* abaikan */ }
  }
  const driveUrl = body.nota_drive_url != null ? cleanDriveUrl(body.nota_drive_url) : (row.nota_drive_url || '');
  db.prepare(`UPDATE journals SET nota_path = ?, nota_name = ?, nota_mime = ?, nota_size = ?, nota_drive_url = ? WHERE id = ?`)
    .run(`nota/${stored}`, filename, NOTA_MIME[ext], buf.length, driveUrl || null, row.id);
  audit(user, 'upload', 'journal', row.id, `Nota ${filename} (${buf.length} byte)`);
  return { ok: true, nota_name: filename, nota_size: buf.length, nota_drive_url: driveUrl || null };
}, { menu: ['jurnal'] });

route('DELETE', '/api/journals/:id/nota', ({ user, params }) => {
  if (!canWriteJournal(user)) { const e = new Error('Anda tidak berhak menghapus nota jurnal'); e.status = 403; throw e; }
  const row = db.prepare('SELECT * FROM journals WHERE id = ?').get(Number(params.id));
  if (!row) { const e = new Error('Jurnal tidak ditemukan'); e.status = 404; throw e; }
  if (isRegional(user) && row.regional_id !== user.regional_id) {
    const e = new Error('Anda tidak memiliki akses ke jurnal regional lain'); e.status = 403; throw e;
  }
  if (row.nota_path) {
    try { fs.unlinkSync(path.join(UPLOADS_DIR, row.nota_path)); } catch { /* abaikan */ }
  }
  db.prepare('UPDATE journals SET nota_path = NULL, nota_name = NULL, nota_mime = NULL, nota_size = NULL WHERE id = ?').run(row.id);
  audit(user, 'delete', 'journal-nota', row.id, row.nota_name || '');
  return { ok: true };
}, { menu: ['jurnal'] });

/* ------------------------------------------------------------------ */
/* Import jurnal Excel (Administrator)                                */
/* ------------------------------------------------------------------ */

const IMPORT_ALIASES = {
  tanggal: ['tanggal', 'date', 'tgl', 'tanggaljurnal', 'tanggaltransaksi'],
  journal_no: ['nojurnal', 'nomorjurnal', 'journalno', 'nojurnalmanual'],
  regional: ['regional', 'wilayah', 'cabang', 'region', 'unit'],
  account: ['akun', 'kodeakun', 'noakun', 'nomorakun', 'coa', 'kodecoa', 'account', 'accountcode', 'perkiraan'],
  uraian: ['uraian', 'deskripsi', 'description', 'keteranganuraian', 'rincian', 'namatransaksi'],
  keterangan: ['keterangan', 'catatan', 'note', 'notes', 'memo'],
  penerima: ['penerima', 'namapenerima', 'payee', 'recipient', 'penerimadana'],
  employee: ['kodekaryawan', 'kodepenerima', 'nip', 'nik', 'employeecode', 'kodeemployee', 'idkaryawan'],
  method: ['metode', 'method', 'carabayar', 'metodepembayaran', 'jenispembayaran'],
  flow: ['jenis', 'flow', 'tipe', 'jenisjurnal', 'tipetransaksi', 'debitkredit'],
  tanda: ['tanda', 'tandadk', 'tandadebitkredit'],
  debit: ['debit', 'penerimaan', 'danamasuk', 'masuk', 'in', 'cashin'],
  credit: ['kredit', 'credit', 'pemakaian', 'pengeluaran', 'keluar', 'out', 'cashout', 'biaya'],
  amount: ['jumlah', 'nominal', 'amount', 'nilai', 'total', 'jumlahrp', 'jumlahrupiah'],
};

const MONTH_NAMES = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2, pebruari: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, agt: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, november: 11, nop: 11, nopember: 11,
  des: 12, desember: 12, dec: 12, december: 12,
};

function normalizeHeader(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function canonicalHeader(value) {
  const key = normalizeHeader(value);
  if (!key) return null;
  for (const [canon, list] of Object.entries(IMPORT_ALIASES)) {
    if (list.includes(key)) return canon;
  }
  return null;
}

function pad2(n) { return String(n).padStart(2, '0'); }

function validYmd(y, m, d) {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseImportDate(value) {
  if (value == null || value === '') return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
  }
  if (typeof value === 'number' || (typeof value === 'string' && /^\d{5}(\.\d+)?$/.test(value.trim()))) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 20000 && n < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
      return d.toISOString().slice(0, 10);
    }
  }
  const s = String(value).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m && validYmd(Number(m[1]), Number(m[2]), Number(m[3]))) {
    return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m && validYmd(Number(m[3]), Number(m[2]), Number(m[1]))) {
    return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
  }
  m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-](\d{4})$/.exec(s);
  if (m) {
    const mon = MONTH_NAMES[m[2].toLowerCase()];
    if (mon && validYmd(Number(m[3]), mon, Number(m[1]))) {
      return `${m[3]}-${pad2(mon)}-${pad2(m[1])}`;
    }
  }
  m = /^([A-Za-z]{3,9})[\s-](\d{1,2})[,\s-]+(\d{4})$/.exec(s);
  if (m) {
    const mon = MONTH_NAMES[m[1].toLowerCase()];
    if (mon && validYmd(Number(m[3]), mon, Number(m[2]))) {
      return `${m[3]}-${pad2(mon)}-${pad2(m[2])}`;
    }
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10);
  return '';
}

function parseImportNumber(value) {
  if (value == null || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  let s = String(value).trim().replace(/rp/gi, '').replace(/\s/g, '');
  const negative = /^\(.*\)$/.test(s) || s.startsWith('-');
  s = s.replace(/[^\d.,]/g, '');
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (s.includes(',')) {
    const parts = s.split(',');
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) s = parts.join('');
    else s = `${parts[0]}.${parts[1]}`;
  } else if (s.includes('.')) {
    const parts = s.split('.');
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) s = parts.join('');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return 0;
  return negative ? -n : n;
}

function detectHeaderRow(rows) {
  let best = null;
  for (let i = 0; i < Math.min(rows.length, 15); i += 1) {
    const map = {};
    let score = 0;
    (rows[i] || []).forEach((cell, idx) => {
      const canon = canonicalHeader(cell);
      if (canon && map[canon] === undefined) { map[canon] = idx; score += 1; }
    });
    if (map.uraian !== undefined && map.tanggal !== undefined && (!best || score > best.score)) {
      best = { index: i, rowNumber: rows[i]?.__row || i + 1, map, score };
    }
  }
  return best;
}

function parseJournalImport(rows, defaultRegionalId, options = {}) {
  const header = detectHeaderRow(rows);
  if (!header) {
    throw new Error('Header tidak dikenali. File harus memiliki kolom Tanggal dan Uraian (gunakan template import).');
  }
  const regionals = db.prepare('SELECT id, code, name FROM regionals').all();
  const byRegionId = new Map(regionals.map((r) => [r.id, r]));
  const byRegionCode = new Map(regionals.map((r) => [String(r.code).toLowerCase(), r]));
  const byRegionName = new Map(regionals.map((r) => [String(r.name).toLowerCase(), r]));
  const accounts = db.prepare('SELECT code, name FROM accounts').all();
  const accountByCode = new Map(accounts.map((a) => [String(a.code), a]));
  const accountByName = new Map(accounts.map((a) => [String(a.name).toLowerCase(), a]));
  const employees = db.prepare("SELECT code, name FROM employees WHERE code LIKE '01.%'").all();
  const employeeByCode = new Map(employees.map((e) => [String(e.code), e]));
  const employeeByName = new Map();
  for (const e of employees) {
    const key = String(e.name).toLowerCase();
    if (!employeeByName.has(key) || String(e.code) < String(employeeByName.get(key).code)) employeeByName.set(key, e);
  }

  const pick = (row, key) => (header.map[key] === undefined ? '' : row[header.map[key]]);
  const out = [];
  for (let i = header.index + 1; i < rows.length; i += 1) {
    const row = rows[i] || [];
    if (!row.some((v) => String(v ?? '').trim() !== '')) continue;
    const errors = [];
    const warnings = [];
    const date = parseImportDate(pick(row, 'tanggal'));
    if (!date) errors.push('Tanggal tidak valid / kosong');
    const uraian = String(pick(row, 'uraian') ?? '').trim();
    if (!uraian) errors.push('Uraian wajib diisi');

    let regional = null;
    const regionRaw = String(pick(row, 'regional') ?? '').trim();
    if (regionRaw) {
      regional = byRegionCode.get(regionRaw.toLowerCase())
        || byRegionName.get(regionRaw.toLowerCase())
        || (/^\d+$/.test(regionRaw) ? byRegionId.get(Number(regionRaw)) : null);
      if (!regional) errors.push(`Regional "${regionRaw}" tidak ditemukan`);
    } else if (defaultRegionalId) {
      regional = byRegionId.get(Number(defaultRegionalId)) || null;
    }
    if (!regional) errors.push('Regional wajib diisi (kolom Regional atau pilihan default)');

    let account = null;
    const accountRaw = String(pick(row, 'account') ?? '').trim();
    if (accountRaw) {
      account = accountByCode.get(accountRaw) || accountByName.get(accountRaw.toLowerCase()) || null;
      if (!account) errors.push(`Akun "${accountRaw}" tidak ditemukan`);
    } else if (options.requireAccount) {
      errors.push('Kode akun wajib diisi');
    }

    let employee = null;
    const employeeRaw = String(pick(row, 'employee') ?? '').trim();
    let penerima = String(pick(row, 'penerima') ?? '').trim();
    if (employeeRaw) {
      employee = employeeByCode.get(employeeRaw) || null;
      if (!employee) errors.push(`Kode karyawan "${employeeRaw}" tidak ditemukan`);
    } else if (penerima) {
      const found = employeeByName.get(penerima.toLowerCase());
      if (found) employee = found;
    }
    if (employee && !penerima) penerima = employee.name;

    let debit = Math.abs(parseImportNumber(pick(row, 'debit')));
    let credit = Math.abs(parseImportNumber(pick(row, 'credit')));
    let amount = Math.abs(parseImportNumber(pick(row, 'amount')));
    if (debit > 0 && credit > 0) errors.push('Isi salah satu: Debit atau Kredit (bukan keduanya)');
    const tanda = normalizeHeader(pick(row, 'tanda'));
    if (debit > 0 && !(credit > 0) && tanda === 'kredit') { credit = debit; debit = 0; }
    else if (credit > 0 && !(debit > 0) && tanda === 'debit') { debit = credit; credit = 0; }
    let flow = '';
    if (debit > 0) { flow = 'debit'; amount = debit; } else if (credit > 0) { flow = 'credit'; amount = credit; }
    else {
      const flowRaw = normalizeHeader(pick(row, 'flow'));
      if (['debit', 'd', 'masuk', 'penerimaan', 'in', 'cashin', 'danamasuk'].includes(flowRaw)) flow = 'debit';
      else if (['kredit', 'credit', 'k', 'keluar', 'pemakaian', 'pengeluaran', 'out', 'cashout', 'biaya'].includes(flowRaw)) flow = 'credit';
      else flow = 'credit';
      if (!(amount > 0)) errors.push('Jumlah / Debit / Kredit wajib diisi');
    }
    if (!(amount > 0) && !errors.some((e) => e.startsWith('Jumlah'))) errors.push('Jumlah harus lebih dari 0');
    if (flow !== 'debit') flow = 'credit';

    out.push({
      row: row.__row || i + 1,
      date,
      journal_no: String(pick(row, 'journal_no') ?? '').trim(),
      regional_id: regional?.id || null,
      regional_code: regional?.code || '',
      regional_name: regional?.name || regionRaw || '',
      account_code: account?.code || '',
      account_name: account?.name || accountRaw || '',
      uraian,
      keterangan: String(pick(row, 'keterangan') ?? '').trim(),
      penerima,
      employee_code: employee?.code || '',
      method: String(pick(row, 'method') ?? '').trim() || 'Transfer',
      flow,
      amount,
      debit: flow === 'debit' ? amount : 0,
      credit: flow === 'credit' ? amount : 0,
      errors,
      warnings,
    });
  }
  return { header: Object.keys(header.map), rows: out, header_row: header.rowNumber || header.index + 1 };
}

function journalClearWhere(query, prefix = '') {
  const where = ['1=1'];
  const params = [];
  if (query.regional_id) { where.push(`${prefix}regional_id = ?`); params.push(Number(query.regional_id)); }
  if (query.from && DATE_RE.test(query.from)) { where.push(`${prefix}date >= ?`); params.push(query.from); }
  if (query.to && DATE_RE.test(query.to)) { where.push(`${prefix}date <= ?`); params.push(query.to); }
  return { where, params };
}

function clearPreview(query) {
  const { where, params } = journalClearWhere(query);
  const stats = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit,
           MIN(date) AS first_date, MAX(date) AS last_date
    FROM journals WHERE ${where.join(' AND ')}
  `).get(...params);
  const scoped = journalClearWhere(query, 'j.');
  const byRegional = db.prepare(`
    SELECT j.regional_id, r.name AS regional_name, r.code AS regional_code,
           COUNT(*) AS count, COALESCE(SUM(j.debit), 0) AS debit, COALESCE(SUM(j.credit), 0) AS credit
    FROM journals j LEFT JOIN regionals r ON r.id = j.regional_id
    WHERE ${scoped.where.join(' AND ')}
    GROUP BY j.regional_id ORDER BY count DESC
  `).all(...scoped.params);
  return {
    filters: { regional_id: query.regional_id || null, from: query.from || null, to: query.to || null },
    stats,
    by_regional: byRegional,
  };
}

const SUBMISSION_STATUSES = ['draft', 'submitted', 'approved', 'rejected'];

function submissionClearWhere(query, prefix = '') {
  const where = ['1=1'];
  const params = [];
  if (query.regional_id) { where.push(`${prefix}regional_id = ?`); params.push(Number(query.regional_id)); }
  if (query.period && PERIOD_RE.test(String(query.period))) { where.push(`${prefix}period = ?`); params.push(String(query.period)); }
  if (query.status && SUBMISSION_STATUSES.includes(String(query.status))) { where.push(`${prefix}status = ?`); params.push(String(query.status)); }
  return { where, params };
}

function submissionClearPreview(query) {
  const { where, params } = submissionClearWhere(query);
  const stats = db.prepare(`
    SELECT COUNT(*) AS count,
           COALESCE(SUM(total_amount), 0) AS total_amount,
           COALESCE(SUM(requested_amount), 0) AS requested_amount,
           COALESCE(SUM(approved_amount), 0) AS approved_amount,
           MIN(period) AS first_period, MAX(period) AS last_period
    FROM submissions WHERE ${where.join(' AND ')}
  `).get(...params);
  const scoped = submissionClearWhere(query, 's.');
  const byRegional = db.prepare(`
    SELECT s.regional_id, r.name AS regional_name, r.code AS regional_code,
           COUNT(*) AS count,
           SUM(CASE WHEN s.status = 'draft' THEN 1 ELSE 0 END) AS draft_count,
           SUM(CASE WHEN s.status = 'submitted' THEN 1 ELSE 0 END) AS submitted_count,
           SUM(CASE WHEN s.status = 'approved' THEN 1 ELSE 0 END) AS approved_count,
           SUM(CASE WHEN s.status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count,
           COALESCE(SUM(s.total_amount), 0) AS total_amount,
           COALESCE(SUM(s.approved_amount), 0) AS approved_amount
    FROM submissions s LEFT JOIN regionals r ON r.id = s.regional_id
    WHERE ${scoped.where.join(' AND ')}
    GROUP BY s.regional_id ORDER BY count DESC
  `).all(...scoped.params);
  const byPeriod = db.prepare(`
    SELECT period, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS total_amount
    FROM submissions WHERE ${where.join(' AND ')}
    GROUP BY period ORDER BY period DESC
  `).all(...params);
  return {
    filters: {
      regional_id: query.regional_id || null,
      period: query.period || null,
      status: query.status || null,
    },
    stats,
    by_regional: byRegional,
    by_period: byPeriod,
  };
}

function importHistoryRow(id) {
  return db.prepare('SELECT * FROM journal_imports WHERE id = ?').get(Number(id));
}

/* Cakupan data jurnal yang tercakup oleh baris file (per regional, rentang tanggal). */
function journalScopeFromRows(rows) {
  const map = new Map();
  for (const r of rows) {
    const regionalId = Number(r.regional_id);
    const date = String(r.date || '').slice(0, 10);
    if (!regionalId || !DATE_RE.test(date)) continue;
    const cur = map.get(regionalId);
    if (!cur) map.set(regionalId, { regional_id: regionalId, from: date, to: date });
    else {
      if (date < cur.from) cur.from = date;
      if (date > cur.to) cur.to = date;
    }
  }
  return [...map.values()];
}

function journalScopeWhere(scope, prefix = '') {
  if (!scope.length) return { where: ['0 = 1'], params: [] };
  const clauses = scope.map(() => `(${prefix}regional_id = ? AND ${prefix}date BETWEEN ? AND ?)`);
  const params = [];
  for (const s of scope) params.push(s.regional_id, s.from, s.to);
  return { where: [clauses.join(' OR ')], params };
}

function journalReplacePreview(scope) {
  const { where, params } = journalScopeWhere(scope);
  const total = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit FROM journals WHERE ${where.join(' AND ')}`).get(...params);
  const byRegional = scope.map((s) => {
    const stats = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit
      FROM journals WHERE regional_id = ? AND date BETWEEN ? AND ?`).get(s.regional_id, s.from, s.to);
    const region = db.prepare('SELECT name, code FROM regionals WHERE id = ?').get(s.regional_id);
    return {
      ...s,
      regional_name: region?.name || '',
      regional_code: region?.code || '',
      count: stats.count, debit: stats.debit, credit: stats.credit,
    };
  });
  return { total_count: total.count, debit: total.debit, credit: total.credit, by_regional: byRegional };
}

function readImportFile(history) {
  const filePath = path.join(IMPORT_DIR, history.stored_name);
  if (!fs.existsSync(filePath)) {
    const e = new Error('File Excel pada riwayat tidak ditemukan di server');
    e.status = 404;
    throw e;
  }
  return fs.readFileSync(filePath);
}

function saveImportHistory(buf, filename, regionalId, userId, totalRows, importedRows, sheetName = null) {
  const rawExt = path.extname(String(filename || '')).toLowerCase();
  const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '.dat';
  const stored = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  fs.writeFileSync(path.join(IMPORT_DIR, stored), buf);
  const info = db.prepare(`
    INSERT INTO journal_imports (filename, stored_name, size, total_rows, imported_rows, regional_id, created_by, created_at, last_imported_at, sheet_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(filename || 'import.xlsx').slice(0, 200), stored, buf.length, Number(totalRows) || 0,
    Number(importedRows) || 0, regionalId ? Number(regionalId) : null, userId ?? null, nowIso(), nowIso(),
    sheetName ? String(sheetName).slice(0, 80) : null
  );
  return Number(info.lastInsertRowid);
}

/* Daftarkan file Excel sumber (data awal) agar bisa dimuat ulang dari halaman import */
const SOURCE_WORKBOOK = process.env.RB_SOURCE_WORKBOOK
  ? path.resolve(process.env.RB_SOURCE_WORKBOOK)
  : (DATA_DIR !== BUNDLED_DATA_DIR
      ? path.join(DATA_DIR, 'JURNAL LAPORAN KEUANGAN PT. RAIH BINTANG.xlsx')
      : path.join(APP_DIR, '..', 'JURNAL LAPORAN KEUANGAN PT. RAIH BINTANG.xlsx'));

/* Daftar Nama Proyek pada jurnal mengikuti sheet "daftar proyek" file Excel sumber */
let projectSyncInfo = null;
function syncProjectList() {
  try {
    projectSyncInfo = syncProjects(db, SOURCE_WORKBOOK);
    if (projectSyncInfo) {
      console.log(`  Daftar project dimuat dari sheet "${PROJECT_SHEET}": ${projectSyncInfo.total} project.`);
    }
  } catch (err) {
    console.warn(`  Daftar project dari Excel tidak dimuat: ${err.message}`);
  }
  return projectSyncInfo;
}

function registerSourceWorkbook() {
  if (!fs.existsSync(SOURCE_WORKBOOK)) return;
  const name = path.basename(SOURCE_WORKBOOK);
  if (db.prepare('SELECT id FROM journal_imports WHERE filename = ?').get(name)) return;
  try {
    const buf = fs.readFileSync(SOURCE_WORKBOOK);
    let totalRows = 0;
    try {
      const rows = parseSpreadsheet(buf, name, { sheetName: 'jurnal' });
      totalRows = parseJournalImport(rows, 1).rows.length;
    } catch { /* file sumber tetap didaftarkan walau sheet jurnal tidak terbaca */ }
    saveImportHistory(buf, name, 1, 1, totalRows, 0, 'jurnal');
  } catch { /* abaikan bila file sumber tidak dapat dibaca */ }
}
registerSourceWorkbook();
syncProjectList();

route('POST', '/api/admin/journals/import/preview', ({ user, body }) => {
  requireMenu(user, 'import-jurnal');
  let filename = String(body.filename || '');
  let sheetName = String(body.sheet_name || '').trim();
  let defaultRegionalId = body.regional_id ? Number(body.regional_id) : null;
  let buf = null;
  let fromHistory = null;
  if (body.history_id) {
    const hist = importHistoryRow(body.history_id);
    if (!hist) { const e = new Error('Riwayat file Excel tidak ditemukan'); e.status = 404; throw e; }
    filename = hist.filename;
    sheetName = hist.sheet_name || '';
    if (!defaultRegionalId && hist.regional_id) defaultRegionalId = Number(hist.regional_id);
    buf = readImportFile(hist);
    fromHistory = hist.id;
  } else {
    const content = String(body.content || '');
    if (!content) { const e = new Error('File belum dipilih'); e.status = 400; throw e; }
    buf = Buffer.from(content, 'base64');
  }
  if (!buf.length) { const e = new Error('File kosong / tidak dapat dibaca'); e.status = 400; throw e; }
  if (buf.length > 10 * 1024 * 1024) { const e = new Error('Ukuran file maksimal 10 MB'); e.status = 400; throw e; }
  let rows;
  try { rows = parseSpreadsheet(buf, filename, { sheetName }); } catch (err) {
    const e = new Error(`Gagal membaca file: ${err.message}`); e.status = 400; throw e;
  }
  if (!rows.length) { const e = new Error('File tidak berisi data'); e.status = 400; throw e; }
  const parsed = parseJournalImport(rows, defaultRegionalId, {
    requireAccount: /^jurnal$/i.test(sheetName),
  });
  const valid = parsed.rows.filter((r) => !r.errors.length);
  const replace = body.replace
    ? journalReplacePreview(journalScopeFromRows(valid))
    : null;
  return {
    filename,
    header_row: parsed.header_row,
    columns: parsed.header,
    rows: parsed.rows.slice(0, 500),
    total: parsed.rows.length,
    valid: valid.length,
    invalid: parsed.rows.length - valid.length,
    truncated: parsed.rows.length > 500,
    history_id: fromHistory,
    sheet_name: sheetName || null,
    replace,
  };
}, { roles: ['admin'] });

route('POST', '/api/admin/journals/import', ({ user, body }) => {
  requireMenu(user, 'import-jurnal');
  const replaceMode = Boolean(body.replace);
  let rows = Array.isArray(body.rows) ? body.rows : [];
  let skippedInvalid = 0;
  let importBuf = null;
  let importName = '';
  let importHistory = null;
  let importSheet = String(body.sheet_name || '').trim();
  let parsedTotal = 0;
  if (body.history_id) {
    const hist = importHistoryRow(body.history_id);
    if (!hist) { const e = new Error('Riwayat file Excel tidak ditemukan'); e.status = 404; throw e; }
    importBuf = readImportFile(hist);
    importName = hist.filename;
    importSheet = hist.sheet_name || '';
    importHistory = hist;
    let parsedRows;
    try { parsedRows = parseSpreadsheet(importBuf, importName, { sheetName: importSheet }); } catch (err) {
      const e = new Error(`Gagal membaca file: ${err.message}`); e.status = 400; throw e;
    }
    const parsed = parseJournalImport(parsedRows, body.regional_id ? Number(body.regional_id) : (hist.regional_id || null), {
      requireAccount: /^jurnal$/i.test(importSheet),
    });
    rows = parsed.rows.filter((r) => !r.errors.length);
    skippedInvalid = parsed.rows.length - rows.length;
    parsedTotal = parsed.rows.length;
  } else if (body.content) {
    importBuf = Buffer.from(String(body.content), 'base64');
    importName = String(body.filename || '');
    if (!importBuf.length) { const e = new Error('File kosong / tidak dapat dibaca'); e.status = 400; throw e; }
    if (importBuf.length > 10 * 1024 * 1024) { const e = new Error('Ukuran file maksimal 10 MB'); e.status = 400; throw e; }
    let parsedRows;
    try { parsedRows = parseSpreadsheet(importBuf, importName, { sheetName: importSheet }); } catch (err) {
      const e = new Error(`Gagal membaca file: ${err.message}`); e.status = 400; throw e;
    }
    const parsed = parseJournalImport(parsedRows, body.regional_id ? Number(body.regional_id) : null, {
      requireAccount: /^jurnal$/i.test(importSheet),
    });
    rows = parsed.rows.filter((r) => !r.errors.length);
    skippedInvalid = parsed.rows.length - rows.length;
    parsedTotal = parsed.rows.length;
  }
  if (!rows.length) { const e = new Error('Tidak ada baris valid untuk diimpor'); e.status = 400; throw e; }
  if (rows.length > 5000) { const e = new Error('Maksimal 5.000 baris valid per import'); e.status = 400; throw e; }
  let replaceScope = null;
  let replaceDeleted = 0;
  let replaceNotaFiles = [];
  if (replaceMode) {
    if (String(body.confirm || '').trim().toUpperCase() !== 'GANTI') {
      const e = new Error('Ketik GANTI untuk mengonfirmasi penggantian data'); e.status = 400; throw e;
    }
    replaceScope = journalScopeFromRows(rows);
    if (!replaceScope.length) { const e = new Error('Tidak dapat menentukan cakupan data pada file'); e.status = 400; throw e; }
    const inScope = (regionalId, date) => replaceScope.some((s) => s.regional_id === regionalId && date >= s.from && date <= s.to);
    const seenNos = new Set();
    for (const r of rows) {
      const no = String(r.journal_no || '').trim();
      if (!no) continue;
      if (seenNos.has(no)) { const e = new Error(`No. jurnal ${no} muncul lebih dari sekali di file`); e.status = 400; throw e; }
      seenNos.add(no);
      const existing = db.prepare('SELECT regional_id, date FROM journals WHERE journal_no = ?').get(no);
      if (existing && !inScope(Number(existing.regional_id), String(existing.date || '').slice(0, 10))) {
        const e = new Error(`No. jurnal ${no} sudah dipakai data di luar cakupan file`); e.status = 400; throw e;
      }
    }
  }
  let imported = 0;
  let skippedDuplicate = 0;
  const errors = [];
  tx(() => {
    if (replaceMode) {
      const { where, params } = journalScopeWhere(replaceScope);
      replaceNotaFiles = db.prepare(`SELECT nota_path FROM journals WHERE ${where.join(' AND ')} AND nota_path IS NOT NULL AND nota_path <> ''`)
        .all(...params).map((row) => row.nota_path);
      replaceDeleted = db.prepare(`DELETE FROM journals WHERE ${where.join(' AND ')}`).run(...params).changes;
    }
    const ins = db.prepare(`
      INSERT INTO journals (regional_id, journal_no, date, account_code, uraian, keterangan, pemberi, penerima, employee_code,
        project_code, project_name, po_number, method, flow, debit, credit, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    rows.forEach((r, i) => {
      const date = String(r.date || '').slice(0, 10);
      const regionalId = Number(r.regional_id);
      const region = db.prepare('SELECT id, code FROM regionals WHERE id = ?').get(regionalId);
      const uraian = String(r.uraian || '').trim();
      const amount = Math.abs(num(r.amount));
      const flow = r.flow === 'debit' ? 'debit' : 'credit';
      if (!region || !DATE_RE.test(date) || !uraian || !(amount > 0)) {
        if (replaceMode) { const e = new Error(`Baris ${r.row || i + 1}: data tidak lengkap / tidak valid`); e.status = 400; throw e; }
        errors.push(`Baris ${r.row || i + 1}: data tidak lengkap / tidak valid`);
        return;
      }
      const account = String(r.account_code || '').trim();
      if (account && !db.prepare('SELECT code FROM accounts WHERE code = ?').get(account)) {
        if (replaceMode) { const e = new Error(`Baris ${r.row || i + 1}: akun ${account} tidak ditemukan`); e.status = 400; throw e; }
        errors.push(`Baris ${r.row || i + 1}: akun ${account} tidak ditemukan`);
        return;
      }
      const employeeCode = String(r.employee_code || '').trim();
      if (employeeCode && !db.prepare('SELECT code FROM employees WHERE code = ?').get(employeeCode)) {
        if (replaceMode) { const e = new Error(`Baris ${r.row || i + 1}: karyawan ${employeeCode} tidak ditemukan`); e.status = 400; throw e; }
        errors.push(`Baris ${r.row || i + 1}: karyawan ${employeeCode} tidak ditemukan`);
        return;
      }
      let no = String(r.journal_no || '').trim();
      if (!no) {
        const candidates = db.prepare(`
          SELECT id, uraian FROM journals
          WHERE regional_id = ? AND date = ? AND flow = ?
            AND COALESCE(debit, 0) = ? AND COALESCE(credit, 0) = ? AND COALESCE(account_code, '') = ?
        `).all(regionalId, date, flow, flow === 'debit' ? amount : 0, flow === 'credit' ? amount : 0, account);
        const normText = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (candidates.some((c) => normText(c.uraian) === normText(uraian))) {
          skippedDuplicate += 1;
          return;
        }
        no = journalNo(region.code, date);
      }
      const dup = db.prepare('SELECT id FROM journals WHERE journal_no = ?').get(no);
      if (dup) {
        if (replaceMode) { const e = new Error(`Baris ${r.row || i + 1}: No. jurnal ${no} sudah ada`); e.status = 400; throw e; }
        errors.push(`Baris ${r.row || i + 1}: No. jurnal ${no} sudah ada`);
        return;
      }
      ins.run(
        regionalId, no, date, account || null, uraian, String(r.keterangan || ''), String(r.pemberi || ''),
        String(r.penerima || ''), employeeCode || null, String(r.project_code || ''), String(r.project_name || ''),
        String(r.po_number || ''), String(r.method || 'Transfer'), flow,
        flow === 'debit' ? amount : 0, flow === 'credit' ? amount : 0, user.id, nowIso()
      );
      imported += 1;
    });
    if (replaceMode && imported !== rows.length) {
      const e = new Error('Penggantian dibatalkan karena ada baris yang gagal disimpan'); e.status = 400; throw e;
    }
  });
  if (replaceMode) {
    for (const rel of replaceNotaFiles) {
      const filePath = path.join(UPLOADS_DIR, rel);
      if (filePath.startsWith(NOTA_DIR)) {
        try { fs.unlinkSync(filePath); } catch { /* abaikan */ }
      }
    }
  }
  if (imported) {
    audit(user, replaceMode ? 'replace' : 'import', 'journal', '', replaceMode
      ? `${imported} baris jurnal menggantikan ${replaceDeleted} baris lama`
      : `${imported} baris jurnal diimpor`);
  }
  if (!imported && !skippedDuplicate) {
    const e = new Error(errors[0] || 'Tidak ada baris yang berhasil diimpor'); e.status = 400; throw e;
  }
  if (importBuf) {
    if (importHistory) {
      if (imported) {
        db.prepare('UPDATE journal_imports SET imported_rows = ?, last_imported_at = ? WHERE id = ?')
          .run(imported, nowIso(), importHistory.id);
      }
    } else {
      saveImportHistory(importBuf, importName || 'import.xlsx', body.regional_id || null, user.id, parsedTotal, imported, importSheet || null);
    }
  }
  return {
    ok: true, imported, failed: errors.length, skipped_invalid: skippedInvalid,
    skipped_duplicate: skippedDuplicate, replaced: replaceMode ? replaceDeleted : 0,
    errors: errors.slice(0, 20),
    message: imported ? '' : 'Semua baris sudah ada di jurnal (tidak ada duplikat yang disimpan).',
  };
}, { roles: ['admin'] });

route('GET', '/api/admin/journals/import-history', ({ user }) => {
  requireMenu(user, 'import-jurnal');
  const files = db.prepare(`
    SELECT i.*, r.name AS regional_name, u.name AS user_name
    FROM journal_imports i
    LEFT JOIN regionals r ON r.id = i.regional_id
    LEFT JOIN users u ON u.id = i.created_by
    ORDER BY i.id DESC LIMIT 25
  `).all();
  return { files };
}, { roles: ['admin'] });

route('GET', '/api/admin/journals/import-history/:id/file', ({ user, params, res }) => {
  requireMenu(user, 'import-jurnal');
  const hist = importHistoryRow(params.id);
  if (!hist) { const e = new Error('Riwayat file Excel tidak ditemukan'); e.status = 404; throw e; }
  const buf = readImportFile(hist);
  const ext = path.extname(hist.stored_name).toLowerCase();
  const type = ext === '.csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename="${String(hist.filename).replace(/[^\w.\- ]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(hist.filename)}`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}, { roles: ['admin'] });

route('POST', '/api/admin/journals/import-history/:id/replace-file', ({ user, params, body }) => {
  requireMenu(user, 'import-jurnal');
  const hist = importHistoryRow(params.id);
  if (!hist) { const e = new Error('Riwayat file Excel tidak ditemukan'); e.status = 404; throw e; }
  const uploadName = String(body.filename || '').trim();
  if (!uploadName) { const e = new Error('Nama file tidak terbaca'); e.status = 400; throw e; }
  const histExt = path.extname(hist.filename || '').toLowerCase() || '.xlsx';
  const uploadExt = path.extname(uploadName).toLowerCase();
  if (!['.xlsx', '.xlsm', '.csv'].includes(uploadExt)) {
    const e = new Error('File harus berformat .xlsx atau .csv'); e.status = 400; throw e;
  }
  if (uploadExt !== histExt) {
    const e = new Error(`File pengganti harus bertipe ${histExt}`); e.status = 400; throw e;
  }
  const content = String(body.content || '');
  if (!content) { const e = new Error('File belum dipilih'); e.status = 400; throw e; }
  const buf = Buffer.from(content, 'base64');
  if (!buf.length) { const e = new Error('File kosong / tidak dapat dibaca'); e.status = 400; throw e; }
  if (buf.length > 10 * 1024 * 1024) { const e = new Error('Ukuran file maksimal 10 MB'); e.status = 400; throw e; }
  const sheetName = hist.sheet_name || (uploadExt === '.csv' ? '' : 'jurnal');
  let rows;
  try {
    rows = parseSpreadsheet(buf, uploadName, { sheetName });
  } catch (err) {
    const e = new Error(`Gagal membaca file pengganti: ${err.message}`); e.status = 400; throw e;
  }
  if (!rows.length) { const e = new Error('File pengganti tidak berisi data'); e.status = 400; throw e; }
  let totalRows = rows.length;
  try {
    totalRows = parseJournalImport(rows, hist.regional_id || 1).rows.length;
  } catch { /* gunakan jumlah baris mentah */ }

  const stored = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${uploadExt}`;
  fs.writeFileSync(path.join(IMPORT_DIR, stored), buf);
  const oldStored = hist.stored_name;
  db.prepare(`
    UPDATE journal_imports
    SET stored_name = ?, size = ?, total_rows = ?, imported_rows = 0, created_by = ?, created_at = ?, last_imported_at = NULL
    WHERE id = ?
  `).run(stored, buf.length, totalRows, user.id, nowIso(), hist.id);
  if (oldStored && oldStored !== stored) {
    try { fs.unlinkSync(path.join(IMPORT_DIR, oldStored)); } catch { /* abaikan */ }
  }

  let sourceUpdated = false;
  let sourceWarning = null;
  let projectSync = null;
  if (uploadExt === '.xlsx' && path.basename(hist.filename) === path.basename(SOURCE_WORKBOOK)) {
    try {
      fs.writeFileSync(SOURCE_WORKBOOK, buf);
      sourceUpdated = true;
    } catch (err) {
      sourceWarning = `Salinan file sumber di folder aplikasi gagal ditimpa: ${err.message}`;
    }
  }
  if (sourceUpdated) {
    try {
      projectSync = syncProjects(db, SOURCE_WORKBOOK);
    } catch (err) {
      sourceWarning = [sourceWarning, `Daftar project belum diperbarui: ${err.message}`].filter(Boolean).join(' · ');
    }
  }
  audit(user, 'replace_file', 'journal_import', hist.id, `${hist.filename} diganti dengan ${uploadName} (${totalRows} baris)`);
  return {
    ok: true, total_rows: totalRows, size: buf.length, source_updated: sourceUpdated, warning: sourceWarning,
    projects_synced: projectSync ? projectSync.total : null,
  };
}, { roles: ['admin'] });

route('GET', '/api/admin/journals/import-template.csv', ({ user, res }) => {
  requireMenu(user, 'import-jurnal');
  const period = currentPeriod();
  const sampleDate = `${period}-01`;
  const acc = db.prepare("SELECT code, name FROM accounts WHERE header IS NOT NULL AND header <> '' ORDER BY code LIMIT 1").get();
  const region = db.prepare("SELECT id, code, name FROM regionals WHERE type <> 'head_office' ORDER BY name LIMIT 1").get();
  const employee = db.prepare("SELECT code, name FROM employees WHERE code LIKE '01.%' ORDER BY code LIMIT 1").get();
  const lines = [
    'Tanggal;No Jurnal (opsional);Regional;Kode Akun;Uraian;Keterangan;Kode Karyawan (opsional);Penerima;Metode;Jenis (debit/kredit);Debit;Kredit',
    `${sampleDate};;${region?.code || ''};${acc?.code || ''};Contoh pemakaian operasional;Biaya operasional bulanan;${employee?.code || ''};${employee?.name || ''};Transfer;kredit;;500000`,
    `${sampleDate};;${region?.code || ''};${acc?.code || ''};Penerimaan dana regional;Transfer dari HO;${employee?.code || ''};${employee?.name || ''};Transfer;debit;2500000;`,
  ];
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="template-import-jurnal.csv"',
    'Cache-Control': 'no-store',
  });
  res.end(`\uFEFF${lines.join('\r\n')}`);
}, { roles: ['admin'] });

route('GET', '/api/admin/journals/clear-preview', ({ user, query }) => {
  requireMenu(user, 'kosongkan-jurnal');
  return clearPreview(query);
}, { roles: ['admin'] });

route('POST', '/api/admin/journals/clear', ({ user, body }) => {
  requireMenu(user, 'kosongkan-jurnal');
  if (String(body.confirm || '').trim().toUpperCase() !== 'KOSONGKAN') {
    const e = new Error('Ketik KOSONGKAN untuk mengonfirmasi'); e.status = 400; throw e;
  }
  const preview = clearPreview(body);
  if (!preview.stats.count) {
    const e = new Error('Tidak ada jurnal pada filter yang dipilih'); e.status = 400; throw e;
  }
  const { where, params } = journalClearWhere(body);
  db.prepare(`DELETE FROM journals WHERE ${where.join(' AND ')}`).run(...params);
  audit(user, 'clear', 'journal', '', `${preview.stats.count} baris dihapus (${body.regional_id ? `regional ${body.regional_id}` : 'semua regional'}${body.from ? `, dari ${body.from}` : ''}${body.to ? `, s.d. ${body.to}` : ''})`);
  return { ok: true, deleted: preview.stats.count };
}, { roles: ['admin'] });

route('GET', '/api/admin/submissions/clear-preview', ({ user, query }) => {
  requireMenu(user, 'kosongkan-pengajuan');
  return submissionClearPreview(query);
}, { roles: ['admin'] });

route('POST', '/api/admin/submissions/clear', ({ user, body }) => {
  requireMenu(user, 'kosongkan-pengajuan');
  if (String(body.confirm || '').trim().toUpperCase() !== 'KOSONGKAN') {
    const e = new Error('Ketik KOSONGKAN untuk mengonfirmasi'); e.status = 400; throw e;
  }
  const preview = submissionClearPreview(body);
  if (!preview.stats.count) {
    const e = new Error('Tidak ada pengajuan pada filter yang dipilih'); e.status = 400; throw e;
  }
  const { where, params } = submissionClearWhere(body);
  tx(() => {
    const scope = `SELECT id FROM submissions WHERE ${where.join(' AND ')}`;
    db.prepare(`DELETE FROM submission_approvals WHERE submission_id IN (${scope})`).run(...params);
    db.prepare(`DELETE FROM submission_items WHERE submission_id IN (${scope})`).run(...params);
    db.prepare(`DELETE FROM submissions WHERE ${where.join(' AND ')}`).run(...params);
  });
  audit(user, 'clear', 'submission', '', `${preview.stats.count} pengajuan dihapus (${body.regional_id ? `regional ${body.regional_id}` : 'semua regional'}${body.period ? `, periode ${body.period}` : ''}${body.status ? `, status ${body.status}` : ''})`);
  return { ok: true, deleted: preview.stats.count };
}, { roles: ['admin'] });

/* ------------------------------------------------------------------ */
/* Reports                                                            */
/* ------------------------------------------------------------------ */

function recapPayload(user, query) {
  const period = PERIOD_RE.test(query.period || '') ? query.period : currentPeriod();
  const regionalId = scopedRegionalId(user, query);

  const regionFilter = regionalId ? 'AND j.regional_id = ?' : '';
  const regionParams = regionalId ? [regionalId] : [];

  const byRegion = db.prepare(`
    SELECT r.id, r.code, r.name, r.type,
      COALESCE((SELECT SUM(j.debit) FROM journals j WHERE j.regional_id = r.id AND substr(j.date,1,7) = ?), 0) AS debit,
      COALESCE((SELECT SUM(j.credit) FROM journals j WHERE j.regional_id = r.id AND substr(j.date,1,7) = ?), 0) AS credit,
      COALESCE((SELECT COUNT(*) FROM journals j WHERE j.regional_id = r.id AND substr(j.date,1,7) = ?), 0) AS tx,
      COALESCE((SELECT SUM(j.debit) - SUM(j.credit) FROM journals j WHERE j.regional_id = r.id AND j.date <= ?), 0) AS balance,
      COALESCE((SELECT SUM(s.approved_amount) FROM submissions s WHERE s.regional_id = r.id AND s.period = ? AND s.status = 'approved'), 0) AS approved,
      COALESCE((SELECT SUM(s.requested_amount) FROM submissions s WHERE s.regional_id = r.id AND s.period = ? AND s.status = 'approved'), 0) AS requested,
      COALESCE((SELECT COUNT(*) FROM submissions s WHERE s.regional_id = r.id AND s.period = ? AND s.status = 'submitted'), 0) AS pending_count
    FROM regionals r
    WHERE r.active = 1 ${regionalId ? 'AND r.id = ?' : ''}
    ORDER BY r.type DESC, r.name
  `).all(period, period, period, `${period}-31`, period, period, period, ...regionParams);

  const total = byRegion.reduce((acc, r) => ({
    debit: acc.debit + r.debit,
    credit: acc.credit + r.credit,
    approved: acc.approved + r.approved,
    balance: acc.balance + r.balance,
    tx: acc.tx + r.tx,
  }), { debit: 0, credit: 0, approved: 0, balance: 0, tx: 0 });

  const byAccount = db.prepare(`
    SELECT COALESCE(a.header, j.account_code, '-') AS header,
           COALESCE(ha.name, a.name, 'Tanpa Akun') AS name,
           COALESCE(SUM(j.debit), 0) AS debit,
           COALESCE(SUM(j.credit), 0) AS credit,
           COUNT(*) AS tx
    FROM journals j
    LEFT JOIN accounts a ON a.code = j.account_code
    LEFT JOIN accounts ha ON ha.code = a.header
    WHERE substr(j.date,1,7) = ? ${regionFilter}
    GROUP BY COALESCE(a.header, j.account_code, '-')
    ORDER BY credit DESC, debit DESC
  `).all(period, ...regionParams);

  const trend = [];
  const base = new Date(`${period}-01T00:00:00`);
  for (let i = -5; i <= 0; i += 1) {
    const dt = new Date(base.getFullYear(), base.getMonth() + i, 1);
    const p = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const row = db.prepare(`
      SELECT COALESCE(SUM(j.credit),0) AS credit, COALESCE(SUM(j.debit),0) AS debit
      FROM journals j WHERE substr(j.date,1,7) = ? ${regionFilter}
    `).get(p, ...regionParams);
    trend.push({ period: p, label: `${MONTHS_ID[dt.getMonth()].slice(0, 3)} ${String(dt.getFullYear()).slice(2)}`, ...row });
  }

  const recent = db.prepare(`
    SELECT j.id, j.date, j.journal_no, j.uraian, j.flow, j.debit, j.credit, r.name AS regional_name, r.code AS regional_code
    FROM journals j JOIN regionals r ON r.id = j.regional_id
    WHERE substr(j.date,1,7) = ? ${regionFilter}
    ORDER BY j.date DESC, j.id DESC LIMIT 15
  `).all(period, ...regionParams);

  const approvedList = db.prepare(`
    SELECT s.id, s.number, s.period, s.total_amount, s.approved_amount, s.requested_amount, s.decided_at,
           r.name AS regional_name, u.name AS user_name
    FROM submissions s JOIN regionals r ON r.id = s.regional_id JOIN users u ON u.id = s.user_id
    WHERE s.period = ? AND s.status = 'approved' ${regionalId ? 'AND s.regional_id = ?' : ''}
    ORDER BY s.approved_amount DESC
  `).all(period, ...regionParams);

  return { period, byRegion, total, byAccount, trend, recent, approvedList };
}

route('GET', '/api/reports/recap', ({ user, query }) => recapPayload(user, query), { menu: ['rekap'] });

route('GET', '/api/reports/recap.csv', ({ user, query, res }) => {
  const data = recapPayload(user, query);
  const lines = [];
  lines.push(`Rekap Jurnal & Realisasi Anggaran;Periode;${data.period}`);
  lines.push('');
  lines.push('Regional;Pengajuan Disetujui;Realisasi (Kredit);Penerimaan (Debit);Saldo;Transaksi;Penyerapan %');
  for (const r of data.byRegion) {
    const pct = r.approved > 0 ? ((r.credit / r.approved) * 100).toFixed(1).replace('.', ',') : '0';
    lines.push([r.name, r.approved, r.credit, r.debit, r.balance, r.tx, pct].join(';'));
  }
  lines.push('');
  lines.push('Grup Akun;Nama Grup;Debit;Kredit;Transaksi');
  for (const a of data.byAccount) lines.push([a.header, a.name, a.debit, a.credit, a.tx].join(';'));
  sendCsv(res, `rekap-jurnal-${data.period}.csv`, lines.join('\r\n'));
}, { menu: ['rekap'] });

route('GET', '/api/reports/journals.csv', ({ user, query, res }) => {
  const { where, params } = journalFilters(user, query);
  const rows = db.prepare(`
    SELECT j.date, j.journal_no, r.name AS regional_name, j.account_code, a.name AS account_name,
           j.uraian, j.keterangan, j.penerima, j.employee_code, e.category AS employee_category,
           j.project_name, j.method, j.debit, j.credit
    FROM journals j JOIN regionals r ON r.id = j.regional_id
    LEFT JOIN accounts a ON a.code = j.account_code
    LEFT JOIN employees e ON e.code = j.employee_code
    WHERE ${where.join(' AND ')} ORDER BY j.date, j.id
  `).all(...params);
  const lines = [];
  lines.push(csvRow(['Tanggal', 'No Jurnal', 'Regional', 'Kode Akun', 'Nama Akun', 'Uraian', 'Keterangan', 'Penerima', 'Kode Penerima', 'Kategori Penerima', 'Nama Project', 'Metode', 'Debit', 'Kredit']));
  for (const r of rows) {
    lines.push(csvRow([r.date, r.journal_no, r.regional_name, r.account_code, r.account_name, r.uraian,
      r.keterangan, r.penerima, r.employee_code, r.employee_category,
      r.project_name, r.method, r.debit, r.credit]));
  }
  sendCsv(res, `jurnal-pemakaian-${query.period || 'semua'}.csv`, lines.join('\r\n'));
}, { menu: ['jurnal'] });

/* ------------------------------------------------------------------ */
/* Buku besar akun, buku besar penerima, rincian pemakaian bulanan    */
/* ------------------------------------------------------------------ */

function ledgerAccountPayload(user, query) {
  const rid = scopedRegionalId(user, query);
  const period = PERIOD_RE.test(query.period || '') ? query.period : currentPeriod();
  const scope = rid ? 'AND j.regional_id = ?' : '';
  const sp = rid ? [rid] : [];
  let code = String(query.account_code || '').trim();
  if (!code) {
    const top = db.prepare(`
      SELECT j.account_code AS code FROM journals j
      WHERE substr(j.date, 1, 7) = ? ${scope} AND j.account_code IS NOT NULL
      GROUP BY j.account_code ORDER BY SUM(j.credit) DESC LIMIT 1
    `).get(period, ...sp);
    code = top?.code || db.prepare('SELECT code FROM accounts ORDER BY code LIMIT 1').get()?.code || '';
  }
  let account = db.prepare('SELECT code, name, header, nature FROM accounts WHERE code = ?').get(code);
  if (!account) {
    const exists = db.prepare('SELECT 1 AS ok FROM journals WHERE account_code = ? LIMIT 1').get(code);
    if (!exists) { const e = new Error('Akun tidak ditemukan'); e.status = 404; throw e; }
    account = { code, name: code, header: '', nature: '' };
  }
  const header = account.header ? db.prepare('SELECT name FROM accounts WHERE code = ?').get(account.header) : null;
  const before = db.prepare(`
    SELECT COALESCE(SUM(j.debit), 0) AS debit, COALESCE(SUM(j.credit), 0) AS credit
    FROM journals j WHERE j.account_code = ? AND j.date < ? ${scope}
  `).get(code, `${period}-01`, ...sp);
  const rows = db.prepare(`
    SELECT j.id, j.date, j.journal_no, j.uraian, j.keterangan, j.penerima, j.employee_code, j.flow, j.debit, j.credit,
           r.name AS regional_name, r.code AS regional_code
    FROM journals j JOIN regionals r ON r.id = j.regional_id
    WHERE j.account_code = ? AND substr(j.date, 1, 7) = ? ${scope}
    ORDER BY j.date, j.id
  `).all(code, period, ...sp);
  const opening = before.debit - before.credit;
  let running = opening;
  const entries = rows.map((r) => {
    running += r.debit - r.credit;
    return { ...r, balance: running };
  });
  return {
    period,
    regional_id: rid,
    account: { ...account, header_name: header?.name || '' },
    opening,
    entries,
    totals: {
      debit: rows.reduce((a, b) => a + b.debit, 0),
      credit: rows.reduce((a, b) => a + b.credit, 0),
      count: rows.length,
      closing: running,
    },
  };
}

route('GET', '/api/reports/ledger-account', ({ user, query }) => ledgerAccountPayload(user, query), { menu: ['buku-besar-akun'] });

route('GET', '/api/reports/ledger-account.csv', ({ user, query, res }) => {
  const data = ledgerAccountPayload(user, query);
  const lines = [];
  lines.push(`Buku Besar Akun;${data.account.code} ${data.account.name};Periode;${data.period}`);
  lines.push('');
  lines.push(`Saldo Awal;;;;${data.opening}`);
  lines.push('Tanggal;No Jurnal;Regional;Uraian;Penerima;Debit;Kredit;Saldo');
  for (const r of data.entries) {
    lines.push([r.date, r.journal_no, r.regional_name, r.uraian, r.penerima, r.debit, r.credit, r.balance].join(';'));
  }
  lines.push(`TOTAL;;;;${data.totals.debit};${data.totals.credit};${data.totals.closing}`);
  sendCsv(res, `buku-besar-akun-${data.account.code}-${data.period}.csv`, lines.join('\r\n'));
});

function ledgerPenerimaPayload(user, query) {
  const rid = scopedRegionalId(user, query);
  const period = PERIOD_RE.test(query.period || '') ? query.period : currentPeriod();
  const scope = rid ? 'AND j.regional_id = ?' : '';
  const sp = rid ? [rid] : [];
  const recipients = db.prepare(`
    SELECT COALESCE(NULLIF(j.employee_code, ''), 'name:' || lower(COALESCE(j.penerima, '-'))) AS key,
      MAX(NULLIF(j.employee_code, '')) AS employee_code,
      COALESCE(MAX(e.name), MAX(j.penerima), '-') AS name,
      COALESCE(MAX(e.category), 'Rekanan / Non Karyawan') AS category,
      COUNT(*) AS tx,
      COALESCE(SUM(CASE WHEN j.flow = 'debit' THEN j.debit ELSE 0 END), 0) AS debit,
      COALESCE(SUM(CASE WHEN j.flow = 'credit' THEN j.credit ELSE 0 END), 0) AS credit,
      MAX(j.date) AS last_date
    FROM journals j LEFT JOIN employees e ON e.code = j.employee_code
    WHERE j.flow = 'credit' AND substr(j.date, 1, 7) = ? AND COALESCE(j.penerima, '') <> '' ${scope}
    GROUP BY COALESCE(NULLIF(j.employee_code, ''), 'name:' || lower(COALESCE(j.penerima, '-')))
    ORDER BY (COALESCE(SUM(CASE WHEN j.flow = 'debit' THEN j.debit ELSE 0 END), 0)
            + COALESCE(SUM(CASE WHEN j.flow = 'credit' THEN j.credit ELSE 0 END), 0)) DESC
  `).all(period, ...sp);

  const selCode = String(query.employee_code || '').trim();
  const selName = String(query.name || '').trim();
  let selected = null;
  if (selCode) selected = recipients.find((r) => r.employee_code === selCode) || null;
  else if (selName) selected = recipients.find((r) => !r.employee_code && String(r.name).toLowerCase() === selName.toLowerCase()) || null;
  if (!selected) selected = recipients[0] || null;

  let entries = [];
  let opening = 0;
  let running = 0;
  if (selected) {
    const codeVal = selected.employee_code;
    const filter = codeVal ? 'j.employee_code = ?' : "COALESCE(j.employee_code, '') = '' AND lower(j.penerima) = lower(?)";
    const fv = codeVal || selected.name;
    const before = db.prepare(`
      SELECT COALESCE(SUM(j.debit), 0) AS debit, COALESCE(SUM(j.credit), 0) AS credit
      FROM journals j WHERE ${filter} AND j.flow = 'credit' AND j.date < ? ${scope}
    `).get(fv, `${period}-01`, ...sp);
    opening = before.debit - before.credit;
    const rows = db.prepare(`
      SELECT j.id, j.date, j.journal_no, j.uraian, j.account_code, a.name AS account_name, j.debit, j.credit,
             r.name AS regional_name
      FROM journals j JOIN regionals r ON r.id = j.regional_id
      LEFT JOIN accounts a ON a.code = j.account_code
      WHERE ${filter} AND j.flow = 'credit' AND substr(j.date, 1, 7) = ? ${scope}
      ORDER BY j.date, j.id
    `).all(fv, period, ...sp);
    running = opening;
    entries = rows.map((r) => {
      running += r.debit - r.credit;
      return { ...r, balance: running };
    });
    selected = {
      ...selected,
      opening,
      closing: running,
      period_debit: rows.reduce((a, b) => a + b.debit, 0),
      period_credit: rows.reduce((a, b) => a + b.credit, 0),
    };
  }
  return { period, regional_id: rid, recipients, selected, entries };
}

route('GET', '/api/reports/ledger-penerima', ({ user, query }) => ledgerPenerimaPayload(user, query), { menu: ['buku-besar-penerima'] });

route('GET', '/api/reports/ledger-penerima.csv', ({ user, query, res }) => {
  const data = ledgerPenerimaPayload(user, query);
  const lines = [];
  const name = data.selected ? data.selected.name : 'Penerima';
  lines.push(`Buku Besar Penerima;${name};Periode;${data.period}`);
  lines.push('');
  lines.push(`Akumulasi Pemakaian Sebelum Periode;;;;${Math.abs(data.selected?.opening || 0)}`);
  lines.push('Tanggal;No Jurnal;Regional;Akun;Uraian;Pemakaian (Kredit);Akumulasi');
  for (const r of data.entries) {
    lines.push([r.date, r.journal_no, r.regional_name, `${r.account_code || ''} ${r.account_name || ''}`.trim(), r.uraian,
      r.credit, Math.abs(r.balance)].join(';'));
  }
  lines.push(`TOTAL;;;;${data.selected?.period_credit || 0};${Math.abs(data.selected?.closing || 0)}`);
  sendCsv(res, `buku-besar-penerima-${data.period}.csv`, lines.join('\r\n'));
}, { menu: ['buku-besar-penerima'] });

function ledgerProjectPayload(user, query) {
  const rid = scopedRegionalId(user, query);
  const period = PERIOD_RE.test(query.period || '') ? query.period : currentPeriod();
  const scope = rid ? 'AND j.regional_id = ?' : '';
  const sp = rid ? [rid] : [];
  const projects = db.prepare(`
    SELECT j.project_code AS project_code,
      COALESCE(MAX(NULLIF(j.project_name, '')), MAX(p.purchase_name), j.project_code) AS project_name,
      COALESCE(MAX(NULLIF(j.po_number, '')), MAX(p.po_number), '') AS po_number,
      MAX(p.site) AS site,
      MAX(p.status) AS status,
      MAX(p.year) AS year,
      MAX(p.amount) AS contract_amount,
      COUNT(*) AS tx,
      COALESCE(SUM(j.debit), 0) AS debit,
      COALESCE(SUM(j.credit), 0) AS credit,
      MAX(j.date) AS last_date
    FROM journals j LEFT JOIN (
      SELECT code, MAX(purchase_name) AS purchase_name, MAX(po_number) AS po_number,
             MAX(site) AS site, MAX(status) AS status, MAX(year) AS year, MAX(amount) AS amount
      FROM projects GROUP BY code
    ) p ON p.code = j.project_code
    WHERE COALESCE(j.project_code, '') <> '' AND substr(j.date, 1, 7) = ? ${scope}
    GROUP BY j.project_code
    ORDER BY (COALESCE(SUM(j.debit), 0) + COALESCE(SUM(j.credit), 0)) DESC
  `).all(period, ...sp);

  const selCode = String(query.project_code || '').trim();
  let selected = projects.find((p) => p.project_code === selCode) || projects[0] || null;
  let entries = [];
  let opening = 0;
  let running = 0;
  if (selected) {
    const code = selected.project_code;
    const before = db.prepare(`
      SELECT COALESCE(SUM(j.debit), 0) AS debit, COALESCE(SUM(j.credit), 0) AS credit
      FROM journals j WHERE j.project_code = ? AND j.date < ? ${scope}
    `).get(code, `${period}-01`, ...sp);
    opening = before.debit - before.credit;
    const rows = db.prepare(`
      SELECT j.id, j.date, j.journal_no, j.uraian, j.keterangan, j.penerima, j.employee_code,
             j.account_code, a.name AS account_name, j.debit, j.credit, j.po_number, r.name AS regional_name
      FROM journals j JOIN regionals r ON r.id = j.regional_id
      LEFT JOIN accounts a ON a.code = j.account_code
      WHERE j.project_code = ? AND substr(j.date, 1, 7) = ? ${scope}
      ORDER BY j.date, j.id
    `).all(code, period, ...sp);
    running = opening;
    entries = rows.map((r) => {
      running += r.debit - r.credit;
      return { ...r, balance: running };
    });
    selected = {
      ...selected,
      opening,
      closing: running,
      period_debit: rows.reduce((a, b) => a + b.debit, 0),
      period_credit: rows.reduce((a, b) => a + b.credit, 0),
      period_tx: rows.length,
    };
  }
  return { period, regional_id: rid, projects, selected, entries };
}

route('GET', '/api/reports/ledger-project', ({ user, query }) => ledgerProjectPayload(user, query), { menu: ['buku-besar-project'] });

route('GET', '/api/reports/ledger-project.csv', ({ user, query, res }) => {
  const data = ledgerProjectPayload(user, query);
  const lines = [];
  const sel = data.selected;
  const projectFilename = String(sel?.project_name || 'project')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60).toLowerCase() || 'project';
  lines.push(csvRow(['Buku Besar Project', sel ? sel.project_name : 'Semua', 'Periode', data.period]));
  if (sel) {
    lines.push(csvRow(['Site', sel.site || '', 'Status', sel.status || '']));
    lines.push('');
    lines.push(csvRow(['Saldo Awal', '', '', '', sel.opening]));
    lines.push(csvRow(['Tanggal', 'No Jurnal', 'Regional', 'Akun', 'Uraian', 'Penerima', 'Debit', 'Kredit', 'Saldo']));
    for (const r of data.entries) {
      lines.push(csvRow([r.date, r.journal_no, r.regional_name, `${r.account_code || ''} ${r.account_name || ''}`.trim(),
        r.uraian, r.penerima, r.debit, r.credit, r.balance]));
    }
    lines.push(csvRow(['TOTAL', '', '', '', sel.period_debit, sel.period_credit, sel.closing]));
  }
  sendCsv(res, `buku-besar-project-${sel ? projectFilename : 'semua'}-${data.period}.csv`, lines.join('\r\n'));
}, { menu: ['buku-besar-project'] });

function monthlyUsagePayload(user, query) {
  const rid = scopedRegionalId(user, query);
  const year = /^\d{4}$/.test(query.year || '') ? String(query.year) : currentPeriod().slice(0, 4);
  const scope = rid ? 'AND j.regional_id = ?' : '';
  const sp = rid ? [rid] : [];
  const rows = db.prepare(`
    SELECT j.id, j.date, j.journal_no, j.account_code, COALESCE(a.name, j.account_code, 'Tanpa Akun') AS account_name,
           COALESCE(a.header, '') AS header, j.uraian, j.penerima, j.employee_code, j.credit, j.debit
    FROM journals j LEFT JOIN accounts a ON a.code = j.account_code
    WHERE substr(j.date, 1, 4) = ? ${scope}
    ORDER BY j.date, j.id
  `).all(year, ...sp);

  const monthTotals = {};
  for (let i = 1; i <= 12; i += 1) monthTotals[String(i).padStart(2, '0')] = { credit: 0, debit: 0, tx: 0 };
  const accMap = new Map();
  for (const r of rows) {
    const m = r.date.slice(5, 7);
    if (!monthTotals[m]) continue;
    monthTotals[m].debit += r.debit;
    if (r.credit > 0) {
      monthTotals[m].credit += r.credit;
      monthTotals[m].tx += 1;
      const key = r.account_code || '-';
      if (!accMap.has(key)) accMap.set(key, { code: key, name: r.account_name, header: r.header, months: {}, total: 0, tx: 0 });
      const acc = accMap.get(key);
      acc.months[m] = (acc.months[m] || 0) + r.credit;
      acc.total += r.credit;
      acc.tx += 1;
    }
  }
  const months = Array.from({ length: 12 }, (_, i) => {
    const key = String(i + 1).padStart(2, '0');
    return { value: `${year}-${key}`, label: MONTHS_ID[i].slice(0, 3), ...monthTotals[key] };
  });
  let month = String(query.month || '');
  if (!/^\d{4}-\d{2}$/.test(month) || !month.startsWith(year)) {
    const cur = currentPeriod();
    if (cur.startsWith(year)) month = cur;
    else {
      const last = [...months].reverse().find((m) => m.credit > 0);
      month = last?.value || `${year}-01`;
    }
  }
  const detail = rows.filter((r) => r.credit > 0 && r.date.startsWith(month));
  return {
    year,
    month,
    regional_id: rid,
    months,
    byAccount: [...accMap.values()].sort((a, b) => b.total - a.total),
    detail,
    totals: {
      credit: months.reduce((a, b) => a + b.credit, 0),
      debit: months.reduce((a, b) => a + b.debit, 0),
      tx: months.reduce((a, b) => a + b.tx, 0),
      accounts: accMap.size,
    },
  };
}

route('GET', '/api/reports/monthly-usage', ({ user, query }) => monthlyUsagePayload(user, query), { menu: ['rincian-pemakaian'] });

route('GET', '/api/reports/monthly-usage.csv', ({ user, query, res }) => {
  const data = monthlyUsagePayload(user, query);
  const lines = [];
  lines.push(`Rincian Pemakaian Bulanan;${data.year};Regional;${data.regional_id || 'Semua'}`);
  lines.push('');
  lines.push(['Kode Akun', 'Nama Akun', ...data.months.map((m) => m.label), 'Total'].join(';'));
  for (const a of data.byAccount) {
    lines.push([a.code, a.name, ...data.months.map((m) => a.months[m.value.slice(5, 7)] || 0), a.total].join(';'));
  }
  lines.push(['TOTAL', '', ...data.months.map((m) => m.credit), data.totals.credit].join(';'));
  lines.push('');
  lines.push(`Rincian Transaksi;${data.month}`);
  lines.push('Tanggal;No Jurnal;Akun;Uraian;Penerima;Kredit');
  for (const r of data.detail) {
    lines.push([r.date, r.journal_no, `${r.account_code || ''} ${r.account_name}`.trim(), r.uraian, r.penerima, r.credit].join(';'));
  }
  sendCsv(res, `rincian-pemakaian-${data.year}.csv`, lines.join('\r\n'));
}, { menu: ['rincian-pemakaian'] });

function csvCell(value) {
  const text = String(value ?? '');
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(values) {
  return values.map(csvCell).join(';');
}

function sendCsv(res, filename, csv) {
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
  });
  res.end('\uFEFF' + csv);
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                          */
/* ------------------------------------------------------------------ */

route('GET', '/api/dashboard', ({ user, query }) => {
  const period = PERIOD_RE.test(query.period || '') ? query.period : currentPeriod();

  if (isRegional(user)) {
    const rid = user.regional_id;
    const subStats = db.prepare(`
      SELECT COUNT(*) AS count,
        COALESCE(SUM(CASE WHEN status = 'approved' THEN approved_amount ELSE 0 END), 0) AS approved,
        COALESCE(SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END), 0) AS submitted,
        COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS draft,
        COALESCE(SUM(total_amount), 0) AS total
      FROM submissions WHERE regional_id = ? AND period = ?
    `).get(rid, period);
    const journalStats = db.prepare(`
      SELECT COUNT(*) AS count, COALESCE(SUM(credit), 0) AS credit, COALESCE(SUM(debit), 0) AS debit
      FROM journals WHERE regional_id = ? AND substr(date,1,7) = ?
    `).get(rid, period);
    const balance = db.prepare('SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS b FROM journals WHERE regional_id = ?').get(rid).b;
    const recent = db.prepare(`
      SELECT s.*, (SELECT a.title FROM submission_approvals a WHERE a.submission_id = s.id AND a.status = 'pending' ORDER BY a.level LIMIT 1) AS pending_step
      FROM submissions s WHERE s.regional_id = ? ORDER BY s.created_at DESC LIMIT 5
    `).all(rid);
    const trend = [];
    const base = new Date(`${period}-01T00:00:00`);
    for (let i = -5; i <= 0; i += 1) {
      const dt = new Date(base.getFullYear(), base.getMonth() + i, 1);
      const p = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const row = db.prepare(`
        SELECT COALESCE((SELECT SUM(credit) FROM journals WHERE regional_id = ? AND substr(date,1,7) = ?), 0) AS realisasi,
               COALESCE((SELECT SUM(approved_amount) FROM submissions WHERE regional_id = ? AND period = ? AND status = 'approved'), 0) AS anggaran
      `).get(rid, p, rid, p);
      trend.push({ period: p, label: `${MONTHS_ID[dt.getMonth()].slice(0, 3)} ${String(dt.getFullYear()).slice(2)}`, ...row });
    }
    const pending = db.prepare(`
      SELECT COUNT(DISTINCT s.id) AS n FROM submission_approvals sa JOIN submissions s ON s.id = sa.submission_id
      WHERE s.regional_id = ? AND sa.status = 'pending' AND s.status = 'submitted'
    `).get(rid).n;
    return {
      scope: 'regional', period,
      stats: { ...subStats, realisasi: journalStats.credit, penerimaan: journalStats.debit, journal_count: journalStats.count, balance, pending_approval: pending },
      recent, trend,
    };
  }

  const subStats = db.prepare(`
    SELECT COUNT(*) AS count,
      COALESCE(SUM(CASE WHEN status = 'approved' THEN approved_amount ELSE 0 END), 0) AS approved,
      COALESCE(SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END), 0) AS submitted,
      COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS draft
    FROM submissions WHERE period = ?
  `).get(period);
  const journalStats = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(credit), 0) AS credit, COALESCE(SUM(debit), 0) AS debit
    FROM journals WHERE substr(date,1,7) = ?
  `).get(period);
  const balance = db.prepare('SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS b FROM journals').get().b;

  let pending;
  if (!isRegional(user)) {
    const rows = db.prepare(`
      SELECT sa.id AS approval_id, sa.title AS step_title, sa.level, sa.approver_name,
             s.id AS submission_id, s.number, s.period, s.requested_amount, s.submitted_at,
             r.name AS regional_name, u.name AS user_name
      FROM submission_approvals sa
      JOIN submissions s ON s.id = sa.submission_id
      JOIN regionals r ON r.id = s.regional_id JOIN users u ON u.id = s.user_id
      WHERE sa.status = 'pending' AND s.status = 'submitted'
        AND sa.level = (SELECT MIN(x.level) FROM submission_approvals x WHERE x.submission_id = s.id AND x.status = 'pending')
        ${user.role === 'admin' ? '' : 'AND (sa.approver_user_id = ? OR (sa.approver_user_id IS NULL AND sa.role = ?))'}
      ORDER BY s.submitted_at LIMIT 6
    `).all(...(user.role === 'admin' ? [] : [user.id, user.role]));
    pending = rows;
  } else {
    pending = [];
  }

  const byRegion = db.prepare(`
    SELECT r.id, r.code, r.name, r.type,
      COALESCE((SELECT SUM(j.credit) FROM journals j WHERE j.regional_id = r.id AND substr(j.date,1,7) = ?), 0) AS realisasi,
      COALESCE((SELECT SUM(s.approved_amount) FROM submissions s WHERE s.regional_id = r.id AND s.period = ? AND s.status = 'approved'), 0) AS anggaran
    FROM regionals r WHERE r.active = 1 ORDER BY r.type DESC, r.name
  `).all(period, period);

  const recent = db.prepare(`
    SELECT s.*, r.name AS regional_name, r.code AS regional_code, u.name AS user_name,
      (SELECT a.title FROM submission_approvals a WHERE a.submission_id = s.id AND a.status = 'pending' ORDER BY a.level LIMIT 1) AS pending_step
    FROM submissions s JOIN regionals r ON r.id = s.regional_id JOIN users u ON u.id = s.user_id
    ORDER BY s.created_at DESC LIMIT 6
  `).all();

  const trend = db.prepare(`
    SELECT substr(date,1,7) AS period, COALESCE(SUM(credit),0) AS realisasi
    FROM journals WHERE date >= date('now','-6 months') GROUP BY substr(date,1,7) ORDER BY period
  `).all();

  const counts = {
    regionals: db.prepare('SELECT COUNT(*) AS n FROM regionals WHERE active = 1').get().n,
    users: db.prepare('SELECT COUNT(*) AS n FROM users WHERE active = 1').get().n,
    pending: db.prepare(`SELECT COUNT(*) AS n FROM submission_approvals sa JOIN submissions s ON s.id = sa.submission_id
      WHERE sa.status = 'pending' AND s.status = 'submitted'
      AND sa.level = (SELECT MIN(x.level) FROM submission_approvals x WHERE x.submission_id = s.id AND x.status = 'pending')
      ${user.role === 'admin' ? '' : 'AND (sa.approver_user_id = ? OR (sa.approver_user_id IS NULL AND sa.role = ?))'}`)
      .get(...(user.role === 'admin' ? [] : [user.id, user.role])).n,
  };

  return {
    scope: 'global', period,
    stats: { ...subStats, realisasi: journalStats.credit, penerimaan: journalStats.debit, journal_count: journalStats.count, balance, ...counts },
    byRegion, pending, recent, trend,
  };
});

/* ------------------------------------------------------------------ */
/* Backup & restore                                                    */
/* ------------------------------------------------------------------ */

function backupInfo() {
  const counts = {};
  for (const table of ['regionals', 'users', 'submissions', 'journals', 'projects', 'employees']) {
    counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  }
  const files = collectDataFiles(DATA_DIR);
  return {
    counts,
    file_count: files.length,
    file_bytes: files.reduce((sum, file) => sum + file.size, 0),
    database_bytes: fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0,
    last_backup_at: getSetting('last_backup_at', ''),
    last_restore_at: getSetting('last_restore_at', ''),
  };
}

function inspectBackupDatabase(filePath) {
  let check;
  try {
    check = new DatabaseSync(filePath);
    const integrity = check.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
    if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error('Database pada backup gagal pemeriksaan integritas');
    const tables = new Set(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    const required = ['users', 'regionals', 'submissions', 'journals', 'settings', 'sessions'];
    if (required.some((table) => !tables.has(table))) throw new Error('Struktur database backup tidak sesuai dengan aplikasi ini');
    const counts = {};
    for (const table of ['regionals', 'users', 'submissions', 'journals', 'projects', 'employees']) {
      counts[table] = tables.has(table) ? check.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n : 0;
    }
    return counts;
  } catch (err) {
    if (!err.status) err.status = 400;
    throw err;
  } finally {
    check?.close();
  }
}

function copyFilesToSafety(files, safetyRoot) {
  for (const file of files) {
    const target = path.join(safetyRoot, file.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file.path, target);
  }
}

function writeBackupFiles(entries, dataDir) {
  let written = 0;
  for (const entry of entries) {
    if (!entry.name.startsWith('data/') || entry.name === 'data/rb.sqlite') continue;
    const relative = entry.name.slice(5);
    if (!isSafeArchivePath(relative)) throw new Error(`Path file backup tidak aman: ${entry.name}`);
    const target = path.join(dataDir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
    written++;
  }
  return written;
}

route('GET', '/api/admin/backup/info', ({ user }) => {
  requireMenu(user, 'backup-restore');
  return backupInfo();
}, { roles: ['admin'] });

route('GET', '/api/admin/backup', async ({ user, res }) => {
  requireMenu(user, 'backup-restore');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-backup-'));
  try {
    const snapshotPath = path.join(tempDir, 'rb.sqlite');
    await sqliteBackup(db, snapshotPath);
    const info = backupInfo();
    const createdAt = new Date().toISOString();
    const manifest = {
      format: 'rb-budget-journal-backup',
      version: 1,
      app: 'Aplikasi Pengajuan Anggaran & Jurnal Regional PT. Raih Bintang',
      created_at: createdAt,
      counts: info.counts,
      file_count: info.file_count,
    };
    const entries = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) },
      { name: 'data/rb.sqlite', data: fs.readFileSync(snapshotPath) },
    ];
    for (const file of collectDataFiles(DATA_DIR)) entries.push({ name: file.name, data: fs.readFileSync(file.path) });
    const archive = createZip(entries);
    const stamp = createdAt.replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    const filename = `rb-backup-${stamp}Z.rbbackup`;
    setSetting('last_backup_at', createdAt);
    audit(user, 'backup', 'system', '', `${filename} · ${archive.entryCount} file`);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': archive.buffer.length,
      'Cache-Control': 'no-store',
    });
    res.end(archive.buffer);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}, { roles: ['admin'] });

route('POST', '/api/admin/restore', async ({ user, req, body }) => {
  requireMenu(user, 'backup-restore');
  if (String(req.headers['x-restore-confirm'] || '').trim().toUpperCase() !== 'RESTORE') {
    const e = new Error('Ketik RESTORE untuk mengonfirmasi pemulihan data');
    e.status = 400;
    throw e;
  }
  if (!Buffer.isBuffer(body) || body.length === 0) {
    const e = new Error('File backup wajib diunggah');
    e.status = 400;
    throw e;
  }

  let entries;
  try {
    entries = readZip(body);
  } catch (err) {
    err.status = 400;
    throw err;
  }
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const manifestEntry = byName.get('manifest.json');
  const databaseEntry = byName.get('data/rb.sqlite');
  if (!manifestEntry || !databaseEntry) {
    const e = new Error('Arsip backup tidak memiliki manifest atau database');
    e.status = 400;
    throw e;
  }
  for (const entry of entries) {
    if (!isSafeArchivePath(entry.name)) {
      const e = new Error(`Path file backup tidak aman: ${entry.name}`);
      e.status = 400;
      throw e;
    }
    if (entry.name !== 'manifest.json' && entry.name !== 'data/rb.sqlite' && !entry.name.startsWith('data/')) {
      const e = new Error(`File backup tidak dikenal: ${entry.name}`);
      e.status = 400;
      throw e;
    }
    if (entry.name === 'data/rb.sqlite-wal' || entry.name === 'data/rb.sqlite-shm' || entry.name.startsWith('data/.restore-safety/')) {
      const e = new Error('Arsip backup mengandung file sistem yang tidak diizinkan');
      e.status = 400;
      throw e;
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  } catch {
    const e = new Error('Manifest backup tidak valid');
    e.status = 400;
    throw e;
  }
  if (manifest?.format !== 'rb-budget-journal-backup' || manifest?.version !== 1) {
    const e = new Error('Format atau versi backup tidak didukung');
    e.status = 400;
    throw e;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-restore-'));
  const incomingPath = path.join(tempDir, 'incoming.sqlite');
  const safetyPath = path.join(tempDir, 'safety.sqlite');
  const safetyRoot = path.join(tempDir, 'safety-files');
  let originalFiles = [];
  let safetyReady = false;
  let restored = false;
  try {
    fs.writeFileSync(incomingPath, databaseEntry.data);
    const counts = inspectBackupDatabase(incomingPath);
    originalFiles = collectDataFiles(DATA_DIR);
    await sqliteBackup(db, safetyPath);
    fs.mkdirSync(safetyRoot, { recursive: true });
    copyFilesToSafety(originalFiles, safetyRoot);
    safetyReady = true;

    const incoming = new DatabaseSync(incomingPath);
    try {
      await sqliteBackup(incoming, DB_PATH);
    } finally {
      incoming.close();
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('DELETE FROM sessions');
    const token = tokenFromRequest(req);
    const restoredUser = db.prepare('SELECT id FROM users WHERE username = ? AND active = 1').get(user.username);
    if (token && restoredUser) {
      const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
      db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(token, restoredUser.id, nowIso(), expires);
    }
    const filesRestored = writeBackupFiles(entries, DATA_DIR);
    const restoredAt = nowIso();
    setSetting('last_restore_at', restoredAt);
    audit(user, 'restore', 'system', '', `${counts.users} pengguna · ${counts.submissions} pengajuan · ${filesRestored} file`);
    restored = true;
    return { ok: true, restored_at: restoredAt, counts, files_restored: filesRestored };
  } catch (err) {
    if (!restored && safetyReady) {
      try {
        const safety = new DatabaseSync(safetyPath);
        try { await sqliteBackup(safety, DB_PATH); } finally { safety.close(); }
        const originalNames = new Set(originalFiles.map((file) => file.name));
        for (const file of collectDataFiles(DATA_DIR)) {
          if (!originalNames.has(file.name)) fs.rmSync(file.path, { force: true });
        }
        for (const file of originalFiles) {
          const target = path.join(DATA_DIR, file.name.slice(5));
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.copyFileSync(path.join(safetyRoot, file.name), target);
        }
      } catch (rollbackErr) {
        console.error('[restore] Rollback gagal:', rollbackErr);
      }
    }
    if (!err.status) err.status = 500;
    throw err;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}, { roles: ['admin'], rawBody: true, rawBodyLimit: 250 * 1024 * 1024 });

/* ------------------------------------------------------------------ */
/* Settings & audit                                                    */
/* ------------------------------------------------------------------ */

route('GET', '/api/settings', ({ user }) => ({
  company_name: getSetting('company_name', 'PT. RAIH BINTANG'),
  tagline: getSetting('tagline', 'CONTINUES IMPROVEMENT'),
  address: getSetting('address', 'Bandung - Indonesia'),
  app_name: getSetting('app_name', 'Aplikasi Pengajuan Anggaran & Jurnal'),
  nota_drive_folder: getSetting('nota_drive_folder', DEFAULT_NOTA_DRIVE),
  ...(user.role === 'admin' ? { email: getPublicEmailConfig() } : {}),
}));

route('PUT', '/api/settings', ({ user, body }) => {
  for (const key of ['company_name', 'tagline', 'address', 'app_name']) {
    if (body[key] != null) setSetting(key, String(body[key]).slice(0, 200));
  }
  if (body.nota_drive_folder != null) {
    const url = cleanDriveUrl(body.nota_drive_folder);
    setSetting('nota_drive_folder', url || DEFAULT_NOTA_DRIVE);
  }
  const emailKeys = [
    'email_enabled', 'smtp_host', 'smtp_port', 'smtp_security', 'smtp_username',
    'smtp_password', 'clear_smtp_password', 'email_from_name', 'email_from_address',
    'app_base_url', 'email_approval_expiry_hours', 'email_notify_requester',
  ];
  if (emailKeys.some((key) => body[key] !== undefined)) updateEmailSettings(body);
  audit(user, 'update', 'settings', '', 'Pengaturan aplikasi');
  return { ok: true };
}, { roles: ['admin'] });

route('POST', '/api/email/test', async ({ user, body }) => {
  const to = String(body.to || user.email || '').trim();
  const result = await sendTestEmail(to);
  audit(user, 'test', 'email', '', to);
  return result;
}, { roles: ['admin'] });

route('GET', '/api/email/status', () => getEmailQueueStatus(), { roles: ['admin'] });

route('GET', '/api/audit', () => ({
  logs: db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 100').all(),
}), { roles: ['admin'] });

/* ------------------------------------------------------------------ */
/* Dispatcher                                                         */
/* ------------------------------------------------------------------ */

export async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (pathname === '/api/health') return json(res, 200, { ok: true, time: nowIso() });

  const found = matchRoute(req.method, pathname);
  if (!found) return json(res, 404, { error: 'Endpoint tidak ditemukan' });

  const user = sessionUser(req);
  if (found.route.opts.auth !== false && !user) return json(res, 401, { error: 'Sesi berakhir, silakan login kembali' });
  if (found.route.opts.roles && !found.route.opts.roles.includes(user.role)) {
    return json(res, 403, { error: 'Anda tidak memiliki akses untuk aksi ini' });
  }
  if (found.route.opts.menu && !found.route.opts.menu.some((key) => hasMenu(user, key))) {
    return json(res, 403, { error: 'Menu ini tidak tersedia untuk akun Anda' });
  }

  let body = {};
  if (req.method !== 'GET') {
    try {
      body = found.route.opts.rawBody
        ? await readBinaryBody(req, found.route.opts.rawBodyLimit || 250 * 1024 * 1024)
        : await readBody(req, 20 * 1024 * 1024);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  try {
    const result = await found.route.handler({
      req, res, user, body,
      params: found.params,
      query: Object.fromEntries(url.searchParams.entries()),
    });
    if (result !== undefined && !res.writableEnded) json(res, 200, result);
  } catch (err) {
    if (!res.writableEnded) {
      json(res, err.status || 500, { error: err.message || 'Terjadi kesalahan pada server' });
    }
    if (!err.status) console.error('[api]', req.method, pathname, err);
  }
}
