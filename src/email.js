import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { db, getSetting, setSetting, nowIso } from './db.js';
import { newToken } from './auth.js';

const EMAIL_KEYS = {
  enabled: 'email_enabled',
  host: 'smtp_host',
  port: 'smtp_port',
  security: 'smtp_security',
  username: 'smtp_username',
  password: 'smtp_password',
  fromName: 'email_from_name',
  fromAddress: 'email_from_address',
  baseUrl: 'app_base_url',
  expiryHours: 'email_approval_expiry_hours',
  notifyRequester: 'email_notify_requester',
};

function boolSetting(value) {
  return String(value) === '1' || String(value) === 'true';
}

function cleanHeader(value, max = 300) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
}

function validEmail(value) {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(value || '').trim());
}

function normalizeBaseUrl(value) {
  const raw = cleanHeader(value, 600).replace(/\/+$/, '');
  if (!raw) return '';
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error('URL aplikasi tidak valid'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('URL aplikasi harus menggunakan http atau https');
  if (parsed.username || parsed.password) throw new Error('URL aplikasi tidak boleh memuat kredensial');
  return raw;
}

export function getEmailConfig() {
  const port = Number(getSetting(EMAIL_KEYS.port, '587'));
  const expiryHours = Number(getSetting(EMAIL_KEYS.expiryHours, '72'));
  return {
    enabled: boolSetting(getSetting(EMAIL_KEYS.enabled, '0')),
    host: cleanHeader(getSetting(EMAIL_KEYS.host, '')),
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 587,
    security: ['ssl', 'starttls', 'none'].includes(getSetting(EMAIL_KEYS.security, 'starttls'))
      ? getSetting(EMAIL_KEYS.security, 'starttls') : 'starttls',
    username: cleanHeader(getSetting(EMAIL_KEYS.username, '')),
    password: String(getSetting(EMAIL_KEYS.password, '')),
    fromName: cleanHeader(getSetting(EMAIL_KEYS.fromName, 'PT. Raih Bintang')),
    fromAddress: cleanHeader(getSetting(EMAIL_KEYS.fromAddress, '')),
    baseUrl: normalizeBaseUrl(getSetting(EMAIL_KEYS.baseUrl, '')),
    expiryHours: Number.isFinite(expiryHours) ? Math.min(168, Math.max(1, Math.round(expiryHours))) : 72,
    notifyRequester: boolSetting(getSetting(EMAIL_KEYS.notifyRequester, '1')),
  };
}

export function getPublicEmailConfig() {
  const config = getEmailConfig();
  return {
    enabled: config.enabled,
    host: config.host,
    port: config.port,
    security: config.security,
    username: config.username,
    password_set: Boolean(config.password),
    from_name: config.fromName,
    from_address: config.fromAddress,
    base_url: config.baseUrl,
    expiry_hours: config.expiryHours,
    notify_requester: config.notifyRequester,
  };
}

function assertEmailConfig(config, { requireBaseUrl = false } = {}) {
  if (!config.host) throw new Error('SMTP host wajib diisi');
  if (!validEmail(config.fromAddress)) throw new Error('Alamat email pengirim tidak valid');
  if (requireBaseUrl && !config.baseUrl) throw new Error('URL aplikasi wajib diisi untuk tautan approval email');
  if (!config.port || config.port < 1 || config.port > 65535) throw new Error('Port SMTP tidak valid');
  if (!['ssl', 'starttls', 'none'].includes(config.security)) throw new Error('Mode keamanan SMTP tidak valid');
}

export function updateEmailSettings(body = {}) {
  const current = getEmailConfig();
  const next = {
    enabled: body.email_enabled != null ? boolSetting(body.email_enabled) : current.enabled,
    host: body.smtp_host != null ? cleanHeader(body.smtp_host, 255) : current.host,
    port: body.smtp_port != null ? Number(body.smtp_port) : current.port,
    security: body.smtp_security != null ? cleanHeader(body.smtp_security, 20) : current.security,
    username: body.smtp_username != null ? cleanHeader(body.smtp_username, 255) : current.username,
    password: current.password,
    fromName: body.email_from_name != null ? cleanHeader(body.email_from_name, 120) : current.fromName,
    fromAddress: body.email_from_address != null ? cleanHeader(body.email_from_address, 255) : current.fromAddress,
    baseUrl: body.app_base_url != null ? normalizeBaseUrl(body.app_base_url) : current.baseUrl,
    expiryHours: body.email_approval_expiry_hours != null ? Number(body.email_approval_expiry_hours) : current.expiryHours,
    notifyRequester: body.email_notify_requester != null ? boolSetting(body.email_notify_requester) : current.notifyRequester,
  };
  if (body.smtp_password != null && String(body.smtp_password).trim() !== '') next.password = String(body.smtp_password);
  else if (body.clear_smtp_password) next.password = '';
  if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) throw new Error('Port SMTP harus antara 1 dan 65535');
  if (!Number.isFinite(next.expiryHours)) throw new Error('Masa berlaku tautan approval tidak valid');
  next.expiryHours = Math.min(168, Math.max(1, Math.round(next.expiryHours)));
  if (!['ssl', 'starttls', 'none'].includes(next.security)) throw new Error('Mode keamanan SMTP tidak valid');
  if (next.enabled) assertEmailConfig(next, { requireBaseUrl: true });

  setSetting(EMAIL_KEYS.enabled, next.enabled ? '1' : '0');
  setSetting(EMAIL_KEYS.host, next.host);
  setSetting(EMAIL_KEYS.port, String(next.port));
  setSetting(EMAIL_KEYS.security, next.security);
  setSetting(EMAIL_KEYS.username, next.username);
  setSetting(EMAIL_KEYS.password, next.password);
  setSetting(EMAIL_KEYS.fromName, next.fromName);
  setSetting(EMAIL_KEYS.fromAddress, next.fromAddress);
  setSetting(EMAIL_KEYS.baseUrl, next.baseUrl);
  setSetting(EMAIL_KEYS.expiryHours, String(next.expiryHours));
  setSetting(EMAIL_KEYS.notifyRequester, next.notifyRequester ? '1' : '0');
  return getPublicEmailConfig();
}

/* ------------------------------------------------------------------ */
/* SMTP native (tanpa dependensi npm)                                  */
/* ------------------------------------------------------------------ */

function smtpError(message, response) {
  const err = new Error(response ? `${message}: ${response.lines?.join(' | ') || response.code}` : message);
  err.smtpResponse = response;
  return err;
}

function expectedResponse(response, codes) {
  if (!response || !codes.includes(response.code)) throw smtpError('Respons SMTP tidak sesuai', response);
  return response;
}

function attachReader(socket) {
  let buffer = '';
  let current = null;
  let terminalError = null;
  const responses = [];
  const waiters = [];

  const fail = (err) => {
    terminalError = err;
    responses.length = 0;
    while (waiters.length) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  };
  const pump = () => {
    while (waiters.length && (responses.length || terminalError)) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      if (terminalError) waiter.reject(terminalError);
      else waiter.resolve(responses.shift());
    }
  };
  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    while (true) {
      const idx = buffer.indexOf('\r\n');
      if (idx < 0) break;
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const match = /^(\d{3})(.*)$/.exec(line);
      if (!match) { fail(smtpError('Format respons SMTP tidak valid')); break; }
      if (!current) current = { code: Number(match[1]), lines: [] };
      current.lines.push(line);
      if (match[2][0] !== '-') { responses.push(current); current = null; }
    }
    pump();
  };
  const onError = (err) => fail(err);
  const onClose = () => { if (!terminalError) fail(smtpError('Koneksi SMTP ditutup')); };
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  return {
    read(timeout = 20000) {
      if (responses.length) return Promise.resolve(responses.shift());
      if (terminalError) return Promise.reject(terminalError);
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          const idx = waiters.indexOf(waiter);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(smtpError('Koneksi SMTP timeout'));
        }, timeout);
        waiter.timer.unref?.();
        waiters.push(waiter);
      });
    },
    detach() {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      while (waiters.length) {
        const waiter = waiters.shift();
        clearTimeout(waiter.timer);
        waiter.reject(smtpError('Koneksi SMTP diganti'));
      }
    },
  };
}

function connectSocket(host, port, security) {
  return new Promise((resolve, reject) => {
    const servername = net.isIP(host) ? undefined : host;
    const socket = security === 'ssl'
      ? tls.connect({ host, port, servername })
      : net.connect({ host, port });
    const eventName = security === 'ssl' ? 'secureConnect' : 'connect';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(smtpError('Koneksi SMTP timeout'));
    }, 20000);
    timer.unref?.();
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener(eventName, onConnect);
      socket.removeListener('error', onError);
    };
    const onConnect = () => { cleanup(); socket.setNoDelay(true); resolve(socket); };
    const onError = (err) => { cleanup(); socket.destroy(); reject(smtpError(`Gagal terhubung ke SMTP: ${err.message}`)); };
    socket.once(eventName, onConnect);
    socket.once('error', onError);
  });
}

async function smtpCommand(socket, reader, command, codes) {
  socket.write(`${command}\r\n`);
  const response = await reader.read();
  return expectedResponse(response, codes);
}

async function smtpEhlo(socket, reader, host) {
  const response = await smtpCommand(socket, reader, `EHLO ${host}`, [250]);
  const capabilities = new Map();
  for (const line of response.lines.slice(1)) {
    const text = line.slice(4).trim();
    if (!text) continue;
    const [key, ...rest] = text.split(/\s+/);
    capabilities.set(key.toLowerCase(), rest.join(' ').toLowerCase());
  }
  return capabilities;
}

function encodeHeader(value) {
  return `=?UTF-8?B?${Buffer.from(String(value), 'utf8').toString('base64')}?=`;
}

function formatAddress(name, email) {
  return name ? `${encodeHeader(cleanHeader(name, 120))} <${cleanHeader(email, 255)}>` : cleanHeader(email, 255);
}

function wrapBase64(value) {
  const source = Buffer.from(String(value), 'utf8').toString('base64');
  return source.match(/.{1,76}/g)?.join('\r\n') || '';
}

function buildMimeMessage(config, to, subject, text, html) {
  const boundary = `----rb-${crypto.randomBytes(16).toString('hex')}`;
  const messageIdDomain = config.fromAddress.split('@')[1] || 'localhost';
  const headers = [
    `From: ${formatAddress(config.fromName, config.fromAddress)}`,
    `To: ${cleanHeader(to, 255)}`,
    `Subject: ${encodeHeader(cleanHeader(subject, 240))}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(16).toString('hex')}@${messageIdDomain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(html),
    `--${boundary}--`,
    '',
  ];
  return `${headers.join('\r\n')}\r\n${body.join('\r\n')}`;
}

export async function sendSmtpEmail(config, { to, subject, text, html }) {
  assertEmailConfig(config);
  if (!validEmail(to)) throw new Error('Alamat email tujuan tidak valid');
  let socket = await connectSocket(config.host, config.port, config.security);
  let reader = attachReader(socket);
  try {
    expectedResponse(await reader.read(), [220]);
    let capabilities = await smtpEhlo(socket, reader, config.host);
    if (config.security === 'starttls') {
      if (!capabilities.has('starttls')) throw smtpError('Server SMTP tidak mendukung STARTTLS');
      await smtpCommand(socket, reader, 'STARTTLS', [220]);
      reader.detach();
      const servername = net.isIP(config.host) ? undefined : config.host;
      socket = tls.connect({ socket, servername });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { socket.destroy(); reject(smtpError('STARTTLS timeout')); }, 20000);
        timer.unref?.();
        socket.once('secureConnect', () => { clearTimeout(timer); resolve(); });
        socket.once('error', (err) => { clearTimeout(timer); reject(smtpError(`STARTTLS gagal: ${err.message}`)); });
      });
      reader = attachReader(socket);
      capabilities = await smtpEhlo(socket, reader, config.host);
    }
    if (config.username) {
      const authMechanisms = String(capabilities.get('auth') || '').split(/\s+/).filter(Boolean);
      if (authMechanisms.includes('plain')) {
        const token = Buffer.from(`\0${config.username}\0${config.password}`).toString('base64');
        await smtpCommand(socket, reader, `AUTH PLAIN ${token}`, [235]);
      } else if (authMechanisms.includes('login')) {
        await smtpCommand(socket, reader, 'AUTH LOGIN', [334]);
        await smtpCommand(socket, reader, Buffer.from(config.username).toString('base64'), [334]);
        await smtpCommand(socket, reader, Buffer.from(config.password).toString('base64'), [235]);
      } else {
        throw smtpError('Server SMTP tidak menyediakan AUTH PLAIN atau LOGIN');
      }
    }
    await smtpCommand(socket, reader, `MAIL FROM:<${config.fromAddress}>`, [250]);
    await smtpCommand(socket, reader, `RCPT TO:<${to}>`, [250, 251]);
    await smtpCommand(socket, reader, 'DATA', [354]);
    const message = buildMimeMessage(config, to, subject, text, html).replace(/\r\n\./g, '\r\n..');
    const normalized = message.endsWith('\r\n') ? message : `${message}\r\n`;
    socket.write(`${normalized}.\r\n`);
    expectedResponse(await reader.read(), [250]);
    try { await smtpCommand(socket, reader, 'QUIT', [221]); } catch { /* abaikan */ }
    return { ok: true };
  } finally {
    reader.detach();
    socket.destroy();
  }
}

/* ------------------------------------------------------------------ */
/* Outbox dan worker                                                   */
/* ------------------------------------------------------------------ */

let workerRunning = false;

export function queueEmail({ to, subject, text, html }) {
  const info = db.prepare(`INSERT INTO email_outbox (to_email, subject, body_text, body_html, status, attempts, created_at)
    VALUES (?, ?, ?, ?, 'pending', 0, ?)`).run(cleanHeader(to, 255), cleanHeader(subject, 240), String(text || ''), String(html || ''), nowIso());
  const id = Number(info.lastInsertRowid);
  setImmediate(() => { processEmailOutbox().catch((err) => console.error('[email worker]', err.message)); });
  return id;
}

export async function deliverEmail(id) {
  const row = db.prepare('SELECT * FROM email_outbox WHERE id = ?').get(id);
  if (!row || row.status === 'sent') return;
  db.prepare("UPDATE email_outbox SET status = 'sending', attempts = attempts + 1 WHERE id = ?").run(id);
  try {
    await sendSmtpEmail(getEmailConfig(), {
      to: row.to_email,
      subject: row.subject,
      text: row.body_text,
      html: row.body_html,
    });
    db.prepare("UPDATE email_outbox SET status = 'sent', sent_at = ?, last_error = NULL WHERE id = ?").run(nowIso(), id);
  } catch (err) {
    db.prepare("UPDATE email_outbox SET status = 'failed', last_error = ? WHERE id = ?").run(String(err.message).slice(0, 1000), id);
    throw err;
  }
}

export async function processEmailOutbox() {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const rows = db.prepare("SELECT id FROM email_outbox WHERE status IN ('pending', 'failed') AND attempts < 5 ORDER BY id LIMIT 5").all();
    for (const row of rows) {
      try { await deliverEmail(row.id); } catch { /* status sudah dicatat */ }
    }
  } finally {
    workerRunning = false;
  }
}

// Pulihkan pengiriman yang terputus dan coba ulang email gagal secara periodik.
db.prepare("UPDATE email_outbox SET status = 'pending' WHERE status = 'sending'").run();
setInterval(() => {
  processEmailOutbox().catch((err) => console.error('[email worker]', err.message));
}, 15000).unref();

export function getEmailQueueStatus() {
  const counts = db.prepare('SELECT status, COUNT(*) AS n FROM email_outbox GROUP BY status').all();
  const recent = db.prepare(`SELECT id, to_email, subject, status, attempts, last_error, created_at, sent_at
    FROM email_outbox ORDER BY id DESC LIMIT 10`).all();
  return { counts, recent };
}

export async function sendTestEmail(to) {
  const config = getEmailConfig();
  assertEmailConfig(config);
  if (!validEmail(to)) throw new Error('Alamat email pengujian tidak valid');
  const subject = 'Tes notifikasi Aplikasi RB';
  const text = `Email pengujian dari ${config.fromName}. Konfigurasi SMTP berhasil.`;
  const html = emailShell('Tes notifikasi berhasil', `<p>Email pengujian dari <b>${escapeHtml(config.fromName)}</b>.</p><p>Konfigurasi SMTP berhasil.</p>`);
  await sendSmtpEmail(config, { to, subject, text, html });
  db.prepare(`INSERT INTO email_outbox (to_email, subject, body_text, body_html, status, attempts, created_at, sent_at)
    VALUES (?, ?, ?, ?, 'sent', 1, ?, ?)`).run(to, subject, text, html, nowIso(), nowIso());
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Template email                                                      */
/* ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function rupiah(value) {
  return `Rp ${Number(value || 0).toLocaleString('id-ID')}`;
}

function emailShell(title, content) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f3f6fb;font-family:Segoe UI,Arial,sans-serif;color:#182234">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6fb;padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background:#fff;border:1px solid #e3e9f2;border-radius:14px;overflow:hidden">
<tr><td style="background:#0b1f3f;color:#fff;padding:22px 28px"><div style="font-size:18px;font-weight:700">PT. RAIH BINTANG</div><div style="font-size:12px;color:#c7d0de;margin-top:4px">Pengajuan Anggaran &amp; Jurnal Regional</div></td></tr>
<tr><td style="padding:28px"><h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(title)}</h1>${content}</td></tr>
<tr><td style="padding:16px 28px;background:#f8fafc;color:#6b778c;font-size:11px;border-top:1px solid #e3e9f2">Email otomatis dari Aplikasi RB. Jangan membalas email ini.</td></tr>
</table></td></tr></table></body></html>`;
}

function submissionSummary(sub) {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;font-size:13px">
<tr><td style="padding:7px 0;color:#6b778c">No. Pengajuan</td><td style="padding:7px 0;text-align:right"><b>${escapeHtml(sub.number)}</b></td></tr>
<tr><td style="padding:7px 0;color:#6b778c">Regional</td><td style="padding:7px 0;text-align:right">${escapeHtml(sub.regional_name)}</td></tr>
<tr><td style="padding:7px 0;color:#6b778c">Pemohon</td><td style="padding:7px 0;text-align:right">${escapeHtml(sub.user_name)}</td></tr>
<tr><td style="padding:7px 0;color:#6b778c">Periode</td><td style="padding:7px 0;text-align:right">${escapeHtml(sub.period)}</td></tr>
<tr><td style="padding:7px 0;color:#6b778c">Total Kebutuhan</td><td style="padding:7px 0;text-align:right"><b>${rupiah(sub.total_amount)}</b></td></tr>
<tr><td style="padding:7px 0;color:#6b778c">Saldo Awal</td><td style="padding:7px 0;text-align:right">${rupiah(sub.saldo_awal)}</td></tr>
<tr><td style="padding:7px 0;color:#6b778c">Diajukan</td><td style="padding:7px 0;text-align:right"><b>${rupiah(sub.requested_amount)}</b></td></tr>
</table>`;
}

function actionButton(url) {
  return `<div style="text-align:center;margin:24px 0"><a href="${escapeHtml(url)}" style="display:inline-block;background:#d61f2c;color:#fff;text-decoration:none;padding:13px 24px;border-radius:9px;font-weight:700">Buka &amp; Approval Pengajuan</a></div>
<p style="font-size:12px;color:#6b778c;text-align:center;line-height:1.5">Tautan bersifat pribadi, berlaku sementara, dan hanya dapat digunakan sekali.<br>Approval tetap memerlukan tanda tangan.</p>`;
}

/* ------------------------------------------------------------------ */
/* Token approval email                                                */
/* ------------------------------------------------------------------ */

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function createApprovalToken({ submissionId, approvalId, userId, email, expiryHours }) {
  const token = newToken();
  const expires = new Date(Date.now() + expiryHours * 3600000).toISOString();
  db.prepare('DELETE FROM email_approval_tokens WHERE approval_id = ? AND user_id = ? AND used_at IS NULL').run(approvalId, userId);
  db.prepare(`INSERT INTO email_approval_tokens
    (token_hash, submission_id, approval_id, user_id, email, expires_at, used_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`).run(hashToken(token), submissionId, approvalId, userId, email, expires, nowIso());
  return { token, expires_at: expires };
}

export function getEmailApprovalToken(rawToken) {
  const token = String(rawToken || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    const err = new Error('Tautan approval tidak valid'); err.status = 400; throw err;
  }
  const row = db.prepare(`SELECT t.*, u.name AS user_name, u.username, u.email AS user_email, u.role, u.regional_id,
      u.employee_code, u.active AS user_active, r.name AS regional_name, r.code AS regional_code, r.type AS regional_type
    FROM email_approval_tokens t
    JOIN users u ON u.id = t.user_id
    LEFT JOIN regionals r ON r.id = u.regional_id
    WHERE t.token_hash = ?`).get(hashToken(token));
  if (!row) { const err = new Error('Tautan approval tidak ditemukan'); err.status = 404; throw err; }
  if (row.used_at) { const err = new Error('Tautan approval sudah digunakan'); err.status = 410; throw err; }
  if (row.expires_at <= nowIso()) { const err = new Error('Tautan approval sudah kedaluwarsa'); err.status = 410; throw err; }
  if (!row.user_active) { const err = new Error('Akun approver tidak aktif'); err.status = 403; throw err; }
  const sub = db.prepare(`SELECT s.*, r.name AS regional_name, r.code AS regional_code, u.name AS user_name, u.email AS user_email
    FROM submissions s JOIN regionals r ON r.id = s.regional_id JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(row.submission_id);
  if (!sub) { const err = new Error('Pengajuan tidak ditemukan'); err.status = 404; throw err; }
  if (sub.status !== 'submitted') { const err = new Error('Pengajuan sudah diputuskan'); err.status = 409; throw err; }
  const pending = db.prepare(`SELECT * FROM submission_approvals WHERE submission_id = ? AND status = 'pending' ORDER BY level LIMIT 1`).get(sub.id);
  if (!pending || pending.id !== row.approval_id) {
    const err = new Error('Tahap approval ini sudah selesai atau bukan tahap aktif'); err.status = 409; throw err;
  }
  const items = db.prepare('SELECT * FROM submission_items WHERE submission_id = ? ORDER BY line_no').all(sub.id);
  return {
    token_hash: row.token_hash,
    expires_at: row.expires_at,
    user: {
      id: row.user_id, name: row.user_name, username: row.username, email: row.user_email,
      role: row.role, regional_id: row.regional_id, regional_name: row.regional_name,
      regional_code: row.regional_code, regional_type: row.regional_type,
      employee_code: row.employee_code, active: row.user_active,
    },
    submission: sub,
    approval: pending,
    items,
  };
}

export function consumeEmailApprovalToken(tokenHash) {
  const result = db.prepare('UPDATE email_approval_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(nowIso(), tokenHash);
  return Number(result.changes) === 1;
}

export function invalidateApprovalTokens(approvalId) {
  db.prepare('UPDATE email_approval_tokens SET used_at = COALESCE(used_at, ?) WHERE approval_id = ?').run(nowIso(), approvalId);
}

/* ------------------------------------------------------------------ */
/* Notifikasi                                                          */
/* ------------------------------------------------------------------ */

function approvalRecipients(pending) {
  if (pending.approver_user_id) {
    return db.prepare(`SELECT id, name, email FROM users WHERE id = ? AND active = 1 AND COALESCE(email, '') <> ''`).all(pending.approver_user_id);
  }
  return db.prepare(`SELECT id, name, email FROM users WHERE role = ? AND active = 1 AND COALESCE(email, '') <> '' ORDER BY id`).all(pending.role);
}

export function notifyPendingApproval(sub, pending, config = getEmailConfig()) {
  if (!config.enabled || !config.baseUrl) return;
  const recipients = approvalRecipients(pending);
  for (const recipient of recipients) {
    const { token } = createApprovalToken({
      submissionId: sub.id,
      approvalId: pending.id,
      userId: recipient.id,
      email: recipient.email,
      expiryHours: config.expiryHours,
    });
    const url = `${config.baseUrl}/email-approval.html?token=${token}`;
    const subject = `[Persetujuan] ${sub.number} — ${pending.title}`;
    const text = `${recipient.name},\n\nPengajuan ${sub.number} dari ${sub.user_name} (${sub.regional_name}) menunggu approval Anda pada tahap "${pending.title}".\n\nTotal kebutuhan: ${rupiah(sub.total_amount)}\nDiajukan: ${rupiah(sub.requested_amount)}\n\nBuka tautan berikut untuk melihat rincian, menandatangani, dan menyetujui/menolak:\n${url}\n\nTautan berlaku ${config.expiryHours} jam dan hanya dapat digunakan sekali.`;
    const html = emailShell('Pengajuan menunggu approval Anda',
      `<p>Yth. <b>${escapeHtml(recipient.name)}</b>,</p><p>Pengajuan berikut menunggu approval pada tahap <b>${escapeHtml(pending.title)}</b>.</p>${submissionSummary(sub)}${actionButton(url)}`);
    queueEmail({ to: recipient.email, subject, text, html });
  }
}

export function notifyRequesterSubmission(sub, config = getEmailConfig()) {
  if (!config.enabled || !config.notifyRequester || !validEmail(sub.user_email)) return;
  const subject = `Pengajuan ${sub.number} berhasil diajukan`;
  const text = `Pengajuan ${sub.number} berhasil diajukan dan sedang menunggu approval.\n\nRegional: ${sub.regional_name}\nTotal kebutuhan: ${rupiah(sub.total_amount)}\nDiajukan: ${rupiah(sub.requested_amount)}`;
  const html = emailShell('Pengajuan berhasil diajukan',
    `<p>Pengajuan <b>${escapeHtml(sub.number)}</b> berhasil diajukan dan sedang menunggu approval.</p>${submissionSummary(sub)}`);
  queueEmail({ to: sub.user_email, subject, text, html });
}

export function notifyRequesterDecision(sub, decision, approval, nextPending, config = getEmailConfig()) {
  if (!config.enabled || !config.notifyRequester || !validEmail(sub.user_email)) return;
  const final = !nextPending;
  const title = decision === 'rejected'
    ? 'Pengajuan ditolak'
    : final ? 'Pengajuan disetujui' : 'Approval pengajuan diperbarui';
  const subject = `${title}: ${sub.number}`;
  const statusText = decision === 'rejected'
    ? `Pengajuan ditolak pada tahap "${approval.title}".`
    : final
      ? 'Seluruh tahap approval selesai. Pengajuan telah disetujui.'
      : `Tahap "${approval.title}" telah disetujui. Pengajuan diteruskan ke tahap "${nextPending.title}".`;
  const note = approval.note ? `<p><b>Catatan:</b><br>${escapeHtml(approval.note).replace(/\n/g, '<br>')}</p>` : '';
  const text = `${statusText}\n\nNo. Pengajuan: ${sub.number}\nRegional: ${sub.regional_name}\n${approval.note ? `Catatan: ${approval.note}\n` : ''}`;
  const html = emailShell(title, `<p>${escapeHtml(statusText)}</p>${submissionSummary(sub)}${note}`);
  queueEmail({ to: sub.user_email, subject, text, html });
}
