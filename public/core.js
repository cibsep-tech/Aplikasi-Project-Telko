/* ============================================================
   Core — state, API, helpers, login, shell, router, modal
   ============================================================ */

export const state = {
  user: null,
  accounts: [],
  regionals: [],
  periods: [],
  settings: {},
  currentPeriod: '',
  period: '',
  pendingCount: 0,
  menuKeys: [],
  menuLabels: {},
  menuDefaults: {},
  menuAdminOnly: [],
  publicRegionals: [],
  loginError: '',
  ui: {
    pengajuan: { status: 'all', q: '' },
    jurnal: { q: '', flow: '', regional_id: '' },
    rekap: { regional_id: '' },
    approvalRegion: null,
    akun: { q: '' },
    ledgerAkun: { regional_id: '', account_code: '' },
    ledgerPenerima: { regional_id: '', employee_code: '', name: '' },
    ledgerProject: { regional_id: '', project_code: '' },
    pemakaian: { regional_id: '', year: '', month: '' },
    karyawan: { q: '', category: '' },
    masterProjects: { q: '', regional_id: '' },
  },
};

let PAGE_MAP = null;
let renderSeq = 0;

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l3-4 3 3 4-6"/>',
  building: '<path d="M4 21h16M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>',
  print: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  wallet: '<path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4z"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5M12 3v12"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  money: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M15 9.5c0-1.4-1.3-2.5-3-2.5s-3 1.1-3 2.5S10.3 12 12 12s3 1.1 3 2.5-1.3 2.5-3 2.5-3-1.1-3-2.5"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  coins: '<circle cx="8" cy="8" r="5"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18M7 6h1v4M16.71 13.88l.7.71-2.82 2.82"/>',
};

export function ic(name, size = 18) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.grid}</svg>`;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const nf = new Intl.NumberFormat('id-ID');
export const fmt = (n) => nf.format(Math.round(Number(n) || 0));
export const rp = (n) => `Rp ${fmt(n)}`;
export const shortRp = (n) => {
  const v = Math.abs(Number(n) || 0);
  const sign = n < 0 ? '-' : '';
  if (v >= 1e9) return `${sign}Rp ${(v / 1e9).toFixed(1).replace('.', ',')} M`;
  if (v >= 1e6) return `${sign}Rp ${(v / 1e6).toFixed(1).replace('.', ',')} jt`;
  if (v >= 1e3) return `${sign}Rp ${(v / 1e3).toFixed(0)} rb`;
  return `${sign}Rp ${fmt(v)}`;
};
export const toNum = (v) => {
  const digits = String(v ?? '').replace(/[^\d]/g, '');
  return digits ? Number(digits) : 0;
};
export const monthLabel = (period) => {
  if (!period) return 'Semua Periode';
  const found = state.periods.find((p) => p.value === period);
  if (found) return found.label;
  const [y, m] = period.split('-');
  const names = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  return `${names[Number(m) - 1] || m} ${y}`;
};
export const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(String(d).length === 10 ? `${d}T00:00:00` : d);
  if (Number.isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
};
export const fmtDateTime = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return d;
  return `${fmtDate(d)}, ${dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
};
export const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('');
export const roleLabel = (role) => ({
  admin: 'Administrator',
  admin_reg: 'Admin Keuangan Regional',
  regional: 'PM Regional',
  finance: 'Finance Head Office',
  approver: 'Approver Head Office',
  gm_dev: 'GM Development',
  gm_ops: 'GM Operasional',
}[role] || role);
export const roleBadge = (role) => {
  const map = {
    admin: 'badge-rejected', admin_reg: 'badge-info', finance: 'badge-info',
    approver: 'badge-submitted', regional: 'badge-neutral', gm_dev: 'badge-submitted', gm_ops: 'badge-approved',
  };
  return `<span class="badge ${map[role] || 'badge-neutral'}">${esc(roleLabel(role))}</span>`;
};
export const statusMeta = (status) => ({
  draft: { label: 'Draft', cls: 'badge-draft' },
  submitted: { label: 'Menunggu Approval', cls: 'badge-submitted' },
  approved: { label: 'Disetujui', cls: 'badge-approved' },
  rejected: { label: 'Ditolak', cls: 'badge-rejected' },
}[status] || { label: status, cls: 'badge-neutral' });
export const statusBadge = (status) => {
  const m = statusMeta(status);
  return `<span class="badge ${m.cls}"><span class="dot"></span>${esc(m.label)}</span>`;
};
export const periodLabel = (p) => monthLabel(p);
export const accountLabel = (code) => {
  const a = state.accounts.find((x) => x.code === code);
  return a ? a.name : code || '-';
};

export function accountOptions(selected = '') {
  const groups = new Map();
  for (const a of state.accounts) {
    const key = a.header || a.code.split('.').slice(0, 1).join('');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  let html = `<option value="">— Pilih akun —</option>`;
  const headerName = (h) => {
    const found = state.accounts.find((a) => a.code === h);
    return found ? found.name : '';
  };
  for (const [header, list] of groups) {
    html += `<optgroup label="${esc(header)} ${esc(headerName(header))}">`;
    for (const a of list) {
      html += `<option value="${esc(a.code)}" ${a.code === selected ? 'selected' : ''}>${esc(a.code)} — ${esc(a.name)}</option>`;
    }
    html += `</optgroup>`;
  }
  return html;
}

export function accountSearchMarkup(selected = '', {
  id = '', name = '', field = '', className = '', placeholder = 'Cari kode / nama COA...',
} = {}) {
  return `<div class="account-search">
    <input type="search" class="input account-search-input" placeholder="${esc(placeholder)}" autocomplete="off" aria-label="Cari COA">
    <select class="select account-select ${esc(className)}" ${id ? `id="${esc(id)}"` : ''} ${name ? `name="${esc(name)}"` : ''} ${field ? `data-field="${esc(field)}"` : ''} data-account-select>${accountOptions(selected)}</select>
    <span class="account-search-status" hidden></span>
  </div>`;
}

export function bindAccountSearch(root = document) {
  root.querySelectorAll('.account-search').forEach((wrap) => {
    if (wrap.dataset.bound === '1') return;
    wrap.dataset.bound = '1';
    const input = wrap.querySelector('.account-search-input');
    const select = wrap.querySelector('[data-account-select]');
    const status = wrap.querySelector('.account-search-status');
    if (!input || !select) return;
    const groups = [...select.querySelectorAll('optgroup')];
    const options = [...select.querySelectorAll('option')];
    const noResult = document.createElement('option');
    noResult.value = '';
    noResult.disabled = true;
    noResult.textContent = 'COA tidak ditemukan';
    noResult.hidden = true;
    select.appendChild(noResult);
    const filter = () => {
      const q = String(input.value || '').trim().toLowerCase();
      let visible = 0;
      for (const option of options) {
        const selected = option.value === select.value;
        const placeholder = !option.value;
        const match = !q || (!placeholder && selected) || (!placeholder && option.textContent.toLowerCase().includes(q));
        option.hidden = !match;
        if (match && !placeholder) visible += 1;
      }
      for (const group of groups) {
        group.hidden = ![...group.children].some((option) => !option.hidden);
      }
      noResult.hidden = visible > 0;
      if (status) {
        status.hidden = visible > 0;
        status.textContent = 'COA tidak ditemukan. Coba kode atau nama akun lain.';
      }
    };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        select.focus();
      }
    });
    filter();
  });
}

export const emptyState = (icon, title, text, extra = '') => `
  <div class="empty">
    <div class="ic">${ic(icon, 22)}</div>
    <b>${esc(title)}</b>
    <span>${esc(text)}</span>
    ${extra ? `<div style="margin-top:14px">${extra}</div>` : ''}
  </div>`;

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

export async function api(path, options = {}) {
  const opts = { ...options };
  if (opts.body !== undefined && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  }
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.status === 401) {
    state.user = null;
    await renderLogin('Sesi Anda berakhir. Silakan login kembali.');
    throw new Error('Sesi berakhir');
  }
  if (!res.ok) throw new Error(data?.error || `Terjadi kesalahan (${res.status})`);
  return data;
}

/* ------------------------------------------------------------------ */
/* Toast & modal                                                       */
/* ------------------------------------------------------------------ */

export function toast(message, type = 'ok') {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${ic(type === 'err' ? 'alert' : 'check', 16)}<span>${esc(message)}</span>`;
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 3200);
  setTimeout(() => el.remove(), 3600);
}

function modalRoot() {
  return document.getElementById('modal-root');
}

export function closeModal() {
  modalRoot().innerHTML = '';
}

export function openModal({ title, subtitle = '', body = '', submitLabel = 'Simpan', cancelLabel = 'Batal', onSubmit = null, wide = false, hideSubmit = false, danger = false }) {
  const root = modalRoot();
  root.innerHTML = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><h3>${esc(title)}</h3>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>
          <button class="modal-close" data-close type="button">${ic('x', 16)}</button>
        </div>
        <form id="modal-form" novalidate>
          <div class="modal-body">${body}</div>
          <div class="modal-foot">
            <button type="button" class="btn btn-outline" data-close>${esc(cancelLabel)}</button>
            ${hideSubmit ? '' : `<button type="submit" class="btn ${danger ? 'btn-primary' : 'btn-navy'}" data-submit>${esc(submitLabel)}</button>`}
          </div>
        </form>
      </div>
    </div>`;
  const backdrop = root.querySelector('[data-backdrop]');
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });
  const onKey = (e) => { if (e.key === 'Escape') { closeModal(); document.removeEventListener('keydown', onKey); } };
  document.addEventListener('keydown', onKey);

  const form = root.querySelector('#modal-form');
  if (onSubmit) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = root.querySelector('[data-submit]');
      if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
      try {
        await onSubmit(form);
      } catch (err) {
        toast(err.message, 'err');
        if (btn) { btn.disabled = false; btn.textContent = submitLabel; }
      }
    });
  }
  return { root, form, close: closeModal };
}

export function confirmDialog({ title = 'Konfirmasi', message, confirmLabel = 'Ya, lanjutkan', danger = false }) {
  return new Promise((resolve) => {
    const { root, close } = openModal({
      title,
      body: `<div class="notice ${danger ? 'danger' : 'info'}">${ic('alert', 17)}<div>${esc(message)}</div></div>`,
      hideSubmit: true,
      cancelLabel: 'Batal',
    });
    const foot = root.querySelector('.modal-foot');
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = `btn ${danger ? 'btn-primary' : 'btn-navy'}`;
    yes.textContent = confirmLabel;
    yes.addEventListener('click', () => { close(); resolve(true); });
    foot.appendChild(yes);
    root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => resolve(false)));
    root.querySelector('[data-backdrop]').addEventListener('mousedown', (e) => { if (e.target === root.querySelector('[data-backdrop]')) resolve(false); });
  });
}

/* ------------------------------------------------------------------ */
/* Login                                                               */
/* ------------------------------------------------------------------ */

export async function renderLogin(error = '') {
  const app = document.getElementById('app');
  window.scrollTo(0, 0);
  if (!state.publicRegionals.length) {
    try {
      const r = await fetch('/api/public/regionals').then((x) => x.json());
      state.publicRegionals = r.regionals || [];
    } catch { state.publicRegionals = []; }
  }
  const opts = state.publicRegionals.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');

  app.innerHTML = `
  <div class="login-root">
    <div class="login-brand">
      <div>
        <div class="login-logo-card"><img src="/logo.png" alt="PT. Raih Bintang"></div>
        <div class="login-headline">
          <span class="kicker">${ic('shield', 13)} Sistem Keuangan Internal</span>
          <h1>Pengajuan Anggaran<br>& <span>Jurnal Regional</span></h1>
          <p>Kelola pengajuan anggaran tiap regional, alur persetujuan Head Office, jurnal pemakaian, dan rekap keuangan dalam satu aplikasi terpadu.</p>
          <div class="login-features">
            <div class="login-feature"><div class="ic">${ic('file', 16)}</div><div><b>Form pengajuan per regional</b><span>Sesuai format PT. Raih Bintang dengan rincian mingguan</span></div></div>
            <div class="login-feature"><div class="ic">${ic('shield', 16)}</div><div><b>Approval berjenjang</b><span>Verifikasi Finance HO hingga persetujuan Direksi</span></div></div>
            <div class="login-feature"><div class="ic">${ic('book', 16)}</div><div><b>Jurnal & rekap otomatis</b><span>Pemakaian per regional, rekap di Finance dan Administrator</span></div></div>
          </div>
        </div>
      </div>
      <div class="login-foot">© ${new Date().getFullYear()} PT. Raih Bintang — Continues Improvement. Akses terbatas untuk karyawan.</div>
    </div>
    <div class="login-panel">
      <div class="login-box">
        <div class="mobile-logo"><img src="/logo.png" alt="PT. Raih Bintang"></div>
        <h2>Masuk ke aplikasi</h2>
        <p class="lead">Pilih regional Anda, lalu masukkan kredensial yang diberikan administrator.</p>
        <form class="login-form" id="login-form">
          ${error ? `<div class="login-error">${esc(error)}</div>` : ''}
          <div class="field">
            <label for="login-region">Regional</label>
            <select class="select" id="login-region">
              <option value="">— Pilih regional —</option>
              ${opts}
            </select>
            <span class="hint">User regional hanya dapat masuk melalui regionalnya masing-masing.</span>
          </div>
          <div class="field">
            <label for="login-username">Username</label>
            <input class="input" id="login-username" autocomplete="username" placeholder="contoh: jabar" required>
          </div>
          <div class="field">
            <label for="login-password">Password</label>
            <div style="position:relative">
              <input class="input" id="login-password" type="password" autocomplete="current-password" placeholder="••••••••" required style="padding-right:42px">
              <button type="button" id="toggle-pass" class="icon-btn" style="position:absolute;right:5px;top:50%;transform:translateY(-50%)">${ic('eye', 16)}</button>
            </div>
          </div>
          <button class="btn btn-primary" type="submit" id="login-submit">${ic('lock', 15)} Masuk</button>
          <div id="login-msg"></div>
        </form>
      </div>
    </div>
  </div>`;

  const form = document.getElementById('login-form');
  document.getElementById('toggle-pass').addEventListener('click', () => {
    const inp = document.getElementById('login-password');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('login-submit');
    const msg = document.getElementById('login-msg');
    btn.disabled = true;
    btn.innerHTML = 'Memproses...';
    msg.innerHTML = '';
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: {
          username: document.getElementById('login-username').value,
          password: document.getElementById('login-password').value,
          region_id: document.getElementById('login-region').value || null,
        },
      });
      state.user = res.user;
      await loadMeta();
      location.hash = '#/dashboard';
      if (location.hash === '#/dashboard') await render();
    } catch (err) {
      msg.innerHTML = `<div class="login-error">${esc(err.message)}</div>`;
      btn.disabled = false;
      btn.innerHTML = `${ic('lock', 15)} Masuk`;
    }
  });
}

/* ------------------------------------------------------------------ */
/* Meta / boot                                                         */
/* ------------------------------------------------------------------ */

export async function loadMeta() {
  const meta = await api('/api/meta');
  state.user = meta.user;
  state.accounts = meta.accounts || [];
  state.regionals = meta.regionals || [];
  state.periods = meta.periods || [];
  state.settings = meta.settings || {};
  state.currentPeriod = meta.current_period;
  state.menuKeys = meta.menu_keys || [];
  state.menuLabels = meta.menu_labels || {};
  state.menuDefaults = meta.menu_defaults || {};
  state.menuAdminOnly = meta.menu_admin_only || [];
  if (!state.period) state.period = meta.current_period;
  state.ui.pengajuan.period = '';
  await loadPendingCount();
}

export async function loadPendingCount() {
  if (!state.user) return;
  if (!['admin', 'finance', 'approver', 'regional', 'gm_dev', 'gm_ops'].includes(state.user.role)) return;
  try {
    const r = await api('/api/approvals/pending');
    state.pendingCount = r.approvals.length;
  } catch { state.pendingCount = 0; }
}

export async function start(pages) {
  PAGE_MAP = pages;
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  try {
    const me = await fetch('/api/auth/me').then((r) => r.json());
    if (me.user) {
      state.user = me.user;
      await loadMeta();
    }
  } catch { /* ignore */ }
  window.addEventListener('hashchange', () => { render(); });
  await render();
}

/* ------------------------------------------------------------------ */
/* Router & shell                                                      */
/* ------------------------------------------------------------------ */

export function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length) return { name: 'dashboard' };
  if (parts[0] === 'pengajuan') {
    if (parts[1] === 'baru') return { name: 'pengajuan-baru' };
    if (parts[1]) return { name: 'pengajuan-detail', id: Number(parts[1]) };
    return { name: 'pengajuan' };
  }
  if (parts[0] === 'master') {
    if (parts[1] === 'regional') return { name: 'master-regional' };
    if (parts[1] === 'project') return { name: 'master-project' };
    if (parts[1] === 'pengguna') return { name: 'master-pengguna' };
    if (parts[1] === 'approval') return { name: 'master-approval' };
  }
  return { name: parts[0] };
}

export function hasMenu(key) {
  if (!state.user) return false;
  if (state.user.role === 'admin') return true;
  return state.menuKeys.includes(key);
}

function guard(route) {
  if (!state.user) return route;
  const r = state.user.role;
  const adminOnly = state.menuAdminOnly.length
    ? state.menuAdminOnly
    : ['master-regional', 'master-pengguna', 'master-approval', 'pengaturan', 'import-jurnal', 'kosongkan-jurnal', 'kosongkan-pengajuan', 'backup-restore'];
  if (adminOnly.includes(route.name) && r !== 'admin') return { name: 'dashboard' };
  const menuKey = route.name === 'pengajuan-detail' ? 'pengajuan' : route.name;
  if (menuKey !== 'dashboard' && PAGE_MAP && PAGE_MAP[route.name] && !hasMenu(menuKey)) return { name: 'dashboard' };
  return route;
}

let routeKey = null;

export async function render() {
  const seq = ++renderSeq;
  if (!state.user) return renderLogin(state.loginError);
  const rawRoute = parseRoute();
  const route = guard(rawRoute);
  if (route.name !== rawRoute.name) {
    const target = `#/${route.name === 'dashboard' ? 'dashboard' : route.name}`;
    if (location.hash !== target) history.replaceState(null, '', target);
  }
  const nextKey = `${route.name}:${route.id || ''}`;
  if (nextKey !== routeKey) {
    routeKey = nextKey;
    window.scrollTo(0, 0);
  }
  const page = PAGE_MAP[route.name] || PAGE_MAP.dashboard;
  try {
    await page(route);
    if (seq !== renderSeq) return;
  } catch (err) {
    if (err.message === 'Sesi berakhir') return;
    console.error(err);
    document.getElementById('app').innerHTML = shell(
      route.name, 'Terjadi Kesalahan', 'Error',
      `<div class="card card-pad"><div class="notice danger"><div><b>Gagal memuat halaman.</b><div style="margin-top:4px">${esc(err.message)}</div></div></div>
       <div style="margin-top:16px"><button class="btn btn-navy" onclick="location.reload()">Muat Ulang</button></div></div>`,
      {}
    );
    bindShell();
  }
}

function navItems() {
  const items = [];
  const item = (key, label, icon, href, count = 0) => ({ key, label, icon, href, count });
  items.push({ group: 'Utama' });
  items.push(item('dashboard', 'Dashboard', 'grid', '#/dashboard'));
  items.push({ group: 'Pengajuan Anggaran' });
  items.push(item('pengajuan', 'Daftar Pengajuan', 'file', '#/pengajuan'));
  items.push(item('pengajuan-baru', 'Buat Pengajuan', 'plus', '#/pengajuan/baru'));
  items.push(item('persetujuan', 'Persetujuan', 'check', '#/persetujuan', state.pendingCount));
  items.push({ group: 'Keuangan' });
  items.push(item('jurnal', 'Jurnal Pemakaian', 'book', '#/jurnal'));
  items.push(item('buku-besar-akun', 'Buku Besar Akun', 'activity', '#/buku-besar-akun'));
  items.push(item('buku-besar-penerima', 'Buku Besar Penerima', 'users', '#/buku-besar-penerima'));
  items.push(item('buku-besar-project', 'Buku Besar Project', 'target', '#/buku-besar-project'));
  items.push(item('rincian-pemakaian', 'Rincian Pemakaian', 'chart', '#/rincian-pemakaian'));
  items.push(item('rekap', 'Rekap Jurnal', 'chart', '#/rekap'));
  items.push({ group: 'Master Data' });
  items.push(item('master-regional', 'Regional', 'building', '#/master/regional'));
  items.push(item('master-project', 'Daftar Proyek', 'target', '#/master/project'));
  items.push(item('master-pengguna', 'Pengguna & Akses', 'users', '#/master/pengguna'));
  items.push(item('master-approval', 'Alur Approval', 'shield', '#/master/approval'));
  items.push(item('import-jurnal', 'Import Jurnal Excel', 'download', '#/import-jurnal'));
  items.push(item('kosongkan-jurnal', 'Kosongkan Jurnal', 'trash', '#/kosongkan-jurnal'));
  items.push(item('kosongkan-pengajuan', 'Kosongkan Pengajuan', 'trash', '#/kosongkan-pengajuan'));
  items.push(item('backup-restore', 'Backup & Restore Data', 'download', '#/backup-restore'));
  items.push({ group: 'Referensi' });
  items.push(item('akun', 'Akun & COA', 'activity', '#/akun'));
  items.push(item('karyawan', 'Daftar Karyawan', 'users', '#/karyawan'));
  items.push(item('pengaturan', 'Pengaturan', 'settings', '#/pengaturan'));
  items.push(item('profil', 'Profil Saya', 'user', '#/profil'));
  const filtered = [];
  for (const it of items) {
    if (it.group) { filtered.push(it); continue; }
    if (it.key === 'profil' || hasMenu(it.key)) filtered.push(it);
  }
  return filtered.filter((it, i) => !it.group || (filtered[i + 1] && !filtered[i + 1].group));
}

export function shell(active, title, crumb, body, { period = false } = {}) {
  const u = state.user;
  const nav = navItems().map((it) => {
    if (it.group) return `<div class="nav-label">${esc(it.group)}</div>`;
    const isActive = active === it.key || (active === 'pengajuan-detail' && it.key === 'pengajuan');
    return `<a class="nav-item ${isActive ? 'active' : ''}" href="${it.href}">
      ${ic(it.icon, 17)}<span>${esc(it.label)}</span>
      ${it.count ? `<span class="count">${it.count}</span>` : ''}
    </a>`;
  }).join('');

  const periodOptions = state.periods.map((p) => `<option value="${p.value}" ${p.value === state.period ? 'selected' : ''}>${esc(p.label)}</option>`).join('');

  return `
  <div class="shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand-box">
        <div class="brand-card"><img src="/logo.png" alt="PT. Raih Bintang"></div>
        <div class="brand-sub">Pengajuan & Jurnal Regional</div>
      </div>
      <nav class="side-nav">${nav}</nav>
      <div class="side-user">
        <div class="avatar">${esc(initials(u.name))}</div>
        <div class="meta"><b>${esc(u.name)}</b><span>${esc(roleLabel(u.role))}${u.regional_code ? ` · ${esc(u.regional_code)}` : ''}</span></div>
        <button class="logout" id="btn-logout" title="Keluar">${ic('logout', 16)}</button>
      </div>
    </aside>
    <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
    <div class="main">
      <header class="topbar">
        <button class="hamburger" id="btn-menu">${ic('menu', 18)}</button>
        <div class="tb-title">
          <div class="page-crumb">${esc(crumb || '')}</div>
          <div class="page-title">${esc(title || '')}</div>
        </div>
        <div class="spacer"></div>
        ${period ? `<div class="period-pick"><label class="small muted">Periode</label><select id="top-period">${periodOptions}</select></div>` : ''}
        <div class="user-mini" id="btn-user" title="Ubah password">
          <div class="avatar soft">${esc(initials(u.name))}</div>
          <div class="who"><b>${esc(u.name.split(' ')[0])}</b><span>${esc(u.regional_name || '')}</span></div>
        </div>
      </header>
      <main class="content">${body}</main>
    </div>
  </div>`;
}

export function renderPage(active, title, crumb, body, opts = {}) {
  document.getElementById('app').innerHTML = shell(active, title, crumb, body, opts);
  bindShell();
}

export function bindShell() {
  const menu = document.getElementById('btn-menu');
  if (menu) {
    const sidebar = document.getElementById('sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    const closeMenu = () => {
      sidebar.classList.remove('open');
      document.body.classList.remove('menu-open');
    };
    menu.addEventListener('click', () => {
      const open = sidebar.classList.toggle('open');
      document.body.classList.toggle('menu-open', open);
    });
    backdrop?.addEventListener('click', closeMenu);
    document.querySelectorAll('.nav-item').forEach((a) => a.addEventListener('click', closeMenu));
  }
  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    state.user = null;
    state.loginError = '';
    location.hash = '';
    renderLogin();
  });
  const per = document.getElementById('top-period');
  if (per) {
    per.addEventListener('change', () => {
      state.period = per.value;
      render();
    });
  }
  document.getElementById('btn-user')?.addEventListener('click', openPasswordModal);
}

export function openPasswordModal() {
  openModal({
    title: 'Ubah Password',
    subtitle: `Akun ${state.user.username}`,
    submitLabel: 'Perbarui Password',
    body: `
      <div class="form-grid">
        <div class="field"><label>Password saat ini</label><input class="input" name="current_password" type="password" required></div>
        <div class="field"><label>Password baru</label><input class="input" name="new_password" type="password" minlength="6" required><span class="hint">Minimal 6 karakter.</span></div>
        <div class="field"><label>Ulangi password baru</label><input class="input" name="confirm_password" type="password" minlength="6" required></div>
      </div>`,
    onSubmit: async (form) => {
      const fd = new FormData(form);
      if (fd.get('new_password') !== fd.get('confirm_password')) throw new Error('Konfirmasi password tidak sama');
      await api('/api/auth/password', {
        method: 'POST',
        body: { current_password: fd.get('current_password'), new_password: fd.get('new_password') },
      });
      closeModal();
      toast('Password berhasil diperbarui');
    },
  });
}

/* ------------------------------------------------------------------ */
/* Charts                                                              */
/* ------------------------------------------------------------------ */

export function hbars(rows, { labelKey = 'name', valueKey = 'realisasi', maxKey = 'anggaran', formatter = shortRp, color = '' } = {}) {
  if (!rows.length) return emptyState('chart', 'Belum ada data', 'Data akan tampil setelah ada transaksi.');
  const globalMax = Math.max(...rows.map((r) => Number(r[maxKey]) || Number(r[valueKey]) || 0), 1);
  return `<div class="chart-wrap">${rows.map((r) => {
    const v = Number(r[valueKey]) || 0;
    const base = Number(r[maxKey]) || globalMax;
    const pct = Math.min(100, (v / base) * 100);
    const ratio = base ? Math.round((v / base) * 100) : 0;
    return `<div class="hbar-row">
      <div class="hbar-label" title="${esc(r[labelKey])}">${esc(r[labelKey])}</div>
      <div class="hbar-track"><div class="hbar-fill ${color}" style="width:${pct}%"></div></div>
      <div class="hbar-val" title="${fmt(v)} dari ${fmt(base)} (${ratio}%)">${esc(formatter(v))}</div>
    </div>`;
  }).join('')}</div>`;
}

export function trendChart(points, { aKey = 'anggaran', bKey = 'realisasi', aLabel = 'Anggaran', bLabel = 'Realisasi' } = {}) {
  if (!points.length) return '';
  const max = Math.max(...points.flatMap((p) => [Number(p[aKey]) || 0, Number(p[bKey]) || 0]), 1);
  return `<div class="vchart">${points.map((p) => {
    const a = Math.max(0, ((Number(p[aKey]) || 0) / max) * 100);
    const b = Math.max(0, ((Number(p[bKey]) || 0) / max) * 100);
    return `
    <div class="col">
      <div class="bars">
        <div class="bar alt" style="height:${a ? Math.max(2, a) : 0}%" title="${esc(aLabel)}: ${rp(p[aKey])}"></div>
        <div class="bar" style="height:${b ? Math.max(2, b) : 0}%" title="${esc(bLabel)}: ${rp(p[bKey])}"></div>
      </div>
      <div class="lbl">${esc(p.label)}</div>
    </div>`;
  }).join('')}</div>
  <div class="legend"><span><span class="sw" style="background:#d9e2f5"></span>${esc(aLabel)}</span><span><span class="sw" style="background:var(--blue)"></span>${esc(bLabel)}</span></div>`;
}

/* ------------------------------------------------------------------ */
/* Print                                                               */
/* ------------------------------------------------------------------ */

export function printSubmission(data) {
  const { submission: s, items, approvals } = data;
  const area = document.getElementById('print-area');
  const region = s.regional_name || '';
  const total = Number(s.total_amount) || 0;
  const saldo = Number(s.saldo_awal) || 0;
  const requested = Math.max(0, total - saldo);
  const approved = Number(s.approved_amount) || 0;
  const apprs = approvals || [];
  const byRole = (role) => apprs.find((a) => a.role === role);
  const signNip = (a) => a?.approver_employee_code || a?.user_employee_code || '';
  const signImage = (a) => a?.status === 'approved' && a?.signature_data
    ? `<img src="${esc(a.signature_data)}" alt="Tanda tangan ${esc(a.approver_name || a.user_name || 'approver')}" style="max-width:100%;max-height:58px;object-fit:contain">`
    : '';
  const signStatus = (a) => {
    if (!a) return '';
    if (a.status === 'approved') return `Disetujui${a.acted_at ? ` ${fmtDate(a.acted_at)}` : ''}`;
    if (a.status === 'rejected') return `Ditolak${a.acted_at ? ` ${fmtDate(a.acted_at)}` : ''}`;
    return 'Menunggu';
  };
  const st = statusMeta(s.status).label;
  const rows = items.map((it, i) => `
    <tr>
      <td class="center">${i + 1}</td>
      <td>${esc(it.uraian)}</td>
      <td>${esc(it.account_code || '')}</td>
      <td>${esc(it.keterangan || '')}</td>
      <td class="num">${it.week1 ? fmt(it.week1) : ''}</td>
      <td class="num">${it.week2 ? fmt(it.week2) : ''}</td>
      <td class="num">${it.week3 ? fmt(it.week3) : ''}</td>
      <td class="num">${it.week4 ? fmt(it.week4) : ''}</td>
      <td class="num">${fmt(it.week1 + it.week2 + it.week3 + it.week4)}</td>
    </tr>`).join('');

  area.innerHTML = `
    <div class="p-head">
      <img src="/logo.png" alt="Raih Bintang">
      <div class="p-company">
        <b style="font-size:11px">${esc(state.settings.company_name || 'PT. RAIH BINTANG')}</b><br>
        ${esc(state.settings.address || '')}<br>
        ${esc(state.settings.tagline || 'CONTINUES IMPROVEMENT')}
      </div>
    </div>
    <h1>PENGAJUAN ANGGARAN REGIONAL</h1>
    <div class="p-sub">No. ${esc(s.number)} — Status: ${esc(st)}</div>
    <div class="p-meta">
      <div>Bulan<b>${esc(monthLabel(s.period))}</b></div>
      <div>Regional<b>${esc(region)}</b></div>
      <div>User<b>${esc(s.user_name || '')}</b></div>
      <div>Tanggal Cetak<b>${fmtDate(new Date().toISOString().slice(0, 10))}</b></div>
    </div>
    <table>
      <thead><tr>
        <th style="width:34px">No.</th><th>Uraian</th><th style="width:66px">No. Akun</th><th style="width:120px">Nama Proyek</th>
        <th style="width:62px">Week 1</th><th style="width:62px">Week 2</th><th style="width:62px">Week 3</th><th style="width:62px">Week 4</th><th style="width:74px">Jumlah</th>
      </tr></thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr><td colspan="8" style="text-align:right">SALDO AWAL / SISA</td><td class="num">${fmt(saldo)}</td></tr>
        <tr><td colspan="8" style="text-align:right">ESTIMASI KEBUTUHAN (DIAJUKAN)</td><td class="num">${fmt(requested)}</td></tr>
        <tr><td colspan="8" style="text-align:right">NILAI PENGAJUAN YANG DIPENUHI</td><td class="num">${s.status === 'approved' || s.approved_amount_set || approved > 0 ? fmt(approved) : '-'}</td></tr>
        ${[1, 2, 3, 4].map((week) => `<tr><td colspan="8" style="text-align:right;padding-left:24px">Minggu ke-${week}</td><td class="num">${s[`approved_week${week}`] == null ? '-' : fmt(s[`approved_week${week}`])}</td></tr>`).join('')}
        <tr><td colspan="8" style="text-align:right">SELISIH / SALDO AKHIR</td><td class="num">${s.status === 'approved' ? fmt(approved - requested) : '-'}</td></tr>
      </tfoot>
    </table>
    ${s.note ? `<div style="margin-top:8px;font-size:9px"><b>Catatan:</b> ${esc(s.note)}</div>` : ''}
    ${(approvals || []).length ? `<div style="margin-top:8px;font-size:8.5px">${approvals.map((a) => `${esc(a.title)}: <b>${esc(a.status)}</b>${a.note ? ` — ${esc(a.note)}` : ''}`).join(' &nbsp;|&nbsp; ')}</div>` : ''}
    <div class="p-sign">
      <div><div>DIBUAT OLEH<br><span style="font-weight:400">Admin Keuangan Regional</span></div><div class="space"></div><div class="name">${esc(s.user_name || '')}</div>${s.user_employee_code ? `<div style="font-size:8px">NIP ${esc(s.user_employee_code)}</div>` : ''}<div style="font-size:8px">${esc(s.submitted_at ? `Diajukan ${fmtDate(s.submitted_at)}` : 'Draft')}</div></div>
      <div><div>DIPERIKSA OLEH<br><span style="font-weight:400">PM Regional</span></div><div class="space">${signImage(byRole('regional'))}</div><div class="name">${esc(byRole('regional')?.approver_name || '..............................')}</div>${signNip(byRole('regional')) ? `<div style="font-size:8px">NIP ${esc(signNip(byRole('regional')))}</div>` : ''}<div style="font-size:8px">${esc(signStatus(byRole('regional')))}</div></div>
      <div><div>DIKETAHUI OLEH<br><span style="font-weight:400">GM Development</span></div><div class="space">${signImage(byRole('gm_dev'))}</div><div class="name">${esc(byRole('gm_dev')?.approver_name || '..............................')}</div>${signNip(byRole('gm_dev')) ? `<div style="font-size:8px">NIP ${esc(signNip(byRole('gm_dev')))}</div>` : ''}<div style="font-size:8px">${esc(signStatus(byRole('gm_dev')))}</div></div>
      <div><div>DISETUJUI OLEH<br><span style="font-weight:400">GM Operasional</span></div><div class="space">${signImage(byRole('gm_ops'))}</div><div class="name">${esc(byRole('gm_ops')?.approver_name || '..............................')}</div>${signNip(byRole('gm_ops')) ? `<div style="font-size:8px">NIP ${esc(signNip(byRole('gm_ops')))}</div>` : ''}<div style="font-size:8px">${esc(signStatus(byRole('gm_ops')))}</div></div>
    </div>
    <div class="p-foot"><span>Dicetak dari Aplikasi Pengajuan Anggaran & Jurnal Regional</span><span>${esc(s.number)}</span></div>`;
  window.print();
}

/* ------------------------------------------------------------------ */
/* Page head helper                                                    */
/* ------------------------------------------------------------------ */

export function pageHead(title, subtitle, actions = '') {
  return `<div class="page-head"><div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div><div class="actions">${actions}</div></div>`;
}

export function kpiCard({ label, value, sub = '', tone = '', icon = 'money', small = false }) {
  return `<div class="kpi ${tone}">
    <div class="kpi-top"><span class="kpi-label">${esc(label)}</span><span class="kpi-ic">${ic(icon, 17)}</span></div>
    <div class="kpi-value ${small ? 'sm' : ''}">${esc(value)}</div>
    ${sub ? `<div class="kpi-sub">${sub}</div>` : ''}
  </div>`;
}
