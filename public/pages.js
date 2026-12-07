/* ============================================================
   Pages — dashboard, pengajuan, persetujuan, jurnal, rekap, master
   ============================================================ */
import {
  state, api, ic, esc, fmt, rp, shortRp, toNum, monthLabel, fmtDate, fmtDateTime,
  roleLabel, roleBadge, statusBadge, statusMeta, accountLabel, accountOptions, accountSearchMarkup, bindAccountSearch,
  emptyState, toast, openModal, closeModal, confirmDialog, hbars, trendChart,
  printSubmission, pageHead, kpiCard, renderPage, render, loadPendingCount,
} from './core.js';

const qs = (sel, root = document) => root.querySelector(sel);
const hasFulfilledAmount = (s) => Boolean(s && (s.approved_amount_set || Number(s.approved_amount) > 0));
const fulfilledAmountText = (s) => hasFulfilledAmount(s) ? rp(s.approved_amount) : 'Belum diisi';
const remainingRequestedAmount = (s) => (Number(s?.requested_amount) || 0) - (Number(s?.approved_amount) || 0);

const signaturePadMarkup = (id) => `
  <div class="signature-pad-wrap">
    <canvas id="${id}" class="signature-pad" width="640" height="180" aria-label="Area gambar tanda tangan"></canvas>
    <div class="signature-pad-foot">
      <span class="small muted" data-signature-status>Gunakan mouse atau sentuhan untuk menandatangani.</span>
      <button class="btn btn-sm btn-outline" type="button" data-signature-clear>Hapus Tanda Tangan</button>
    </div>
  </div>`;

function resetSignaturePad(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  canvas.dataset.drawn = '0';
  const status = canvas.closest('.signature-pad-wrap')?.querySelector('[data-signature-status]');
  if (status) status.textContent = 'Gunakan mouse atau sentuhan untuk menandatangani.';
}

function loadSignatureIntoPad(canvas, signatureData) {
  if (!canvas || !signatureData) return;
  const image = new Image();
  image.onload = () => {
    const ctx = canvas.getContext('2d');
    resetSignaturePad(canvas);
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    canvas.dataset.drawn = '1';
    const status = canvas.closest('.signature-pad-wrap')?.querySelector('[data-signature-status]');
    if (status) status.textContent = 'Tanda tangan Profile siap digunakan.';
  };
  image.src = signatureData;
}

function bindSignaturePad(canvas) {
  if (!canvas || canvas.dataset.bound) return;
  canvas.dataset.bound = '1';
  resetSignaturePad(canvas);
  let drawing = false;
  let lastPoint = null;
  const point = (event) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (canvas.width / rect.width),
      y: (event.clientY - rect.top) * (canvas.height / rect.height),
    };
  };
  const start = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    canvas.setPointerCapture?.(event.pointerId);
    drawing = true;
    lastPoint = point(event);
    const ctx = canvas.getContext('2d');
    ctx.beginPath();
    ctx.arc(lastPoint.x, lastPoint.y, 1.4, 0, Math.PI * 2);
    ctx.fillStyle = '#111827';
    ctx.fill();
    canvas.dataset.drawn = '1';
    const status = canvas.closest('.signature-pad-wrap')?.querySelector('[data-signature-status]');
    if (status) status.textContent = 'Tanda tangan siap disimpan.';
  };
  const move = (event) => {
    if (!drawing) return;
    event.preventDefault();
    const next = point(event);
    const ctx = canvas.getContext('2d');
    ctx.beginPath();
    ctx.moveTo(lastPoint.x, lastPoint.y);
    ctx.lineTo(next.x, next.y);
    ctx.stroke();
    lastPoint = next;
  };
  const stop = (event) => {
    if (!drawing) return;
    drawing = false;
    lastPoint = null;
    if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };
  canvas.addEventListener('pointerdown', start);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  canvas.closest('.signature-pad-wrap')?.querySelector('[data-signature-clear]')?.addEventListener('click', () => resetSignaturePad(canvas));
}

function signatureDataFromCanvas(canvas) {
  if (!canvas || canvas.dataset.drawn !== '1') throw new Error('Tanda tangan approver wajib diisi');
  return canvas.toDataURL('image/png');
}

/* ================================================================== */
/* Profil Saya                                                        */
export async function pageProfil() {
  const u = state.user || {};
  const body = `
    ${pageHead('Profil Saya', 'Kelola data akun dan tanda tangan untuk approval', '')}
    <div class="grid grid-2">
      <div class="card card-pad">
        <div class="section-title">Informasi Pengguna &amp; Rekening</div>
        <div class="stat-strip" style="gap:18px;margin-top:12px">
          <div class="item"><div class="l">Nama</div><div class="v" style="font-size:14px">${esc(u.name || '')}</div></div>
          <div class="item"><div class="l">Username</div><div class="v" style="font-size:14px">${esc(u.username || '')}</div></div>
          <div class="item"><div class="l">Jabatan</div><div class="v" style="font-size:14px">${esc(u.title || roleLabel(u.role))}</div></div>
        </div>
        <div class="form-grid" style="margin-top:16px">
          <div class="field"><label>Email</label><input class="input" id="profile-email" type="email" value="${esc(u.email || '')}" placeholder="nama@perusahaan.com" autocomplete="email"></div>
          <div class="field"><label>No. HP</label><input class="input" id="profile-phone" type="tel" value="${esc(u.phone_number || '')}" placeholder="08xxxxxxxxxx" autocomplete="tel"></div>
          <div class="field"><label>No. Rekening</label><input class="input" id="profile-bank-account" value="${esc(u.bank_account_number || '')}" placeholder="Nomor rekening" inputmode="numeric" autocomplete="off"></div>
          <div class="field"><label>Nama Bank</label><input class="input" id="profile-bank-name" value="${esc(u.bank_name || '')}" placeholder="Contoh: BCA / Mandiri / BRI" autocomplete="off"></div>
        </div>
        <div class="form-actions"><button class="btn btn-primary" type="button" id="save-profile-data">${ic('check', 15)} Simpan Data Profil</button></div>
        <div class="divider"></div>
        <div class="small muted">Email, nomor HP, rekening, dan bank disimpan pada akun Anda.</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Tanda Tangan Profil</h3><div class="sub">Simpan untuk digunakan ulang pada approval</div></div></div>
        <div class="card-body">
          ${signaturePadMarkup('profile-signature')}
          <div class="field" style="margin-top:12px"><label>Atau upload foto tanda tangan</label><input class="input" id="profile-signature-file" type="file" accept="image/png,image/jpeg,image/webp"></div>
          <div class="form-actions"><button class="btn btn-primary" type="button" id="save-profile-signature">${ic('check', 15)} Simpan Tanda Tangan</button><button class="btn btn-outline" type="button" id="clear-profile-signature">Hapus</button></div>
        </div>
      </div>
    </div>`;
  renderPage('profil', 'Profil Saya', 'Akun', body, { period: false });
  const canvas = qs('#profile-signature');
  bindSignaturePad(canvas);
  const loadImage = (data) => new Promise((resolve, reject) => {
    if (!data || !canvas) return resolve();
    const img = new Image();
    img.onload = () => { resetSignaturePad(canvas); const ctx = canvas.getContext('2d'); const scale = Math.min(canvas.width / img.width, canvas.height / img.height); const w = img.width * scale; const h = img.height * scale; ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h); canvas.dataset.drawn = '1'; resolve(); };
    img.onerror = reject;
    img.src = data;
  });
  await loadImage(u.signature_data).catch(() => {});
  qs('#profile-signature-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadImage(reader.result).catch(() => toast('Foto tanda tangan tidak dapat dibaca', 'err'));
    reader.readAsDataURL(file);
  });
  qs('#clear-profile-signature')?.addEventListener('click', () => resetSignaturePad(canvas));
  qs('#save-profile-data')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const result = await api('/api/auth/profile', {
        method: 'PUT',
        body: {
          email: qs('#profile-email')?.value || '',
          phone_number: qs('#profile-phone')?.value || '',
          bank_account_number: qs('#profile-bank-account')?.value || '',
          bank_name: qs('#profile-bank-name')?.value || '',
        },
      });
      state.user = { ...state.user, ...result };
      toast('Data profil berhasil disimpan');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });
  qs('#save-profile-signature')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const signature = canvas?.dataset.drawn === '1' ? canvas.toDataURL('image/png') : '';
      const result = await api('/api/auth/signature', { method: 'PUT', body: { signature_data: signature } });
      state.user = { ...state.user, signature_data: result.signature_data || null };
      toast(signature ? 'Tanda tangan profil disimpan' : 'Tanda tangan profil dihapus');
      await pageProfil();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
  });
}

/* Dashboard                                                          */
/* ================================================================== */
export async function pageDashboard() {
  const period = state.period || state.currentPeriod;
  const d = await api(`/api/dashboard?period=${encodeURIComponent(period)}`);
  const u = state.user;
  const isReg = d.scope === 'regional';
  const canCreate = ['admin', 'admin_reg'].includes(u.role);

  const kpis = isReg
    ? [
      kpiCard({ label: 'Dana Disetujui', value: rp(d.stats.approved), sub: `${fmt(d.stats.count)} pengajuan periode ini`, tone: 'accent', icon: 'wallet' }),
      kpiCard({ label: 'Realisasi Pemakaian', value: rp(d.stats.realisasi), sub: `${fmt(d.stats.journal_count)} transaksi jurnal`, tone: 'blue', icon: 'book' }),
      kpiCard({ label: 'Menunggu Approval', value: fmt(d.stats.pending_approval), sub: 'pengajuan di alur persetujuan', tone: 'amber', icon: 'clock' }),
      kpiCard({ label: 'Saldo Kas Regional', value: rp(d.stats.balance), sub: 'akumulasi penerimaan − pemakaian', tone: 'green', icon: 'coins' }),
    ]
    : [
      kpiCard({ label: 'Dana Disetujui', value: rp(d.stats.approved), sub: `${fmt(d.stats.count)} pengajuan periode ini`, tone: 'accent', icon: 'wallet' }),
      kpiCard({ label: 'Realisasi Pemakaian', value: rp(d.stats.realisasi), sub: `${fmt(d.stats.journal_count)} transaksi jurnal`, tone: 'blue', icon: 'book' }),
      kpiCard({ label: 'Menunggu Persetujuan', value: fmt(d.stats.pending), sub: 'perlu keputusan approver', tone: 'amber', icon: 'clock' }),
      kpiCard({ label: 'Saldo Kas', value: rp(d.stats.balance), sub: 'akumulasi seluruh regional', tone: 'green', icon: 'coins' }),
    ];

  const chart = isReg
    ? `<div class="card">
        <div class="card-head"><div><h3>Tren 6 Bulan</h3><div class="sub">Anggaran disetujui vs realisasi pemakaian</div></div></div>
        <div class="card-body">${trendChart(d.trend, { aKey: 'anggaran', bKey: 'realisasi' })}</div>
      </div>`
    : `<div class="card">
        <div class="card-head"><div><h3>Penyerapan Anggaran per Regional</h3><div class="sub">Pemakaian jurnal ${esc(monthLabel(period))} · batang = % dari anggaran disetujui</div></div>
          <a class="btn btn-sm btn-outline" href="#/rekap">Rekap lengkap ${ic('arrow', 14)}</a></div>
        <div class="card-body">${hbars(d.byRegion, { valueKey: 'realisasi', maxKey: 'anggaran' })}</div>
      </div>`;

  const side = isReg
    ? `<div class="card">
        <div class="card-head"><div><h3>Aksi Cepat</h3><div class="sub">Operasional regional</div></div></div>
        <div class="card-body stack">
          ${canCreate
    ? `<a class="btn btn-primary" href="#/pengajuan/baru">${ic('plus', 15)} Buat Pengajuan Anggaran</a>`
    : `<a class="btn btn-primary" href="#/persetujuan">${ic('check', 15)} Persetujuan Pengajuan</a>`}
          <a class="btn btn-outline" href="#/jurnal">${ic('book', 15)} Catat Jurnal Pemakaian</a>
          <a class="btn btn-outline" href="#/pengajuan">${ic('file', 15)} Daftar Pengajuan</a>
          <div class="divider"></div>
          <div class="small muted">Regional: <b>${esc(u.regional_name || '')}</b><br>Kode: ${esc(u.regional_code || '')}</div>
        </div>
      </div>`
    : `<div class="card">
        <div class="card-head"><div><h3>Menunggu Persetujuan</h3><div class="sub">${d.pending.length} pengajuan di tahap Anda</div></div>
          <a class="btn btn-sm btn-outline" href="#/persetujuan">Lihat semua</a></div>
        <div class="card-body" style="padding:8px 0">
          ${d.pending.length ? d.pending.map((p) => `
            <a href="#/pengajuan/${p.submission_id}" style="display:flex;gap:11px;padding:11px 20px;border-bottom:1px solid #f0f3f8;color:inherit;text-decoration:none">
              <div class="avatar soft" style="width:34px;height:34px;font-size:11px">${esc((p.user_name || '?').split(' ').map((w) => w[0]).slice(0, 2).join(''))}</div>
              <div style="flex:1;min-width:0">
                <div class="flex-between"><b style="font-size:12.5px">${esc(p.number)}</b><span class="small strong">${rp(p.requested_amount)}</span></div>
                <div class="small muted" style="margin-top:2px">${esc(p.regional_name)} · ${esc(p.user_name)}</div>
                <div class="small" style="color:var(--amber);margin-top:2px">${esc(p.step_title)}</div>
              </div>
            </a>`).join('') : emptyState('check', 'Tidak ada antrian', 'Semua pengajuan sudah diproses.')}
        </div>
      </div>`;

  const recentRows = (isReg ? d.recent : d.recent).map((s) => `
    <tr class="clickable" data-href="#/pengajuan/${s.id}">
      <td><div class="cell-main">${esc(s.number)}</div><div class="cell-sub">${esc(monthLabel(s.period))}</div></td>
      ${isReg ? '' : `<td>${esc(s.regional_name)}</td>`}
      <td>${esc(s.user_name || (isReg ? state.user.name : ''))}</td>
      <td class="num">${rp(s.total_amount)}</td>
      <td class="num">${hasFulfilledAmount(s) ? rp(s.approved_amount) : '<span class="muted">—</span>'}</td>
      <td>${statusBadge(s.status)}${s.pending_step ? `<div class="cell-sub">${esc(s.pending_step)}</div>` : ''}</td>
    </tr>`).join('');

  const body = `
    ${pageHead(`Selamat datang, ${u.name.split(' ')[0]}`, `${u.regional_name || 'Head Office'} · Ringkasan ${monthLabel(period)}`,
    `${canCreate ? `<a class="btn btn-primary" href="#/pengajuan/baru">${ic('plus', 15)} Buat Pengajuan</a>` : ''}
     <a class="btn btn-outline" href="#/jurnal">${ic('book', 15)} Jurnal</a>`)}
    <div class="kpi-grid">${kpis.join('')}</div>
    <div class="grid grid-2" style="margin-bottom:18px">${chart}${side}</div>
    <div class="card">
      <div class="card-head"><div><h3>Pengajuan Terbaru</h3><div class="sub">${isReg ? 'Pengajuan dari regional Anda' : 'Aktivitas pengajuan seluruh regional'}</div></div>
        <a class="btn btn-sm btn-outline" href="#/pengajuan">Lihat semua ${ic('arrow', 14)}</a></div>
      <div class="table-wrap">
        ${d.recent.length ? `<table class="data"><thead><tr>
          <th>No. Pengajuan</th>${isReg ? '' : '<th>Regional</th>'}<th>Pemohon</th><th class="right">Total</th><th class="right">Disetujui</th><th>Status</th>
        </tr></thead><tbody>${recentRows}</tbody></table>` : emptyState('file', 'Belum ada pengajuan', 'Pengajuan akan tampil di sini.')}
      </div>
    </div>`;

  renderPage('dashboard', 'Dashboard', 'Ringkasan', body, { period: true });
  document.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
}

/* ================================================================== */
/* Daftar Pengajuan                                                    */
/* ================================================================== */
export async function pagePengajuan() {
  const f = state.ui.pengajuan;
  const params = new URLSearchParams();
  if (state.period) params.set('period', state.period);
  if (f.status && f.status !== 'all') params.set('status', f.status);
  const d = await api(`/api/submissions?${params.toString()}`);

  const tabs = [
    ['all', 'Semua', d.counts.all], ['draft', 'Draft', d.counts.draft],
    ['submitted', 'Menunggu Approval', d.counts.submitted], ['approved', 'Disetujui', d.counts.approved],
    ['rejected', 'Ditolak', d.counts.rejected],
  ].map(([key, label, n]) => `<button class="tab ${f.status === key ? 'active' : ''}" data-tab="${key}">${label}<span class="n">${n}</span></button>`).join('');

  const rows = d.submissions.map((s) => {
    const canDelete = Boolean(s.can_delete);
    const canManageAmount = Boolean(s.can_manage_amount);
    return `<tr class="clickable" data-row data-href="#/pengajuan/${s.id}" data-search="${esc(`${s.number} ${s.regional_name} ${s.user_name} ${s.account_search || ''}`.toLowerCase())}">
      <td><div class="cell-main">${esc(s.number)}</div><div class="cell-sub">${fmtDate(s.created_at)}</div></td>
      <td>${esc(s.regional_name)}<div class="cell-sub">${esc(s.regional_code)}</div></td>
      <td>${esc(s.user_name)}<div class="cell-sub">${esc(s.item_count)} baris rincian</div></td>
      <td>${esc(monthLabel(s.period))}</td>
      <td class="num">${rp(s.total_amount)}</td>
      <td class="num">${hasFulfilledAmount(s) ? `<b>${rp(s.approved_amount)}</b>` : '<span class="muted">Belum diisi</span>'}</td>
      <td>${statusBadge(s.status)}${s.pending_step ? `<div class="cell-sub">${esc(s.pending_step)}</div>` : ''}</td>
      <td class="actions-cell">
        <span class="row-actions">
          <a class="icon-btn" href="#/pengajuan/${s.id}" title="Lihat detail">${ic('eye', 15)}</a>
          ${canManageAmount ? `<button class="icon-btn" data-amount="${s.id}" title="Isi nilai pengajuan yang dipenuhi">${ic('edit', 15)}</button>` : ''}
          ${canDelete ? `<button class="icon-btn danger" data-del="${s.id}" title="Hapus pengajuan">${ic('trash', 15)}</button>` : ''}
        </span>
      </td>
    </tr>`;
  }).join('');

  const headActions = `${d.can_export ? `<a class="btn btn-outline" href="/api/submissions/export.xlsx">${ic('download', 15)} Export Excel</a>` : ''}${['admin', 'regional'].includes(state.user.role) ? `<a class="btn btn-primary" href="#/pengajuan/baru">${ic('plus', 15)} Pengajuan Baru</a>` : ''}`;
  const body = `
    ${pageHead('Daftar Pengajuan', `Pengajuan anggaran ${state.period ? monthLabel(state.period) : 'semua periode'}`, headActions)}
    <div class="toolbar">
      <div class="search-box grow" style="max-width:390px">${ic('search', 15)}<input id="q-pengajuan" placeholder="Cari nomor, regional, pemohon, COA..." value="${esc(f.q)}"></div>
      <span class="small muted" id="filter-info">${d.submissions.length} data</span>
    </div>
    <div class="tabs">${tabs}</div>
    <div class="card">
      <div class="table-wrap">
        ${d.submissions.length ? `<table class="data"><thead><tr>
          <th>No. Pengajuan</th><th>Regional</th><th>Pemohon</th><th>Periode</th><th class="right">Total Kebutuhan</th><th class="right">Nilai Dipenuhi</th><th>Status</th><th></th>
        </tr></thead><tbody id="rows-pengajuan">${rows}</tbody></table>`
    : emptyState('file', 'Belum ada pengajuan', 'Buat pengajuan anggaran pertama untuk regional Anda.', ['admin', 'regional'].includes(state.user.role) ? `<a class="btn btn-primary" href="#/pengajuan/baru">${ic('plus', 15)} Buat Pengajuan</a>` : '')}
      </div>
    </div>`;

  renderPage('pengajuan', 'Daftar Pengajuan', 'Pengajuan Anggaran', body, { period: true });

  const search = qs('#q-pengajuan');
  const filterRows = () => {
    const q = search.value.trim().toLowerCase();
    let n = 0;
    document.querySelectorAll('#rows-pengajuan tr[data-row]').forEach((tr) => {
      const show = !q || tr.dataset.search.includes(q);
      tr.style.display = show ? '' : 'none';
      if (show) n += 1;
    });
    const info = qs('#filter-info');
    if (info) info.textContent = `${n} data`;
  };
  search?.addEventListener('input', filterRows);
  filterRows();

  document.querySelectorAll('[data-tab]').forEach((btn) => btn.addEventListener('click', () => {
    f.status = btn.dataset.tab;
    pagePengajuan();
  }));
  document.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.closest('button, a')) return;
    location.hash = tr.dataset.href;
  }));
  document.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const row = d.submissions.find((s) => String(s.id) === btn.dataset.del);
    if (!row) return;
    if (await deleteSubmission(row)) await pagePengajuan();
  }));
  document.querySelectorAll('[data-amount]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const row = d.submissions.find((s) => String(s.id) === btn.dataset.amount);
    if (row) openSubmissionAmountModal(row, pagePengajuan);
  }));
}

/* ================================================================== */
/* Form / Detail Pengajuan                                             */
/* ================================================================== */
const blankItem = () => ({ uraian: '', account_code: '', keterangan: '', week1: 0, week2: 0, week3: 0, week4: 0 });
const rowTotal = (it) => (Number(it.week1) || 0) + (Number(it.week2) || 0) + (Number(it.week3) || 0) + (Number(it.week4) || 0);
const projectNameDatalist = (projects) => {
  const names = [...new Set(projects.map((p) => p.purchase_name || '').filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'id'));
  return `<datalist id="submission-project-list">${names.map((name) => `<option value="${esc(name)}"></option>`).join('')}</datalist>`;
};

async function deleteSubmission(row) {
  const isDraft = row.status === 'draft';
  const statusLabel = statusMeta(row.status)?.label || row.status;
  const ok = await confirmDialog({
    title: isDraft ? 'Hapus draft pengajuan' : 'Hapus pengajuan',
    message: isDraft
      ? `Hapus draft ${row.number}? Rincian pengajuan akan dihapus permanen dan tidak dapat dikembalikan.`
      : `Hapus pengajuan ${row.number} berstatus ${statusLabel}? Seluruh rincian dan riwayat persetujuan akan dihapus permanen. Tindakan ini tidak dapat dibatalkan.`,
    confirmLabel: 'Hapus Permanen',
    danger: true,
  });
  if (!ok) return false;
  try {
    await api(`/api/submissions/${row.id}`, { method: 'DELETE' });
    toast(isDraft ? 'Draft pengajuan dihapus' : 'Pengajuan dihapus');
    await loadPendingCount();
    return true;
  } catch (err) {
    toast(err.message, 'err');
    return false;
  }
}

function openSubmissionAmountModal(row, onSaved) {
  const weeklyValue = (key) => row[key] == null ? '' : fmt(row[key]);
  const modal = openModal({
    title: 'Isi Nilai Pengajuan yang Dipenuhi',
    subtitle: `${row.number} · ${row.regional_name}`,
    submitLabel: 'Simpan Nilai',
    body: `<div class="form-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      ${[1, 2, 3, 4].map((week) => `<div class="field"><label>Minggu ${week} (Rp)</label>
        <input class="input input-money" data-fulfilled-week name="approved_week${week}" inputmode="numeric" value="${weeklyValue(`approved_week${week}`)}" placeholder="0">
      </div>`).join('')}
      <div class="field" style="grid-column:1 / -1;margin:0;padding:14px 16px;background:#f1f5f9;border-radius:10px">
        <span class="hint">Total nilai pengajuan yang dipenuhi</span>
        <div style="font-size:24px;font-weight:800;color:#0f2744" data-fulfilled-total>${fulfilledAmountText(row)}</div>
        <input type="hidden" name="approved_amount" value="${hasFulfilledAmount(row) ? row.approved_amount : ''}">
      </div>
      <div class="field" style="grid-column:1 / -1"><span class="hint">Isi nilai per minggu. Total dihitung otomatis. Jika seluruh minggu dikosongkan, nilai total sebelumnya tetap digunakan.</span></div>
    </div>`,
    onSubmit: async (form) => {
      const weekInputs = [...form.querySelectorAll('[data-fulfilled-week]')];
      const rawWeeks = weekInputs.map((input) => String(input.value || '').trim());
      const weeks = rawWeeks.map((raw) => raw ? toNum(raw) : null);
      if (weeks.some((value) => value !== null && (!Number.isFinite(value) || value < 0))) {
        throw new Error('Nilai pengajuan per minggu tidak valid');
      }
      const hasWeeks = weeks.some((value) => value !== null);
      let payload;
      if (hasWeeks) {
        payload = { approved_weeks: weeks };
      } else {
        const raw = String(new FormData(form).get('approved_amount') || '').trim();
        const amount = toNum(raw);
        if (!raw || !Number.isFinite(amount) || amount < 0) throw new Error('Nilai pengajuan tidak valid');
        payload = { approved_amount: amount };
      }
      await api(`/api/submissions/${row.id}/amount`, { method: 'PATCH', body: payload });
      closeModal();
      toast('Nilai pengajuan yang dipenuhi berhasil disimpan');
      if (onSaved) await onSaved();
    },
  });
  const updateTotal = () => {
    const total = [...modal.form.querySelectorAll('[data-fulfilled-week]')]
      .reduce((sum, input) => sum + (String(input.value || '').trim() ? toNum(input.value) || 0 : 0), 0);
    const hasValue = [...modal.form.querySelectorAll('[data-fulfilled-week]')].some((input) => String(input.value || '').trim());
    modal.form.querySelector('[data-fulfilled-total]').textContent = hasValue ? rp(total) : 'Belum diisi';
  };
  modal.form.addEventListener('input', updateTotal);
  updateTotal();
}

const localDraftKey = () => `rb-submission-draft:${state.user.id}`;
const isRegionalAccount = (user) => ['regional', 'admin_reg'].includes(user.role);
const itemHasContent = (it) => Boolean(String(it?.uraian || '').trim()
  || String(it?.account_code || '').trim()
  || String(it?.keterangan || '').trim()
  || ['week1', 'week2', 'week3', 'week4'].some((w) => Number(it?.[w]) > 0));

function readLocalDraft() {
  try {
    const raw = localStorage.getItem(localDraftKey());
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!draft || typeof draft !== 'object' || !Array.isArray(draft.items) || draft.items.length > 60) return null;
    return draft;
  } catch { return null; }
}

export async function pageSubmission(route) {
  const isNew = route.name === 'pengajuan-baru';
  const restoredDraft = isNew ? readLocalDraft() : null;
  let view;
  if (isNew) {
    view = {
      isNew: true,
      submission: {
        number: 'Otomatis', period: state.period || state.currentPeriod, status: 'draft',
        regional_id: state.user.regional_id, regional_name: state.user.regional_name || '',
        user_name: state.user.name, note: '', saldo_awal: 0, total_amount: 0, requested_amount: 0, approved_amount: 0,
      },
      items: [blankItem()],
      approvals: [],
      steps: [],
      can_edit: true,
    };
    if (restoredDraft) {
      const regionId = Number(restoredDraft.regional_id) || view.submission.regional_id;
      const region = state.regionals.find((r) => r.id === regionId);
      if (isRegionalAccount(state.user)) {
        view.submission.regional_id = state.user.regional_id;
        view.submission.regional_name = state.user.regional_name || '';
      } else if (region) {
        view.submission.regional_id = regionId;
        view.submission.regional_name = region.name;
      }
      view.submission.period = /^\d{4}-(0[1-9]|1[0-2])$/.test(restoredDraft.period || '')
        ? restoredDraft.period : view.submission.period;
      view.submission.saldo_awal = Math.max(0, Number(restoredDraft.saldo_awal) || 0);
      view.submission.note = String(restoredDraft.note || '');
      view.items = restoredDraft.items.map((it) => ({
        ...blankItem(),
        uraian: String(it?.uraian || ''),
        account_code: String(it?.account_code || ''),
        keterangan: String(it?.keterangan || ''),
        week1: Math.max(0, Number(it?.week1) || 0),
        week2: Math.max(0, Number(it?.week2) || 0),
        week3: Math.max(0, Number(it?.week3) || 0),
        week4: Math.max(0, Number(it?.week4) || 0),
      }));
      if (!view.items.length) view.items.push(blankItem());
    }
  } else {
    view = await api(`/api/submissions/${route.id}`);
    view.isNew = false;
    view.submission.saldo_awal = Number(view.submission.saldo_awal) || 0;
  }

  const s = view.submission;
  const editable = view.can_edit;
  const canManageAmount = Boolean(view.can_manage_amount) && !view.isNew;
  const isAdmin = state.user.role === 'admin';
  const pending = (view.approvals || []).find((a) => a.status === 'pending' && a.can_act);
  const maxLevel = Math.max(0, ...(view.approvals || []).map((a) => a.level));
  const isLast = pending && pending.level === maxLevel;
  let projectChoices = [];
  if (editable) projectChoices = await loadProjects(s.regional_id);

  if (editable) {
    s.saldo_awal = Number(s.saldo_awal) || 0;
  }

  const metaFields = editable && view.isNew
    ? `<div class="form-grid cols-4" style="padding:16px 24px;border-bottom:1px solid var(--line);background:#fbfcfe">
        <div class="field"><label>Bulan / Periode <span class="req">*</span></label><input class="input" type="month" id="f-period" value="${esc(s.period)}"></div>
        <div class="field"><label>Regional</label>${isAdmin
    ? `<select class="select" id="f-region">${state.regionals.map((r) => `<option value="${r.id}" ${r.id === s.regional_id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`
    : `<input class="input" value="${esc(s.regional_name)}" disabled>`}</div>
        <div class="field"><label>User / Pemohon</label><input class="input" value="${esc(s.user_name)}" disabled></div>
        <div class="field"><label>Nomor Pengajuan</label><input class="input" value="Otomatis" disabled></div>
      </div>`
    : `<div class="doc-meta" style="padding:16px 24px;border-bottom:1px solid var(--line);background:#fbfcfe">
        <div class="item">Bulan / Periode<b>${esc(monthLabel(s.period))}</b></div>
        <div class="item">Regional<b>${esc(s.regional_name)}</b></div>
        <div class="item">User<b>${esc(s.user_name)}</b></div>
        <div class="item">No. Pengajuan<b>${esc(s.number)}</b></div>
        ${s.decided_at ? `<div class="item">Diputuskan<b>${esc(fmtDate(s.decided_at))}</b></div>` : ''}
      </div>`;

  const header = `
    <div class="doc-head">
      <div class="brandline">
        <img src="/logo.png" alt="Raih Bintang">
        <div>
          <h3>${view.isNew ? 'Form Pengajuan Anggaran Regional' : 'Pengajuan Anggaran Regional'}</h3>
          <div class="sub">${esc(s.number)} · ${esc(monthLabel(s.period))} · ${esc(s.regional_name)}</div>
        </div>
      </div>
      <div class="flex" style="gap:8px">
        ${statusBadge(s.status)}
        ${!view.isNew ? `<button class="btn btn-sm btn-outline" id="btn-print">${ic('print', 14)} Cetak</button>` : ''}
      </div>
    </div>`;

  const itemsHead = `<thead><tr>
    <th style="width:38px">No.</th><th>Uraian</th><th style="width:220px">No. Akun</th><th style="width:300px">Nama Proyek</th>
    <th style="width:108px" class="right">Week 1</th><th style="width:108px" class="right">Week 2</th>
    <th style="width:108px" class="right">Week 3</th><th style="width:108px" class="right">Week 4</th>
    <th style="width:130px" class="right">Jumlah</th>${editable ? '<th style="width:46px"></th>' : ''}
  </tr></thead>`;

  const itemsHtml = () => view.items.map((it, i) => {
    const total = rowTotal(it);
    if (!editable) {
      return `<tr><td class="col-no">${i + 1}</td><td>${esc(it.uraian)}</td><td class="small">${esc(it.account_code || '')}<div class="cell-sub">${esc(accountLabel(it.account_code))}</div></td>
        <td class="small">${esc(it.keterangan || '')}</td>
        <td class="num">${it.week1 ? fmt(it.week1) : '—'}</td><td class="num">${it.week2 ? fmt(it.week2) : '—'}</td>
        <td class="num">${it.week3 ? fmt(it.week3) : '—'}</td><td class="num">${it.week4 ? fmt(it.week4) : '—'}</td>
        <td class="col-total">${fmt(total)}</td></tr>`;
    }
    return `<tr data-idx="${i}">
      <td class="col-no">${i + 1}</td>
      <td><input data-field="uraian" value="${esc(it.uraian)}" placeholder="Uraian kebutuhan..."></td>
      <td>${accountSearchMarkup(it.account_code, { field: 'account_code', placeholder: 'Cari kode / nama COA...' })}</td>
      <td><input data-field="keterangan" list="submission-project-list" value="${esc(it.keterangan || '')}" placeholder="Pilih nama proyek"></td>
      ${['week1', 'week2', 'week3', 'week4'].map((w) => `<td><input class="money-in" data-field="${w}" inputmode="numeric" value="${it[w] ? fmt(it[w]) : ''}" placeholder="0"></td>`).join('')}
      <td class="col-total" data-row-total="${i}">${fmt(total)}</td>
      <td class="col-del"><button type="button" class="icon-btn danger" data-del-row="${i}" title="Hapus baris">${ic('trash', 14)}</button></td>
    </tr>`;
  }).join('');

  const summary = `
    <div class="summary-panel">
      <div class="summary-lines">
        <div class="summary-line"><span>Total Kebutuhan</span><b id="sum-total">${rp(s.total_amount)}</b></div>
        <div class="summary-line"><span>Saldo Awal / Sisa</span>${editable
    ? `<input class="input input-money" id="f-saldo" inputmode="numeric" value="${s.saldo_awal ? fmt(s.saldo_awal) : ''}" placeholder="0" style="width:170px;padding:5px 8px">`
    : `<b>${rp(s.saldo_awal)}</b>`}</div>
        <div class="summary-line"><span>Estimasi Kebutuhan (Diajukan)</span><b id="sum-requested">${rp(s.requested_amount)}</b></div>
        <div class="summary-line"><span>Nilai Pengajuan yang Dipenuhi</span><b id="sum-fulfilled">${fulfilledAmountText(s)}</b></div>
        ${[1, 2, 3, 4].map((week) => `<div class="summary-line"><span>Dipenuhi Minggu ke-${week}</span><b>${s[`approved_week${week}`] == null ? '—' : rp(s[`approved_week${week}`])}</b></div>`).join('')}
        ${s.status === 'approved' ? `<div class="summary-line"><span>Selisih / Saldo Akhir</span><b>${rp((Number(s.approved_amount) || 0) - (Number(s.requested_amount) || 0))}</b></div>` : ''}
        <div class="summary-line highlight"><span>Sisa Dana yang Diajukan</span><b id="sum-highlight">${rp(remainingRequestedAmount(s))}</b></div>
      </div>
      <div class="summary-note">
        <div class="box">
          ${editable
    ? `<b style="color:var(--gray-700)">Catatan Pengajuan</b>
            <textarea id="f-note" placeholder="Catatan untuk approver (opsional)" style="margin-top:8px;min-height:70px">${esc(s.note || '')}</textarea>
            <div class="small muted" style="margin-top:8px">Estimasi kebutuhan = total kebutuhan − saldo awal/sisa.</div>`
    : `<b style="color:var(--gray-700)">Catatan</b><div style="margin-top:6px">${esc(s.note || 'Tidak ada catatan.')}</div>`}
        </div>
      </div>
    </div>`;

  const amountEditor = canManageAmount
    ? `<form id="form-fulfilled-amount" class="no-print" style="margin:0 24px 18px;padding:14px 16px;border:1px solid #dbe4f3;border-radius:10px;background:#f7f9fe">
        <div class="flex" style="gap:12px;align-items:flex-end;flex-wrap:wrap">
          ${[1, 2, 3, 4].map((week) => `<div class="field" style="min-width:140px;flex:1"><label>Minggu ke-${week} (Rp)</label>
            <input class="input input-money" data-detail-week="approved_week${week}" inputmode="numeric" value="${s[`approved_week${week}`] == null ? '' : fmt(s[`approved_week${week}`])}" placeholder="0">
          </div>`).join('')}
          <div class="field" style="min-width:180px"><label>Total Dipenuhi (Rp)</label>
            <input class="input input-money" id="f-fulfilled-amount" inputmode="numeric" value="${hasFulfilledAmount(s) ? fmt(s.approved_amount) : ''}" placeholder="0" required>
          </div>
          <button class="btn btn-navy" type="submit">${ic('check', 15)} Simpan Nilai</button>
        </div>
        <div class="small muted" style="margin-top:8px">Isi nominal per minggu; total dihitung otomatis. Jika semua minggu dikosongkan, gunakan total yang diisi. Hanya Head Office, Administrator, dan Finance yang dapat mengubah nilai ini.</div>
      </form>`
    : '';

  const actions = editable
    ? `<div class="form-actions" style="padding:0 24px 22px">
        ${view.can_delete ? `<button class="btn btn-danger-ghost" id="btn-delete-submission">${ic('trash', 15)} Hapus</button>` : ''}
        <button class="btn btn-outline" id="btn-cancel">Nanti</button>
        <button class="btn btn-navy" id="btn-save">${ic('check', 15)} Simpan Draft</button>
        <button class="btn btn-primary" id="btn-submit">${ic('send', 15)} Ajukan untuk Approval</button>
      </div>`
    : `<div class="form-actions no-print" style="padding:0 24px 22px">
        ${view.can_delete ? `<button class="btn btn-danger-ghost" id="btn-delete-submission">${ic('trash', 15)} Hapus Pengajuan</button>` : ''}
        <a class="btn btn-outline" href="#/pengajuan">${ic('arrow', 15)} Kembali</a>
      </div>`;

  const apprs = view.approvals || [];
  const approvalByRole = (role, fallbackIdx) => apprs.find((a) => a.role === role) || apprs[fallbackIdx] || null;
  const signStatusText = (a) => {
    if (!a) return 'Menunggu pengajuan';
    if (a.status === 'approved') return `Disetujui${a.acted_at ? ` ${fmtDate(a.acted_at)}` : ''}`;
    if (a.status === 'rejected') return `Ditolak${a.acted_at ? ` ${fmtDate(a.acted_at)}` : ''}`;
    return 'Menunggu';
  };
  const signBox = (label, role, appr, fallbackName) => `
      <div class="sign-box">
        <div class="role">${esc(label)}</div>
        <div class="small muted" style="font-size:10.5px">${esc(role)}</div>
        <div class="space">${appr?.status === 'approved' && appr?.signature_data ? `<img class="signature-img" src="${esc(appr.signature_data)}" alt="Tanda tangan ${esc(appr.approver_name || fallbackName || 'approver')}">` : ''}</div>
        <div class="name">${esc(appr?.approver_name || fallbackName || '..............................')}</div>
        ${(appr?.approver_employee_code || appr?.user_employee_code) ? `<div class="small muted mono" style="font-size:9.5px">NIP ${esc(appr.approver_employee_code || appr.user_employee_code)}</div>` : ''}
        <div class="status muted">${esc(signStatusText(appr))}</div>
      </div>`;
  const signatures = `
    <div class="sign-grid">
      <div class="sign-box">
        <div class="role">Dibuat oleh</div>
        <div class="small muted" style="font-size:10.5px">Admin Keuangan Regional</div>
        <div class="space"></div>
        <div class="name">${esc(s.user_name)}</div>
        ${s.user_employee_code ? `<div class="small muted mono" style="font-size:9.5px">NIP ${esc(s.user_employee_code)}</div>` : ''}
        <div class="status muted">${esc(s.submitted_at ? `Diajukan ${fmtDate(s.submitted_at)}` : 'Belum diajukan')}</div>
      </div>
      ${signBox('Diperiksa oleh', 'PM Regional', approvalByRole('regional', 1))}
      ${signBox('Diketahui oleh', 'GM Operasional', approvalByRole('gm_ops', 2))}
      ${signBox('Disetujui oleh', 'Direktur', approvalByRole('gapprover', 3))}
    </div>`;

  const approvalAction = pending ? `
    <div class="approval-action" style="margin-bottom:18px">
      <h4>${ic('clock', 16)} Menunggu keputusan Anda — ${esc(pending.title)}</h4>
      <div class="hint">${isLast ? 'Ini tahap terakhir. Tentukan jumlah dana yang disetujui per minggu.' : 'Persetujuan ini akan diteruskan ke tahap berikutnya. Tanda tangan approver wajib diisi.'}</div>
      <div class="form-grid cols-2">
        ${isLast ? `<div class="field" style="grid-column:1 / -1">
          <label>Nilai Pengajuan yang Dipenuhi per Minggu (Rp)</label>
          <div class="form-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
            ${[1, 2, 3, 4].map((week) => `<div class="field"><label>Minggu ke-${week}</label>
              <input class="input input-money" data-approve-week="approved_week${week}" inputmode="numeric" value="${s[`approved_week${week}`] == null ? '' : fmt(s[`approved_week${week}`])}" placeholder="0">
            </div>`).join('')}
          </div>
        </div>
        <div class="field"><label>Total Dana Disetujui (Rp)</label><input class="input input-money" id="approve-amount" inputmode="numeric" value="${fmt(hasFulfilledAmount(s) ? s.approved_amount : s.requested_amount)}"></div>` : ''}
        <div class="field"><label>Catatan</label><input class="input" id="approve-note" placeholder="Catatan persetujuan (opsional)"></div>
        <div class="field" style="grid-column:1 / -1"><label>Tanda Tangan Approver <span class="req">*</span></label>${signaturePadMarkup('approve-signature')}</div>
      </div>
      <div class="actions">
        <button class="btn btn-outline" id="btn-reject" style="color:var(--red);border-color:#f3c3c8">${ic('x', 14)} Tolak</button>
        <button class="btn btn-primary" id="btn-approve">${ic('check', 15)} Setujui Pengajuan</button>
      </div>
    </div>` : '';

  const timelineItems = (view.approvals || []).length
    ? view.approvals.map((a) => `
        <div class="tl-item ${a.status}">
          <div class="tl-dot">${a.status === 'approved' ? ic('check', 10) : a.status === 'rejected' ? ic('x', 10) : ''}</div>
          <div class="tl-title">${esc(a.title)}</div>
          <div class="tl-meta">${esc(a.approver_name || a.user_name || roleLabel(a.role))}${(a.approver_employee_code || a.user_employee_code) ? ` · NIP ${esc(a.approver_employee_code || a.user_employee_code)}` : ''} · ${a.status === 'pending' ? 'menunggu' : fmtDateTime(a.acted_at)}</div>
          ${a.note ? `<div class="tl-note">${esc(a.note)}</div>` : ''}
        </div>`).join('')
    : `<div class="tl-item pending"><div class="tl-dot"></div><div class="tl-title">Belum diajukan</div><div class="tl-meta">Pengajuan akan masuk ke alur approval setelah diajukan.</div></div>`;

  const stepsInfo = (view.steps || []).length
    ? view.steps.map((st) => `<div class="flex" style="padding:8px 0;border-bottom:1px solid #f0f3f8"><span class="badge badge-neutral">Level ${st.level}</span><span style="font-size:12.5px">${esc(st.title)}</span><span class="small muted" style="margin-left:auto">${esc(roleLabel(st.role))}</span></div>`).join('')
    : `<div class="small muted">Alur approval mengikuti konfigurasi regional.</div>`;

  const statusNotice = {
    draft: `<div class="notice info">${ic('info', 17)}<div><b>Draft.</b> Lengkapi rincian lalu simpan atau langsung ajukan untuk approval.</div></div>`,
    submitted: `<div class="notice warn">${ic('clock', 17)}<div><b>Menunggu approval.</b> Saat ini berada di tahap <b>${esc((view.approvals.find((a) => a.status === 'pending') || {}).title || '-')}</b>.</div></div>`,
    approved: `<div class="notice success">${ic('check', 17)}<div><b>Disetujui.</b> Dana disetujui sebesar <b>${rp(s.approved_amount)}</b> pada ${fmtDate(s.decided_at)}. Realisasi dapat dicatat pada menu Jurnal Pemakaian.</div></div>`,
    rejected: `<div class="notice danger">${ic('alert', 17)}<div><b>Ditolak.</b> ${esc(s.note || 'Silakan revisi dan ajukan ulang.')}</div></div>`,
  }[s.status] || '';

  const localDraftNotice = restoredDraft
    ? `<div class="notice info" style="margin-bottom:16px">${ic('info', 17)}<div style="flex:1"><b>Draft lokal dipulihkan.</b> Isi form terakhir tersimpan otomatis di perangkat ini. Klik <b>Simpan Draft</b> untuk menyimpannya ke server.</div><button class="btn btn-sm btn-danger-ghost" id="btn-discard-local" type="button">Buang & Mulai Baru</button></div>`
    : '';

  const body = `
    ${pageHead(view.isNew ? 'Buat Pengajuan' : 'Detail Pengajuan', view.isNew ? 'Form pengajuan anggaran regional' : `No. ${s.number}`,
    `<a class="btn btn-outline" href="#/pengajuan">${ic('arrow', 15)} Daftar Pengajuan</a>`)}
    ${!view.isNew ? `<div style="margin-bottom:16px">${statusNotice}</div>` : ''}
    ${localDraftNotice}
    <div class="doc-card">
      ${header}
      ${metaFields}
      ${editable ? projectNameDatalist(projectChoices) : ''}
      <div class="table-wrap"><table class="items-table">${itemsHead}<tbody id="items-body">${itemsHtml()}</tbody></table></div>
      ${editable ? `<div class="add-row-bar"><button type="button" class="btn btn-sm btn-outline" id="btn-add-row">${ic('plus', 14)} Tambah Baris</button>
        <span class="small muted" style="margin-left:10px">Nama Proyek diambil dari sheet “daftar proyek”. Isi nominal per minggu, total dihitung otomatis.</span></div>` : ''}
      ${summary}
      ${amountEditor}
      ${actions}
      ${signatures}
    </div>
    ${approvalAction}
    <div class="grid grid-2" style="margin-top:18px">
      <div class="card">
        <div class="card-head"><div><h3>Riwayat Persetujuan</h3><div class="sub">Alur approval pengajuan</div></div></div>
        <div class="card-body"><div class="timeline">${timelineItems}</div></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Alur Approval Regional</h3><div class="sub">${esc(s.regional_name)}</div></div></div>
        <div class="card-body">${stepsInfo}</div>
      </div>
    </div>`;

  renderPage(view.isNew ? 'pengajuan-baru' : 'pengajuan', view.isNew ? 'Buat Pengajuan' : 'Detail Pengajuan', 'Pengajuan Anggaran', body, { period: false });

  /* ---------- bindings ---------- */
  const itemsBody = qs('#items-body');

  const updateSummary = () => {
    const total = view.items.reduce((sum, it) => sum + rowTotal(it), 0);
    const saldo = Number(view.submission.saldo_awal) || 0;
    const requested = Math.max(0, total - saldo);
    view.submission.total_amount = total;
    view.submission.requested_amount = requested;
    const t = qs('#sum-total'); if (t) t.textContent = rp(total);
    const r = qs('#sum-requested'); if (r) r.textContent = rp(requested);
    const h = qs('#sum-highlight'); if (h) h.textContent = rp(remainingRequestedAmount(view.submission));
  };

  if (editable) {
    updateSummary();
    bindAccountSearch(itemsBody);

    let dirty = false;
    let localTimer = null;
    let localActive = view.isNew;
    const markDirty = (e) => {
      if (e?.target?.closest?.('#form-fulfilled-amount')) return;
      dirty = true;
      if (!localActive) return;
      clearTimeout(localTimer);
      localTimer = setTimeout(saveLocalDraft, 400);
    };
    const saveLocalDraft = () => {
      if (!localActive || !dirty) return;
      const note = qs('#f-note')?.value || '';
      const saldo = Number(view.submission.saldo_awal) || 0;
      if (!view.items.some(itemHasContent) && !note.trim() && !saldo) return;
      try {
        localStorage.setItem(localDraftKey(), JSON.stringify({
          period: view.submission.period,
          regional_id: view.submission.regional_id,
          saldo_awal: saldo,
          note,
          items: view.items,
          saved_at: new Date().toISOString(),
        }));
      } catch { /* penyimpanan lokal bersifat opsional */ }
    };
    const clearLocalDraft = () => {
      try { localStorage.removeItem(localDraftKey()); } catch { /* ignore */ }
    };
    const stopLocalDraft = () => {
      localActive = false;
      clearTimeout(localTimer);
      window.removeEventListener('beforeunload', flushLocalDraft);
      window.removeEventListener('hashchange', stopLocalDraft);
    };
    const flushLocalDraft = () => saveLocalDraft();
    if (localActive) {
      qs('.doc-card')?.addEventListener('input', markDirty, true);
      qs('.doc-card')?.addEventListener('change', markDirty, true);
      window.addEventListener('beforeunload', flushLocalDraft);
      window.addEventListener('hashchange', stopLocalDraft, { once: true });
    }

    qs('#btn-discard-local')?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Buang draft lokal?',
        message: 'Draft yang hanya tersimpan di perangkat ini akan dihapus. Data yang sudah tersimpan di server tidak terpengaruh.',
        confirmLabel: 'Buang Draft',
        danger: true,
      });
      if (!ok) return;
      clearLocalDraft();
      stopLocalDraft();
      await render();
    });

    itemsBody.addEventListener('input', (e) => {
      const tr = e.target.closest('tr[data-idx]');
      if (!tr) return;
      const idx = Number(tr.dataset.idx);
      const field = e.target.dataset.field;
      if (!field) return;
      if (field.startsWith('week')) {
        view.items[idx][field] = toNum(e.target.value);
        const totalCell = qs(`[data-row-total="${idx}"]`);
        if (totalCell) totalCell.textContent = fmt(rowTotal(view.items[idx]));
      } else {
        view.items[idx][field] = e.target.value;
      }
      updateSummary();
    });
    itemsBody.addEventListener('change', (e) => {
      const tr = e.target.closest('tr[data-idx]');
      if (!tr || e.target.dataset.field !== 'account_code') return;
      view.items[Number(tr.dataset.idx)].account_code = e.target.value;
    });
    itemsBody.addEventListener('focusout', (e) => {
      if (e.target.dataset.field && e.target.dataset.field.startsWith('week')) {
        const v = toNum(e.target.value);
        e.target.value = v ? fmt(v) : '';
      }
    });
    itemsBody.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-row]');
      if (!del) return;
      view.items.splice(Number(del.dataset.delRow), 1);
      if (!view.items.length) view.items.push(blankItem());
      paintItems();
      updateSummary();
      markDirty();
    });

    const paintItems = () => {
      itemsBody.innerHTML = itemsHtml();
      bindAccountSearch(itemsBody);
      document.querySelectorAll('#items-body tr[data-idx]').forEach((tr) => { tr.dataset.idx = String(tr.rowIndex - 1); });
      // reindex data attributes
      itemsBody.querySelectorAll('tr[data-idx]').forEach((tr, i) => {
        tr.dataset.idx = i;
        const del = tr.querySelector('[data-del-row]');
        if (del) del.dataset.delRow = i;
      });
    };

    qs('#btn-add-row')?.addEventListener('click', () => {
      view.items.push(blankItem());
      paintItems();
      updateSummary();
      markDirty();
      itemsBody.querySelector('tr:last-child input')?.focus();
    });

    qs('#f-saldo')?.addEventListener('input', (e) => {
      view.submission.saldo_awal = toNum(e.target.value);
      updateSummary();
    });
    qs('#f-saldo')?.addEventListener('focusout', (e) => {
      e.target.value = view.submission.saldo_awal ? fmt(view.submission.saldo_awal) : '';
    });

    qs('#f-period')?.addEventListener('change', (e) => { view.submission.period = e.target.value; });
    qs('#f-region')?.addEventListener('change', async (e) => {
      view.submission.regional_id = Number(e.target.value);
      projectChoices = await loadProjects(view.submission.regional_id);
      const list = qs('#submission-project-list');
      if (list) list.outerHTML = projectNameDatalist(projectChoices);
    });

    let saving = false;
    const persist = async (submitAfter = false, { returnToList = false } = {}) => {
      if (saving) return false;
      const note = qs('#f-note')?.value || '';
      const items = view.items.filter(itemHasContent);
      if (!view.submission.period) return toast('Periode wajib dipilih', 'err');
      if (submitAfter) {
        if (!items.length) return toast('Isi minimal satu baris rincian', 'err');
        const noUraian = items.find((it) => !it.uraian.trim());
        if (noUraian) return toast('Uraian pada setiap baris wajib diisi', 'err');
      } else if (!items.length && !note.trim() && !(Number(view.submission.saldo_awal) > 0)) {
        return toast('Belum ada data yang dapat disimpan sebagai draft', 'err');
      }
      saving = true;
      const payload = {
        period: view.submission.period,
        saldo_awal: Number(view.submission.saldo_awal) || 0,
        note,
        items,
        regional_id: view.submission.regional_id,
      };
      const actionButtons = ['#btn-cancel', '#btn-save', '#btn-submit'].map((id) => qs(id)).filter(Boolean);
      actionButtons.forEach((btn) => { btn.disabled = true; });
      try {
        let id = view.isNew ? null : s.id;
        if (view.isNew) {
          const res = await api('/api/submissions', { method: 'POST', body: payload });
          id = res.id;
        } else {
          await api(`/api/submissions/${id}`, { method: 'PUT', body: payload });
        }
        if (submitAfter) {
          await api(`/api/submissions/${id}/submit`, { method: 'POST', body: { note: payload.note } });
          toast('Pengajuan berhasil diajukan untuk approval');
        } else {
          toast('Pengajuan disimpan sebagai draft');
        }
        clearLocalDraft();
        stopLocalDraft();
        const target = returnToList ? '#/pengajuan' : `#/pengajuan/${id}`;
        if (location.hash === target) await render();
        else location.hash = target;
        return true;
      } catch (err) {
        toast(err.message, 'err');
        return false;
      } finally {
        saving = false;
        actionButtons.forEach((btn) => { btn.disabled = false; });
      }
    };

    qs('#btn-save')?.addEventListener('click', () => persist(false));
    qs('#btn-submit')?.addEventListener('click', () => persist(true));
    qs('#btn-cancel')?.addEventListener('click', async () => {
      if (!dirty && !restoredDraft) {
        location.hash = '#/pengajuan';
        return;
      }
      const save = await confirmDialog({
        title: 'Tunda pengajuan?',
        message: 'Simpan isi form sebagai draft agar dapat dilanjutkan nanti? Pilih Buat Baru untuk mengabaikan perubahan.',
        confirmLabel: 'Simpan Draft',
        cancelLabel: 'Buat Baru',
      });
      if (save) {
        if (await persist(false, { returnToList: true })) return;
        return;
      }
      clearLocalDraft();
      stopLocalDraft();
      location.hash = '#/pengajuan';
    });
  } else {
    if (s.status === 'rejected' && view.can_edit) {
      qs('#btn-submit')?.addEventListener('click', async () => {
        try {
          await api(`/api/submissions/${s.id}/submit`, { method: 'POST', body: {} });
          toast('Pengajuan diajukan ulang');
          await render();
        } catch (err) { toast(err.message, 'err'); }
      });
    }
  }

  qs('#btn-print')?.addEventListener('click', () => printSubmission(view));
  qs('#btn-delete-submission')?.addEventListener('click', async () => {
    if (await deleteSubmission(s)) location.hash = '#/pengajuan';
  });
  qs('#form-fulfilled-amount')?.addEventListener('input', (event) => {
    if (!event.target.matches('[data-detail-week]')) return;
    const inputs = [...document.querySelectorAll('[data-detail-week]')];
    if (inputs.some((input) => String(input.value || '').trim())) {
      const total = inputs.reduce((sum, input) => sum + (String(input.value || '').trim() ? toNum(input.value) || 0 : 0), 0);
      const totalInput = qs('#f-fulfilled-amount');
      if (totalInput) totalInput.value = fmt(total);
    }
  });
  qs('#form-fulfilled-amount')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const weekInputs = [...form.querySelectorAll('[data-detail-week]')];
    const weeks = weekInputs.map((input) => String(input.value || '').trim() ? toNum(input.value) : null);
    const amount = toNum(qs('#f-fulfilled-amount')?.value);
    if ((weeks.some((value) => value !== null) && weeks.some((value) => value !== null && (!Number.isFinite(value) || value < 0)))
      || !Number.isFinite(amount) || amount < 0 || !String(qs('#f-fulfilled-amount')?.value || '').trim()) {
      toast('Nilai pengajuan tidak valid', 'err');
      return;
    }
    const btn = form.querySelector('[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const payload = weeks.some((value) => value !== null) ? { approved_weeks: weeks } : { approved_amount: amount };
      const result = await api(`/api/submissions/${s.id}/amount`, { method: 'PATCH', body: payload });
      Object.assign(view.submission, {
        approved_amount: Number(result.approved_amount) || 0,
        approved_amount_set: result.approved_amount_set,
        approved_week1: result.approved_week1,
        approved_week2: result.approved_week2,
        approved_week3: result.approved_week3,
        approved_week4: result.approved_week4,
      });
      toast('Nilai pengajuan yang dipenuhi berhasil disimpan');
      await render();
    } catch (err) {
      toast(err.message, 'err');
      if (btn) btn.disabled = false;
    }
  });

  if (pending) {
    const approvalSignaturePad = qs('#approve-signature');
    bindSignaturePad(approvalSignaturePad);
    loadSignatureIntoPad(approvalSignaturePad, state.user?.signature_data);
    document.querySelectorAll('[data-approve-week]').forEach((input) => input.addEventListener('input', () => {
      const inputs = [...document.querySelectorAll('[data-approve-week]')];
      if (!inputs.some((item) => String(item.value || '').trim())) return;
      const total = inputs.reduce((sum, item) => sum + (String(item.value || '').trim() ? toNum(item.value) || 0 : 0), 0);
      const totalInput = qs('#approve-amount');
      if (totalInput) totalInput.value = fmt(total);
    }));
    qs('#btn-approve')?.addEventListener('click', async () => {
      const btn = qs('#btn-approve');
      btn.disabled = true;
      try {
        const body = { note: qs('#approve-note')?.value || '', signature_data: signatureDataFromCanvas(qs('#approve-signature')) };
        if (isLast) {
          const weekInputs = [...document.querySelectorAll('[data-approve-week]')];
          const weeks = weekInputs.map((input) => String(input.value || '').trim() ? toNum(input.value) : null);
          const amount = toNum(qs('#approve-amount')?.value);
          if (weeks.some((value) => value !== null)) {
            if (weeks.some((value) => value !== null && (!Number.isFinite(value) || value < 0))) throw new Error('Nilai pengajuan per minggu tidak valid');
            body.approved_weeks = weeks;
          } else {
            if (!Number.isFinite(amount) || amount < 0) throw new Error('Jumlah dana disetujui tidak valid');
            body.approved_amount = amount;
          }
        }
        await api(`/api/submissions/${s.id}/approve`, { method: 'POST', body });
        toast(isLast ? 'Pengajuan disetujui' : 'Verifikasi disetujui, diteruskan ke tahap berikutnya');
        await loadPendingCount();
        await render();
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });
    qs('#btn-reject')?.addEventListener('click', () => {
      openModal({
        title: 'Tolak Pengajuan',
        subtitle: s.number,
        submitLabel: 'Tolak Pengajuan',
        danger: true,
        body: `<div class="form-grid"><div class="field"><label>Alasan penolakan <span class="req">*</span></label>
          <textarea name="note" required placeholder="Jelaskan alasan penolakan agar regional dapat merevisi..."></textarea></div></div>`,
        onSubmit: async (form) => {
          const note = new FormData(form).get('note');
          if (!String(note).trim()) throw new Error('Alasan penolakan wajib diisi');
          await api(`/api/submissions/${s.id}/reject`, { method: 'POST', body: { note } });
          closeModal();
          toast('Pengajuan ditolak');
          await loadPendingCount();
          await render();
        },
      });
    });
  }
}

/* ================================================================== */
/* Persetujuan                                                         */
/* ================================================================== */
export async function pageApprovals() {
  const d = await api('/api/approvals/pending');
  const cards = d.approvals.map((a) => `
    <div class="card" style="overflow:hidden">
      <div style="padding:16px 18px;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
        <div>
          <div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--gray-500);font-weight:700">${esc(a.step_title)}</div>
          <div style="font-weight:700;font-size:14px;margin-top:4px">${esc(a.number)}</div>
          <div class="small muted" style="margin-top:3px">${esc(a.regional_name)} · ${esc(a.user_name)}</div>
        </div>
        <span class="badge badge-submitted"><span class="dot"></span>Menunggu</span>
      </div>
      <div style="padding:14px 18px;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap">
        <div><div class="small muted">Diajukan</div><div class="strong">${rp(a.requested_amount)}</div></div>
        <div><div class="small muted">Total Kebutuhan</div><div class="strong">${rp(a.total_amount)}</div></div>
        <div><div class="small muted">Periode</div><div class="strong">${esc(monthLabel(a.period))}</div></div>
      </div>
      <div style="padding:0 18px 16px;display:flex;justify-content:space-between;align-items:center;gap:10px">
        <span class="small muted">${a.submitted_at ? `Diajukan ${fmtDateTime(a.submitted_at)}` : ''}</span>
        <a class="btn btn-primary btn-sm" href="#/pengajuan/${a.submission_id}">Tinjau ${ic('arrow', 14)}</a>
      </div>
    </div>`).join('');

  const body = `
    ${pageHead('Persetujuan', `${d.approvals.length} pengajuan menunggu keputusan Anda`, '')}
    ${d.approvals.length ? `<div class="grid grid-2">${cards}</div>`
    : `<div class="card">${emptyState('check', 'Tidak ada antrian approval', 'Semua pengajuan pada tahap Anda sudah diproses.')}</div>`}`;

  renderPage('persetujuan', 'Persetujuan', 'Pengajuan Anggaran', body, { period: false });
  document.querySelectorAll('a[href^="#/pengajuan/"]').forEach((a) => a.addEventListener('click', () => {}));
}

/* ================================================================== */
/* Jurnal Pemakaian                                                    */
/* ================================================================== */
export async function pageJurnal() {
  const f = state.ui.jurnal;
  const params = new URLSearchParams();
  if (state.period) params.set('period', state.period);
  if (f.regional_id) params.set('regional_id', f.regional_id);
  if (f.flow) params.set('flow', f.flow);
  if (f.q) params.set('q', f.q);
  params.set('limit', '300');
  const d = await api(`/api/journals?${params.toString()}`);
  const global = ['admin', 'finance'].includes(state.user.role);
  const canEdit = ['admin', 'finance', 'regional', 'admin_reg'].includes(state.user.role);
  const balance = (Number(d.summary.debit) || 0) - (Number(d.summary.credit) || 0);
  const driveUrl = state.settings?.nota_drive_folder || '';

  const regionSelect = global
    ? `<select class="select" id="f-j-region" style="width:200px"><option value="">Semua Regional</option>${state.regionals.map((r) => `<option value="${r.id}" ${String(f.regional_id) === String(r.id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`
    : '';

  const rows = d.journals.map((j) => `
    <tr data-jrow>
      <td class="nowrap">${fmtDate(j.date)}<div class="cell-sub">${esc(j.journal_no || '')}</div></td>
      ${global ? `<td>${esc(j.regional_name)}<div class="cell-sub">${esc(j.regional_code)}</div></td>` : ''}
      <td><div class="cell-main">${esc(j.uraian)}</div><div class="cell-sub">${[
        j.keterangan ? esc(j.keterangan) : '',
        j.project_code ? `<span title="${esc(j.project_name || '')}">${esc(j.project_name || 'Tanpa nama proyek')}</span>` : '',
        j.nota_path ? `<a class="nota-link" href="/api/journals/${j.id}/nota" target="_blank" rel="noopener">${ic('file', 12)} Nota</a>` : '',
        j.nota_drive_url ? `<a class="nota-link" href="${esc(j.nota_drive_url)}" target="_blank" rel="noopener">${ic('eye', 12)} Drive</a>` : '',
      ].filter(Boolean).join(' · ')}</div></td>
      <td class="small">${esc(j.account_code || '-')}<div class="cell-sub">${esc(j.account_name || '')}</div></td>
      <td class="small">${esc(j.penerima || '-')}<div class="cell-sub">${esc(j.employee_code ? `${j.employee_code} · ` : '')}${esc(j.employee_category || j.method || '')}</div></td>
      <td class="num">${j.debit ? `<b style="color:var(--green)">${fmt(j.debit)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="num">${j.credit ? `<b>${fmt(j.credit)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="actions-cell">${canEdit ? `<span class="row-actions">
        <button class="icon-btn" data-edit-j="${j.id}" title="Ubah">${ic('edit', 15)}</button>
        <button class="icon-btn danger" data-del-j="${j.id}" title="Hapus">${ic('trash', 15)}</button>
      </span>` : ''}</td>
    </tr>`).join('');

  const exportParams = new URLSearchParams();
  if (state.period) exportParams.set('period', state.period);
  if (f.regional_id) exportParams.set('regional_id', f.regional_id);
  if (f.flow) exportParams.set('flow', f.flow);
  if (f.q) exportParams.set('q', f.q);

  const body = `
    ${pageHead('Jurnal Pemakaian', `Catatan pemakaian kas ${global ? 'seluruh regional' : state.user.regional_name} · ${state.period ? monthLabel(state.period) : 'semua periode'}`,
    `<a class="btn btn-outline" href="/api/reports/journals.csv?${exportParams.toString()}">${ic('download', 15)} Export CSV</a>
     ${driveUrl ? `<a class="btn btn-outline" href="${esc(driveUrl)}" target="_blank" rel="noopener">${ic('file', 15)} Folder Nota Drive</a>` : ''}
     ${canEdit ? `<button class="btn btn-primary" id="btn-add-jurnal">${ic('plus', 15)} Catat Jurnal</button>` : ''}`)}
    <div class="kpi-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      ${kpiCard({ label: 'Penerimaan (Debit)', value: rp(d.summary.debit), sub: 'dana masuk periode ini', tone: 'green', icon: 'download' })}
      ${kpiCard({ label: 'Pemakaian (Kredit)', value: rp(d.summary.credit), sub: 'pengeluaran periode ini', tone: 'accent', icon: 'wallet' })}
      ${kpiCard({ label: 'Transaksi', value: fmt(d.summary.count), sub: 'baris jurnal', tone: 'blue', icon: 'book' })}
      ${kpiCard({ label: 'Selisih Periode', value: rp(balance), sub: 'penerimaan − pemakaian', tone: 'amber', icon: 'chart' })}
    </div>
    <div class="card">
      <div class="toolbar" style="padding:14px 18px;margin:0;border-bottom:1px solid var(--line)">
        <div class="search-box grow" style="max-width:390px">${ic('search', 15)}<input id="q-jurnal" placeholder="Cari uraian, penerima, no. jurnal, project, COA..." value="${esc(f.q)}"></div>
        ${regionSelect}
        <select class="select" id="f-j-flow" style="width:170px">
          <option value="">Semua jenis</option>
          <option value="debit" ${f.flow === 'debit' ? 'selected' : ''}>Penerimaan</option>
          <option value="credit" ${f.flow === 'credit' ? 'selected' : ''}>Pemakaian</option>
        </select>
        <span class="small muted" style="margin-left:auto">${d.journals.length} baris ditampilkan</span>
      </div>
      <div class="table-wrap">
        ${d.journals.length ? `<table class="data"><thead><tr>
          <th>Tanggal / No. Jurnal</th>${global ? '<th>Regional</th>' : ''}<th>Uraian</th><th>Akun</th><th>Penerima / Metode</th><th class="right">Debit</th><th class="right">Kredit</th><th></th>
        </tr></thead><tbody>${rows}</tbody>
        <tfoot><tr><td colspan="${global ? 5 : 4}">Total periode</td><td class="num">${fmt(d.summary.debit)}</td><td class="num">${fmt(d.summary.credit)}</td><td></td></tr></tfoot></table>`
    : emptyState('book', 'Belum ada jurnal', 'Catat pemakaian kas regional untuk periode ini.', canEdit ? `<button class="btn btn-primary" id="btn-add-jurnal-empty">${ic('plus', 15)} Catat Jurnal</button>` : '')}
      </div>
    </div>`;

  renderPage('jurnal', 'Jurnal Pemakaian', 'Keuangan', body, { period: true });

  let timer = null;
  qs('#q-jurnal')?.addEventListener('input', (e) => {
    f.q = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(() => pageJurnal(), 450);
  });
  qs('#f-j-flow')?.addEventListener('change', (e) => { f.flow = e.target.value; pageJurnal(); });
  qs('#f-j-region')?.addEventListener('change', (e) => { f.regional_id = e.target.value; pageJurnal(); });

  qs('#btn-add-jurnal')?.addEventListener('click', () => openJournalModal(null));
  qs('#btn-add-jurnal-empty')?.addEventListener('click', () => openJournalModal(null));
  d.journals.forEach((j) => {
    qs(`[data-edit-j="${j.id}"]`)?.addEventListener('click', () => openJournalModal(j));
    qs(`[data-del-j="${j.id}"]`)?.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Hapus Jurnal', message: `Hapus jurnal "${j.uraian}" tanggal ${fmtDate(j.date)}?`, confirmLabel: 'Hapus', danger: true });
      if (!ok) return;
      try {
        await api(`/api/journals/${j.id}`, { method: 'DELETE' });
        toast('Jurnal dihapus');
        pageJurnal();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      resolve(raw.includes(',') ? raw.split(',').slice(1).join(',') : raw);
    };
    reader.onerror = () => reject(new Error('Gagal membaca file'));
    reader.readAsDataURL(file);
  });
}

async function loadProjects(regionalId) {
  const params = new URLSearchParams();
  const region = state.regionals.find((r) => String(r.id) === String(regionalId));
  if (regionalId && region && region.type !== 'head_office') params.set('regional_id', regionalId);
  params.set('limit', '1000');
  try {
    const d = await api(`/api/projects?${params.toString()}`);
    return d.projects || [];
  } catch { return []; }
}

async function openJournalModal(row) {
  const global = ['admin', 'finance'].includes(state.user.role);
  const today = new Date().toISOString().slice(0, 10);
  const driveUrl = state.settings?.nota_drive_folder || '';
  const regionOptions = state.regionals.map((r) => `<option value="${r.id}" ${row ? (row.regional_id === r.id ? 'selected' : '') : (state.user.regional_id === r.id ? 'selected' : '')}>${esc(r.name)}</option>`).join('');
  const initialRegion = row?.regional_id || state.user.regional_id || state.regionals[0]?.id || '';
  const [empData, projectData] = await Promise.all([
    api('/api/employees').catch(() => ({ employees: [] })),
    loadProjects(initialRegion),
  ]);
  const employees = empData.employees || [];
  let projects = projectData;
  const personGroups = new Map();
  for (const e of employees) {
    const key = e.code?.startsWith('01.') ? 'Karyawan' : 'Rekanan / Penerima Lain';
    if (!personGroups.has(key)) personGroups.set(key, []);
    personGroups.get(key).push(e);
  }
  const employeeOptions = [...personGroups.entries()].map(([group, list]) => `
    <optgroup label="${esc(group)}">${list.map((e) => `<option value="${esc(e.code)}" ${row?.employee_code === e.code ? 'selected' : ''}>${esc(e.code)} — ${esc(e.name)}${e.category ? ` · ${esc(e.category)}` : ''}</option>`).join('')}</optgroup>`).join('');

  const findProject = (code, poNumber = '') => {
    if (!code) return null;
    const same = projects.filter((p) => p.code === code);
    return (poNumber && same.find((p) => (p.po_number || '') === poNumber)) || same[0]
      || (row?.project_code === code ? { code, purchase_name: row.project_name || '', po_number: row.po_number || '', site: '' } : null);
  };
  const projectOptionsHtml = (list, selected, selectedPo = '') => {
    const items = list.slice();
    if (selected && !items.some((p) => p.code === selected)) {
      const extra = findProject(selected, selectedPo);
      if (extra) items.unshift(extra);
    }
    let selIndex = -1;
    if (selected) {
      selIndex = selectedPo ? items.findIndex((p) => p.code === selected && (p.po_number || '') === selectedPo) : -1;
      if (selIndex < 0) selIndex = items.findIndex((p) => p.code === selected);
    }
    return `<option value="">— Tanpa project —</option>${items.map((p, idx) => {
      const label = p.purchase_name || p.site || p.po_number || 'Tanpa nama project';
      return `<option value="${esc(p.code)}" data-po="${esc(p.po_number || '')}" ${idx === selIndex ? 'selected' : ''}>${esc(label)}</option>`;
    }).join('')}`;
  };
  const projectInfo = (code, poNumber = '') => {
    if (!code) return projects.length
      ? 'Opsional. Daftar Nama Proyek diambil dari sheet “daftar proyek” file Excel.'
      : 'Belum ada daftar project untuk regional ini.';
    const p = findProject(code, poNumber);
    if (!p) return '';
    const meta = [p.status, p.year].filter(Boolean).join(' · ');
    return `${p.purchase_name || ''}${meta ? ` (${meta})` : ''}`;
  };
  let savedId = row?.id || null;
  const modal = openModal({
    title: row ? 'Ubah Jurnal Pemakaian' : 'Catat Jurnal Pemakaian',
    subtitle: row ? row.journal_no : 'Pemakaian / penerimaan kas regional',
    submitLabel: row ? 'Simpan Perubahan' : 'Simpan Jurnal',
    wide: true,
    body: `<div class="form-grid cols-2">
      <div class="field"><label>Tanggal <span class="req">*</span></label><input class="input" type="date" name="date" value="${esc(row?.date || today)}" required></div>
      ${global ? `<div class="field"><label>Regional <span class="req">*</span></label><select class="select" name="regional_id" required>${regionOptions}</select></div>` : ''}
      <div class="field"><label>Jenis Jurnal</label><select class="select" name="flow">
        <option value="credit" ${(!row || row.flow === 'credit') ? 'selected' : ''}>Pemakaian / Pengeluaran (Kredit)</option>
        <option value="debit" ${row?.flow === 'debit' ? 'selected' : ''}>Penerimaan / Dana Masuk (Debit)</option>
      </select></div>
      <div class="field"><label>Jumlah (Rp) <span class="req">*</span></label><input class="input input-money" name="amount" inputmode="numeric" value="${row ? fmt(Math.max(row.debit, row.credit)) : ''}" placeholder="0" required></div>
      <div class="field" style="grid-column:1 / -1"><label>Kode Akun (COA)</label>${accountSearchMarkup(row?.account_code || '', { id: 'j-account', name: 'account_code', placeholder: 'Cari kode / nama COA...' })}</div>
      <div class="field" style="grid-column:1 / -1"><label>Nama Proyek</label>
        <input class="input" id="j-project-search" placeholder="Cari nama proyek..." autocomplete="off" style="margin-bottom:6px">
        <select class="select" name="project_code" id="j-project">${projectOptionsHtml(projects, row?.project_code || '', row?.po_number || '')}</select>
        <span class="hint" id="j-project-info" style="line-height:1.45">${esc(projectInfo(row?.project_code || '', row?.po_number || ''))}</span>
      </div>
      <div class="field" style="grid-column:1 / -1"><label>Uraian <span class="req">*</span></label><input class="input" name="uraian" value="${esc(row?.uraian || '')}" placeholder="contoh: BBM operasional survey Cirebon" required></div>
      <div class="field" style="grid-column:1 / -1"><label>Penerima (Karyawan / Rekanan)</label>
        <select class="select" name="employee_code" id="j-employee">
          <option value="">— Pilih dari daftar karyawan / isi manual —</option>
          ${employeeOptions}
        </select>
        <span class="hint">Pilih karyawan agar transaksi langsung terhubung ke Buku Besar Penerima.</span></div>
      <div class="field"><label>Nama Penerima</label><input class="input" name="penerima" id="j-penerima" value="${esc(row?.penerima || '')}" placeholder="Nama penerima dana"></div>
      <div class="field"><label>Metode</label><select class="select" name="method">
        ${['Transfer', 'Tunai', 'Kasbon'].map((m) => `<option ${row?.method === m ? 'selected' : ''}>${m}</option>`).join('')}
      </select></div>
      <div class="field" style="grid-column:1 / -1"><label>Keterangan</label><input class="input" name="keterangan" value="${esc(row?.keterangan || '')}" placeholder="Keterangan tambahan (opsional)"></div>
      <div class="field" style="grid-column:1 / -1">
        <label>Nota / Bukti Transaksi</label>
        <div class="flex" style="gap:10px;flex-wrap:wrap;align-items:center">
          <input class="input" type="file" name="nota_file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf" style="max-width:380px">
          ${driveUrl ? `<a class="btn btn-sm btn-outline" href="${esc(driveUrl)}" target="_blank" rel="noopener">${ic('file', 14)} Buka Folder Google Drive</a>` : ''}
        </div>
        ${row?.nota_path ? `<div class="small nota-existing" style="margin-top:6px">Nota tersimpan: <a href="/api/journals/${row.id}/nota" target="_blank" rel="noopener">${esc(row.nota_name || 'Lihat nota')}</a>
          <button type="button" class="btn btn-sm btn-outline" id="btn-del-nota" style="margin-left:6px">${ic('trash', 13)} Hapus Nota</button></div>` : ''}
        <span class="hint">Foto / PDF maksimal 5 MB. File disimpan di server aplikasi; gunakan folder Google Drive untuk arsip bersama.</span>
      </div>
      <div class="field" style="grid-column:1 / -1"><label>Link Nota Google Drive (opsional)</label>
        <input class="input" name="nota_drive_url" value="${esc(row?.nota_drive_url || '')}" placeholder="https://drive.google.com/...">
        <span class="hint">Tempel tautan file nota pada folder Drive agar mudah dibuka dari daftar jurnal.</span>
      </div>
    </div>`,
    onSubmit: async (form) => {
      const fd = new FormData(form);
      const amount = toNum(fd.get('amount'));
      if (!amount) throw new Error('Jumlah wajib diisi');
      const file = fd.get('nota_file');
      if (file instanceof File && file.size > 5 * 1024 * 1024) throw new Error('Ukuran nota maksimal 5 MB');
      const projectSel = modal.root.querySelector('#j-project');
      const projectPo = projectSel?.selectedOptions?.[0]?.dataset?.po || '';
      const projectCode = String(fd.get('project_code') || '').trim();
      const project = projectCode ? findProject(projectCode, projectPo) : null;
      const body = {
        date: fd.get('date'),
        flow: fd.get('flow'),
        amount,
        account_code: fd.get('account_code'),
        uraian: fd.get('uraian'),
        keterangan: fd.get('keterangan'),
        penerima: fd.get('penerima'),
        employee_code: fd.get('employee_code'),
        method: fd.get('method'),
        nota_drive_url: fd.get('nota_drive_url'),
        regional_id: fd.get('regional_id') || state.user.regional_id,
        project_code: projectCode,
        project_name: project?.purchase_name || '',
        po_number: project?.po_number || '',
      };
      if (savedId) await api(`/api/journals/${savedId}`, { method: 'PUT', body });
      else {
        const res = await api('/api/journals', { method: 'POST', body });
        savedId = res.id;
      }
      if (file instanceof File && file.size) {
        const content = await readFileBase64(file);
        await api(`/api/journals/${savedId}/nota`, {
          method: 'POST',
          body: { filename: file.name, content, nota_drive_url: body.nota_drive_url },
        });
      }
      closeModal();
      toast(row ? 'Jurnal diperbarui' : 'Jurnal berhasil dicatat');
      pageJurnal();
    },
  });

  const projSel = modal.root.querySelector('#j-project');
  bindAccountSearch(modal.root);
  const projSearch = modal.root.querySelector('#j-project-search');
  const projInfo = modal.root.querySelector('#j-project-info');
  const syncProjectInfo = () => {
    const poNumber = projSel.selectedOptions[0]?.dataset?.po || '';
    const p = projSel.value ? findProject(projSel.value, poNumber) : null;
    projInfo.textContent = projectInfo(projSel.value, poNumber);
    projInfo.title = p?.purchase_name || '';
  };
  projSel?.addEventListener('change', syncProjectInfo);
  projSearch?.addEventListener('input', () => {
    const q = projSearch.value.trim().toLowerCase();
    const list = !q ? projects : projects.filter((p) =>
      String(p.purchase_name || '').toLowerCase().includes(q));
    const keep = projSel.selectedOptions[0];
    projSel.innerHTML = projectOptionsHtml(list, projSel.value, keep?.dataset?.po || '');
    syncProjectInfo();
  });
  modal.root.querySelector('[name="regional_id"]')?.addEventListener('change', async (e) => {
    projInfo.textContent = 'Memuat daftar project...';
    projects = await loadProjects(e.target.value);
    if (projSearch) projSearch.value = '';
    projSel.innerHTML = projectOptionsHtml(projects, '');
    syncProjectInfo();
  });

  modal.root.querySelector('#j-employee')?.addEventListener('change', (e) => {
    const emp = employees.find((x) => x.code === e.target.value);
    const input = modal.root.querySelector('#j-penerima');
    if (emp && input) input.value = emp.name;
  });
  modal.root.querySelector('#btn-del-nota')?.addEventListener('click', async (e) => {
    e.preventDefault();
    if (!row) return;
    const ok = await confirmDialog({ title: 'Hapus Nota', message: 'Hapus file nota jurnal ini?', confirmLabel: 'Hapus Nota', danger: true });
    if (!ok) return;
    try {
      await api(`/api/journals/${row.id}/nota`, { method: 'DELETE' });
      row.nota_path = null;
      e.target.closest('.nota-existing')?.remove();
      toast('Nota dihapus');
    } catch (err) { toast(err.message, 'err'); }
  });
}

/* ================================================================== */
/* Rekap Jurnal                                                        */
/* ================================================================== */
export async function pageRekap() {
  const f = state.ui.rekap;
  const global = !['regional', 'admin_reg'].includes(state.user.role);
  const params = new URLSearchParams();
  params.set('period', state.period || state.currentPeriod);
  if (global && f.regional_id) params.set('regional_id', f.regional_id);
  const d = await api(`/api/reports/recap?${params.toString()}`);

  const totalApproved = d.total.approved;
  const totalReal = d.total.credit;
  const sisa = totalApproved - totalReal;
  const pct = totalApproved ? (totalReal / totalApproved) * 100 : 0;

  const regionRows = d.byRegion.map((r) => {
    const p = r.approved > 0 ? (r.credit / r.approved) * 100 : 0;
    return `<tr>
      <td><div class="cell-main">${esc(r.name)}</div><div class="cell-sub">${esc(r.code)}${r.type === 'head_office' ? ' · Head Office' : ''}</div></td>
      <td class="num">${rp(r.approved)}</td>
      <td class="num">${rp(r.credit)}</td>
      <td class="num" style="color:${r.approved - r.credit < 0 ? 'var(--red)' : 'inherit'}">${rp(r.approved - r.credit)}</td>
      <td class="num">${rp(r.balance)}</td>
      <td class="num">${fmt(r.tx)}</td>
      <td style="min-width:130px">
        <div class="flex" style="gap:8px"><div class="progress ${p > 100 ? 'red' : 'green'}" style="flex:1"><span style="width:${Math.min(100, p)}%"></span></div><span class="small strong">${p.toFixed(1).replace('.', ',')}%</span></div>
      </td>
    </tr>`;
  }).join('');

  const accountRows = d.byAccount.slice(0, 14).map((a) => `
    <tr>
      <td class="small">${esc(a.header)}</td>
      <td>${esc(a.name)}</td>
      <td class="num">${a.debit ? fmt(a.debit) : '—'}</td>
      <td class="num">${a.credit ? fmt(a.credit) : '—'}</td>
      <td class="num">${fmt(a.tx)}</td>
    </tr>`).join('');

  const approvedRows = d.approvedList.map((s) => `
    <tr class="clickable" data-href="#/pengajuan/${s.id}">
      <td><div class="cell-main">${esc(s.number)}</div><div class="cell-sub">${esc(s.user_name)}</div></td>
      <td>${esc(s.regional_name)}</td>
      <td class="num">${rp(s.total_amount)}</td>
      <td class="num"><b>${rp(s.approved_amount)}</b></td>
      <td>${fmtDate(s.decided_at)}</td>
    </tr>`).join('');

  const recentRows = d.recent.map((j) => `
    <tr>
      <td class="nowrap">${fmtDate(j.date)}<div class="cell-sub">${esc(j.journal_no || '')}</div></td>
      <td>${esc(j.regional_name)}</td>
      <td>${esc(j.uraian)}</td>
      <td class="num">${j.debit ? fmt(j.debit) : '—'}</td>
      <td class="num">${j.credit ? fmt(j.credit) : '—'}</td>
    </tr>`).join('');

  const body = `
    ${pageHead('Rekap Jurnal & Realisasi', `Konsolidasi anggaran dan pemakaian ${monthLabel(d.period)}`,
    `${global ? `<select class="select" id="f-r-region" style="width:210px"><option value="">Semua Regional</option>${state.regionals.map((r) => `<option value="${r.id}" ${String(f.regional_id) === String(r.id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>` : ''}
     <a class="btn btn-outline" href="/api/reports/recap.csv?period=${encodeURIComponent(d.period)}${global && f.regional_id ? `&regional_id=${f.regional_id}` : ''}">${ic('download', 15)} Export Rekap</a>`)}
    <div class="kpi-grid">
      ${kpiCard({ label: 'Anggaran Disetujui', value: rp(totalApproved), sub: `${d.approvedList.length} pengajuan disetujui`, tone: 'accent', icon: 'wallet' })}
      ${kpiCard({ label: 'Realisasi Pemakaian', value: rp(totalReal), sub: `${fmt(d.total.tx)} transaksi jurnal`, tone: 'blue', icon: 'book' })}
      ${kpiCard({ label: 'Sisa Anggaran', value: rp(sisa), sub: sisa < 0 ? 'melebihi anggaran' : 'belum terpakai', tone: sisa < 0 ? 'amber' : 'green', icon: 'target' })}
      ${kpiCard({ label: 'Penyerapan Anggaran', value: `${pct.toFixed(1).replace('.', ',')}%`, sub: `realisasi ${shortRp(totalReal)} dari anggaran`, tone: 'amber', icon: 'chart' })}
    </div>
    <div class="grid grid-2" style="margin-bottom:18px">
      <div class="card">
        <div class="card-head"><div><h3>Penyerapan per Regional</h3><div class="sub">Pemakaian jurnal ${esc(monthLabel(d.period))} · batang = % terhadap anggaran disetujui</div></div></div>
        <div class="card-body">${hbars(d.byRegion.filter((r) => r.type !== 'head_office' || r.credit > 0), { valueKey: 'credit', maxKey: 'approved' })}</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Tren Penerimaan & Pemakaian</h3><div class="sub">6 bulan terakhir</div></div></div>
        <div class="card-body">${trendChart(d.trend, { aKey: 'debit', bKey: 'credit', aLabel: 'Penerimaan', bLabel: 'Pemakaian' })}</div>
      </div>
    </div>
    <div class="card" style="margin-bottom:18px">
      <div class="card-head"><div><h3>Rekap per Regional</h3><div class="sub">Anggaran disetujui vs realisasi jurnal ${esc(monthLabel(d.period))}</div></div></div>
      <div class="table-wrap"><table class="data"><thead><tr>
        <th>Regional</th><th class="right">Anggaran Disetujui</th><th class="right">Realisasi</th><th class="right">Sisa</th><th class="right">Saldo Kas</th><th class="right">Transaksi</th><th>Penyerapan</th>
      </tr></thead><tbody>${regionRows}</tbody>
      <tfoot><tr><td>Total</td><td class="num">${fmt(d.total.approved)}</td><td class="num">${fmt(d.total.credit)}</td><td class="num">${fmt(d.total.approved - d.total.credit)}</td><td class="num">${fmt(d.total.balance)}</td><td class="num">${fmt(d.total.tx)}</td><td></td></tr></tfoot></table></div>
    </div>
    <div class="grid grid-2" style="margin-bottom:18px">
      <div class="card">
        <div class="card-head"><div><h3>Rekap per Grup Akun</h3><div class="sub">14 grup terbesar berdasarkan pemakaian</div></div></div>
        <div class="table-wrap"><table class="data"><thead><tr><th>Kode</th><th>Grup Akun</th><th class="right">Debit</th><th class="right">Kredit</th><th class="right">Trx</th></tr></thead><tbody>${accountRows || '<tr><td colspan="5"><div class="empty">Belum ada data</div></td></tr>'}</tbody></table></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Pengajuan Disetujui</h3><div class="sub">Periode ${esc(monthLabel(d.period))}</div></div></div>
        <div class="table-wrap"><table class="data"><thead><tr><th>No. Pengajuan</th><th>Regional</th><th class="right">Total</th><th class="right">Disetujui</th><th>Tanggal</th></tr></thead>
          <tbody>${approvedRows || '<tr><td colspan="5"><div class="empty">Belum ada pengajuan disetujui</div></td></tr>'}</tbody></table></div>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Jurnal Terbaru</h3><div class="sub">15 transaksi terakhir periode ini</div></div>
        <a class="btn btn-sm btn-outline" href="#/jurnal">Buka jurnal ${ic('arrow', 14)}</a></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>Tanggal</th><th>Regional</th><th>Uraian</th><th class="right">Debit</th><th class="right">Kredit</th></tr></thead><tbody>${recentRows || '<tr><td colspan="5"><div class="empty">Belum ada jurnal</div></td></tr>'}</tbody></table></div>
    </div>`;

  renderPage('rekap', 'Rekap Jurnal', 'Keuangan', body, { period: true });
  qs('#f-r-region')?.addEventListener('change', (e) => { f.regional_id = e.target.value; pageRekap(); });
  document.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
}

/* ================================================================== */
/* Master Proyek                                                       */
/* ================================================================== */
export async function pageMasterProjects() {
  const f = state.ui.masterProjects;
  const params = new URLSearchParams({ limit: '1000' });
  if (f.q) params.set('q', f.q);
  if (f.regional_id) params.set('regional_id', f.regional_id);
  const d = await api(`/api/projects?${params.toString()}`);
  const canManage = ['admin', 'finance'].includes(state.user.role);
  const canSync = state.user.role === 'admin';
  const projects = d.projects || [];
  const regionOptions = state.regionals.map((r) => `<option value="${r.id}" ${String(r.id) === String(f.regional_id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
  const rows = projects.map((p) => `
    <tr>
      <td><div class="cell-main mono">${esc(p.code || '-')}</div><div class="cell-sub">${esc(p.type || '')}</div></td>
      <td><div class="cell-main">${esc(p.purchase_name || '-')}</div><div class="cell-sub">PO ${esc(p.po_number || '-')}</div></td>
      <td>${esc(p.regional || '-')}</td>
      <td class="num">${esc(p.year || '-')}</td>
      <td><div class="cell-main">${esc(p.site || '-')}</div><div class="cell-sub">${esc([p.site_id, p.operator].filter(Boolean).join(' · '))}</div></td>
      <td class="num">${rp(p.amount || 0)}</td>
      <td>${p.status ? `<span class="badge badge-neutral">${esc(p.status)}</span>` : '<span class="muted">—</span>'}</td>
      ${canManage ? `<td class="actions-cell">
        <button class="icon-btn" data-edit-project="${p.id}" title="Ubah proyek">${ic('edit', 15)}</button>
        <button class="icon-btn danger" data-del-project="${p.id}" title="Hapus proyek">${ic('trash', 15)}</button>
      </td>` : ''}
    </tr>`).join('');

  const actions = [
    canManage ? `<button class="btn btn-primary" id="btn-add-project">${ic('plus', 15)} Tambah Proyek</button>` : '',
    canSync ? `<button class="btn btn-outline" id="btn-sync-project">${ic('refresh', 15)} Sinkronkan Excel</button>` : '',
  ].join('');
  const body = `
    ${pageHead('Daftar Proyek', `${projects.length} proyek ditampilkan${f.q || f.regional_id ? ' (hasil filter)' : ''}`, actions)}
    <div class="notice info" style="margin-bottom:16px">${ic('info', 17)}<div>Daftar ini menjadi referensi nama proyek pada pengajuan, jurnal, dan buku besar. ${canManage ? 'Administrator dan Finance dapat menambah, mengubah, atau menghapus proyek.' : 'Hubungi Administrator atau Finance untuk mengubah daftar proyek.'}</div></div>
    <form class="card card-pad" id="project-filter" style="margin-bottom:16px">
      <div class="flex" style="gap:12px;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="min-width:260px;flex:1"><label>Cari Proyek</label><input class="input" id="project-q" value="${esc(f.q)}" placeholder="SO Number, nama proyek, PO, atau site"></div>
        <div class="field" style="min-width:210px"><label>Regional</label><select class="select" id="project-region"><option value="">Semua Regional</option>${regionOptions}</select></div>
        <button class="btn btn-navy" type="submit">${ic('search', 15)} Cari</button>
        <button class="btn btn-outline" type="button" id="btn-reset-project">Reset</button>
      </div>
    </form>
    <div class="card"><div class="table-wrap"><table class="data"><thead><tr>
      <th>SO Number / Jenis</th><th>Nama Proyek / PO</th><th>Regional</th><th class="right">Tahun</th><th>Site / Operator</th><th class="right">Nilai PO</th><th>Status</th>${canManage ? '<th></th>' : ''}
    </tr></thead><tbody>${rows || `<tr><td colspan="${canManage ? 8 : 7}">${emptyState('target', 'Belum ada proyek', 'Tambahkan proyek baru atau ubah filter pencarian.')}</td></tr>`}</tbody></table></div></div>`;

  renderPage('master-project', 'Daftar Proyek', 'Master Data', body, { period: false });
  qs('#project-filter')?.addEventListener('submit', (event) => {
    event.preventDefault();
    f.q = qs('#project-q')?.value.trim() || '';
    f.regional_id = qs('#project-region')?.value || '';
    pageMasterProjects();
  });
  qs('#btn-reset-project')?.addEventListener('click', () => {
    f.q = '';
    f.regional_id = '';
    pageMasterProjects();
  });
  qs('#btn-add-project')?.addEventListener('click', () => projectModal(null));
  qs('#btn-sync-project')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Sinkronkan Daftar Proyek?',
      message: `Data dari sheet "${d.source_sheet || 'daftar proyek'}" akan diperbarui. Proyek yang tidak ada di Excel tetap dipertahankan.`,
      confirmLabel: 'Sinkronkan',
    });
    if (!ok) return;
    const btn = qs('#btn-sync-project');
    if (btn) { btn.disabled = true; btn.textContent = 'Menyinkronkan...'; }
    try {
      const result = await api('/api/projects/sync', { method: 'POST', body: {} });
      toast(`${result.total} proyek berhasil disinkronkan`);
      await pageMasterProjects();
    } catch (err) {
      toast(err.message, 'err');
      if (btn) btn.disabled = false;
    }
  });
  projects.forEach((p) => {
    qs(`[data-edit-project="${p.id}"]`)?.addEventListener('click', () => projectModal(p));
    qs(`[data-del-project="${p.id}"]`)?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Hapus Proyek?',
        message: `${p.code} · ${p.purchase_name} akan dihapus dari daftar referensi. Pengajuan dan jurnal yang sudah menggunakan nama proyek ini tetap tersimpan.`,
        confirmLabel: 'Hapus Proyek',
        danger: true,
      });
      if (!ok) return;
      try {
        await api(`/api/projects/${p.id}`, { method: 'DELETE' });
        toast('Proyek dihapus');
        await pageMasterProjects();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}

function projectModal(row) {
  const isNew = !row;
  openModal({
    title: isNew ? 'Tambah Proyek' : 'Ubah Proyek',
    subtitle: isNew ? 'Tambahkan proyek baru ke daftar referensi' : `${row.code} · ${row.purchase_name}`,
    submitLabel: isNew ? 'Simpan Proyek' : 'Simpan Perubahan',
    wide: true,
    body: `<div class="form-grid cols-2">
      <div class="field"><label>SO Number / Kode Proyek <span class="req">*</span></label><input class="input" name="code" value="${esc(row?.code || '')}" placeholder="SO-2026-001" required></div>
      <div class="field"><label>Nama Proyek <span class="req">*</span></label><input class="input" name="purchase_name" value="${esc(row?.purchase_name || '')}" placeholder="Nama purchase / proyek" required></div>
      <div class="field"><label>Jenis Pekerjaan</label><input class="input" name="type" value="${esc(row?.type || '')}" placeholder="Contoh: Installation"></div>
      <div class="field"><label>Regional</label><input class="input" name="regional" value="${esc(row?.regional || '')}" placeholder="Kode regional, mis. JABAR"></div>
      <div class="field"><label>Tahun</label><input class="input" name="year" value="${esc(row?.year || '')}" placeholder="2026" inputmode="numeric" maxlength="4"></div>
      <div class="field"><label>Purchase Order Number</label><input class="input" name="po_number" value="${esc(row?.po_number || '')}" placeholder="Nomor PO"></div>
      <div class="field"><label>Nama Site</label><input class="input" name="site" value="${esc(row?.site || '')}" placeholder="Nama site"></div>
      <div class="field"><label>Site ID</label><input class="input" name="site_id" value="${esc(row?.site_id || '')}" placeholder="ID site"></div>
      <div class="field"><label>Operator</label><input class="input" name="operator" value="${esc(row?.operator || '')}" placeholder="Nama operator"></div>
      <div class="field"><label>Status Site</label><input class="input" name="status" value="${esc(row?.status || '')}" placeholder="Contoh: Aktif / Selesai"></div>
      <div class="field"><label>Nilai PO (Rp)</label><input class="input input-money" name="amount" value="${row?.amount ? fmt(row.amount) : ''}" placeholder="0" inputmode="numeric"></div>
    </div>`,
    onSubmit: async (form) => {
      const fd = new FormData(form);
      const body = {
        code: String(fd.get('code') || '').trim(),
        purchase_name: String(fd.get('purchase_name') || '').trim(),
        type: String(fd.get('type') || '').trim(),
        regional: String(fd.get('regional') || '').trim().toUpperCase(),
        year: String(fd.get('year') || '').trim(),
        site: String(fd.get('site') || '').trim(),
        site_id: String(fd.get('site_id') || '').trim(),
        operator: String(fd.get('operator') || '').trim(),
        po_number: String(fd.get('po_number') || '').trim(),
        amount: toNum(fd.get('amount')),
        status: String(fd.get('status') || '').trim(),
      };
      if (isNew) await api('/api/projects', { method: 'POST', body });
      else await api(`/api/projects/${row.id}`, { method: 'PUT', body });
      closeModal();
      toast(isNew ? 'Proyek berhasil ditambahkan' : 'Proyek berhasil diperbarui');
      await pageMasterProjects();
    },
  });
}

/* ================================================================== */
/* Master Regional                                                     */
/* ================================================================== */
export async function pageMasterRegional() {
  const d = await api('/api/regionals');
  const rows = d.regionals.map((r) => `
    <tr>
      <td><span class="badge ${r.type === 'head_office' ? 'badge-info' : 'badge-neutral'}">${r.type === 'head_office' ? 'Head Office' : 'Regional'}</span></td>
      <td><div class="cell-main">${esc(r.name)}</div><div class="cell-sub">${esc(r.code)}</div></td>
      <td class="small">${esc(r.cost_center || '-')}</td>
      <td class="small">${esc(r.address || '-')}</td>
      <td class="num">${fmt(r.user_count)}</td>
      <td class="num">${fmt(r.submission_count)}</td>
      <td class="num">${fmt(r.journal_count)}</td>
      <td>${r.active ? '<span class="badge badge-approved"><span class="dot"></span>Aktif</span>' : '<span class="badge badge-neutral">Nonaktif</span>'}</td>
      <td class="actions-cell"><button class="icon-btn" data-edit-region="${r.id}" title="Ubah">${ic('edit', 15)}</button></td>
    </tr>`).join('');

  const body = `
    ${pageHead('Master Regional', `${d.regionals.length} regional terdaftar`, `<button class="btn btn-primary" id="btn-add-region">${ic('plus', 15)} Tambah Regional</button>`)}
    <div class="notice info" style="margin-bottom:16px">${ic('info', 17)}<div>Setiap regional memiliki login, alur approval, dan jurnal pemakaian tersendiri. User regional hanya dapat mengakses data regionalnya.</div></div>
    <div class="card">
      <div class="table-wrap"><table class="data"><thead><tr>
        <th>Tipe</th><th>Regional</th><th>Cost Center</th><th>Alamat</th><th class="right">User</th><th class="right">Pengajuan</th><th class="right">Jurnal</th><th>Status</th><th></th>
      </tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;

  renderPage('master-regional', 'Master Regional', 'Master Data', body, { period: false });
  qs('#btn-add-region')?.addEventListener('click', () => regionModal(null));
  d.regionals.forEach((r) => qs(`[data-edit-region="${r.id}"]`)?.addEventListener('click', () => regionModal(r)));
}

function regionModal(row) {
  const isNew = !row;
  openModal({
    title: isNew ? 'Tambah Regional' : 'Ubah Regional',
    subtitle: isNew ? 'Regional baru beserta alur approval default' : row.name,
    submitLabel: isNew ? 'Simpan Regional' : 'Simpan Perubahan',
    body: `<div class="form-grid cols-2">
      <div class="field"><label>Kode <span class="req">*</span></label><input class="input" name="code" value="${esc(row?.code || '')}" placeholder="JABAR" required ${isNew ? '' : ''}><span class="hint">Huruf kapital / angka, tanpa spasi.</span></div>
      <div class="field"><label>Nama Regional <span class="req">*</span></label><input class="input" name="name" value="${esc(row?.name || '')}" placeholder="Regional Jawa Barat" required></div>
      <div class="field"><label>Tipe</label><select class="select" name="type">
        <option value="regional" ${row?.type !== 'head_office' ? 'selected' : ''}>Regional</option>
        <option value="head_office" ${row?.type === 'head_office' ? 'selected' : ''}>Head Office</option>
      </select></div>
      <div class="field"><label>Cost Center</label><input class="input" name="cost_center" value="${esc(row?.cost_center || '')}" placeholder="0112.01"></div>
      <div class="field" style="grid-column:1 / -1"><label>Alamat</label><input class="input" name="address" value="${esc(row?.address || '')}" placeholder="Kota, Provinsi"></div>
      ${!isNew ? `<div class="field" style="grid-column:1 / -1"><label class="checkline"><input type="checkbox" name="active" ${row.active ? 'checked' : ''}> Regional aktif (dapat digunakan untuk login & transaksi)</label></div>` : ''}
      ${isNew ? `<div class="field" style="grid-column:1 / -1"><label class="checkline"><input type="checkbox" name="copy_approval" checked> Salin alur approval dari Head Office</label></div>` : ''}
    </div>`,
    onSubmit: async (form) => {
      const fd = new FormData(form);
      const body = {
        code: fd.get('code'),
        name: fd.get('name'),
        type: fd.get('type'),
        cost_center: fd.get('cost_center'),
        address: fd.get('address'),
        active: fd.get('active') ? 1 : 0,
        copy_approval: !!fd.get('copy_approval'),
      };
      if (isNew) await api('/api/regionals', { method: 'POST', body });
      else await api(`/api/regionals/${row.id}`, { method: 'PUT', body });
      closeModal();
      toast(isNew ? 'Regional berhasil ditambahkan' : 'Regional diperbarui');
      await pageMasterRegional();
    },
  });
}

/* ================================================================== */
/* Master Pengguna                                                     */
/* ================================================================== */
export async function pageMasterUsers() {
  const d = await api('/api/users?include_inactive=1');
  const rows = d.users.map((u) => `
    <tr>
      <td><div class="flex" style="gap:10px"><div class="avatar soft" style="width:34px;height:34px;font-size:11px">${esc((u.name || '?').split(' ').map((w) => w[0]).slice(0, 2).join(''))}</div>
        <div><div class="cell-main">${esc(u.name)}</div><div class="cell-sub">@${esc(u.username)}</div></div></div></td>
      <td>${roleBadge(u.role)}</td>
      <td>${esc(u.regional_name || '—')}<div class="cell-sub">${esc(u.title || '')}</div></td>
      <td>${u.employee_code ? `<div class="mono small">${esc(u.employee_code)}</div><div class="cell-sub">${esc(u.employee_name || '')}</div>` : '<span class="muted">—</span>'}</td>
      <td class="small">${esc(u.email || '-')}</td>
      <td>${u.active ? '<span class="badge badge-approved"><span class="dot"></span>Aktif</span>' : '<span class="badge badge-neutral">Nonaktif</span>'}</td>
      <td class="actions-cell">
        <button class="icon-btn" data-edit-user="${u.id}" title="Ubah / reset password">${ic('edit', 15)}</button>
        <button class="icon-btn danger" data-del-user="${u.id}" title="Hapus pengguna">${ic('trash', 15)}</button>
      </td>
    </tr>`).join('');

  const roleOrder = ['admin', 'admin_reg', 'regional', 'finance', 'gm_dev', 'gm_ops', 'approver'];
  const counts = roleOrder.map((r) => `${roleLabel(r)}: ${d.users.filter((u) => u.role === r && u.active).length}`).join(' · ');

  const body = `
    ${pageHead('Pengguna & Akses', 'Kelola akun, role, dan pembatasan akses regional', `<button class="btn btn-primary" id="btn-add-user">${ic('plus', 15)} Tambah Pengguna</button>`)}
    <div class="notice info" style="margin-bottom:16px">${ic('shield', 17)}<div><b>Pembatasan akses.</b> <b>Admin Keuangan Regional</b> dan <b>PM Regional</b> hanya melihat & mengubah data regionalnya sendiri. <b>GM Development</b>, <b>GM Operasional</b>, Finance, dan Approver dapat melihat seluruh regional. Administrator memiliki akses penuh. <br><span class="small">${esc(counts)}</span></div></div>
    <div class="card">
      <div class="table-wrap"><table class="data"><thead><tr>
        <th>Nama / Username</th><th>Role</th><th>Regional / Jabatan</th><th>Karyawan / NIP</th><th>Email</th><th>Status</th><th></th>
      </tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;

  renderPage('master-pengguna', 'Pengguna & Akses', 'Master Data', body, { period: false });
  qs('#btn-add-user')?.addEventListener('click', () => userModal(null));
  d.users.forEach((u) => qs(`[data-edit-user="${u.id}"]`)?.addEventListener('click', () => userModal(u)));
  d.users.forEach((u) => qs(`[data-del-user="${u.id}"]`)?.addEventListener('click', () => userDeleteModal(u)));
}

function userDeleteModal(row) {
  const subs = Number(row.submission_count || 0);
  const journals = Number(row.journal_count || 0);
  const impact = [];
  if (subs) impact.push(`<b>${subs} pengajuan</b> yang dibuat akun ini akan dihapus permanen, termasuk rincian dan riwayat persetujuannya.`);
  if (journals) impact.push(`<b>${journals} jurnal</b> yang dicatat akun ini tetap tersimpan, tetapi nama pembuatnya dikosongkan.`);
  impact.push('Akun, hak akses, dan seluruh sesi login dihapus permanen.');

  const { root } = openModal({
    title: 'Hapus Pengguna',
    subtitle: `${row.name} · @${row.username}`,
    hideSubmit: true,
    cancelLabel: 'Batal',
    body: `<div class="notice danger" style="margin-bottom:12px">${ic('alert', 17)}<div>Tindakan ini tidak dapat dibatalkan.</div></div>
      <ul class="small" style="padding-left:20px;display:grid;gap:6px">${impact.map((t) => `<li>${t}</li>`).join('')}</ul>
      ${subs ? `<label class="checkline" style="margin-top:14px;display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="del-ack"> <span>Saya memahami dan ingin menghapus akun beserta ${subs} pengajuannya.</span></label>` : ''}`,
  });

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-primary';
  btn.innerHTML = `${ic('trash', 15)} Hapus Permanen`;
  btn.disabled = subs > 0;
  root.querySelector('#del-ack')?.addEventListener('change', (e) => { btn.disabled = !e.target.checked; });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Menghapus...';
    try {
      await api(`/api/users/${row.id}`, { method: 'DELETE' });
      closeModal();
      toast('Pengguna dihapus');
      await loadPendingCount();
      await pageMasterUsers();
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
      btn.innerHTML = `${ic('trash', 15)} Hapus Permanen`;
    }
  });
  root.querySelector('.modal-foot').appendChild(btn);
}

async function userModal(row) {
  const isNew = !row;
  const [empRes] = await Promise.all([api('/api/employees/master')]);
  const employees = empRes.employees || [];
  let ownMenu = null;
  if (row?.menu_access) {
    try { ownMenu = JSON.parse(row.menu_access); } catch { ownMenu = null; }
  }
  const menuLabels = state.menuLabels || {};
  const menuDefaults = state.menuDefaults || {};
  const menuAdminOnly = state.menuAdminOnly || [];
  const menuKeys = Object.keys(menuLabels);
  const regionOptions = state.regionals.map((r) => `<option value="${r.id}" ${row?.regional_id === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
  const employeeOptions = employees.map((e) => `<option value="${esc(e.code)}" ${row?.employee_code === e.code ? 'selected' : ''}>${esc(e.code)} · ${esc(e.name)}</option>`).join('');

  const menuHtml = (role) => {
    if (role === 'admin') {
      return `<div class="notice info" style="margin:0">${ic('shield', 16)}<div>Administrator selalu memiliki akses ke seluruh menu.</div></div>`;
    }
    const checked = role === row?.role && ownMenu ? ownMenu : (menuDefaults[role] || []);
    return `<div class="menu-checks">${menuKeys.map((key) => {
      const locked = key !== 'dashboard' && menuAdminOnly.includes(key);
      return `<label class="checkline"><input type="checkbox" name="menu_keys" value="${key}" ${checked.includes(key) && !locked ? 'checked' : ''} ${key === 'dashboard' ? 'disabled checked' : ''} ${locked ? 'disabled' : ''}> ${esc(menuLabels[key] || key)}${locked ? ' <span class="muted">(khusus administrator)</span>' : ''}</label>`;
    }).join('')}</div>
      <span class="hint">Dashboard selalu aktif. Hak akses baru berlaku setelah pengguna logout dan login ulang.</span>`;
  };

  const { root, form } = openModal({
    title: isNew ? 'Tambah Pengguna' : 'Ubah Pengguna',
    subtitle: isNew ? 'Akun baru untuk regional / head office' : `@${row.username}`,
    submitLabel: isNew ? 'Simpan Pengguna' : 'Simpan Perubahan',
    wide: true,
    body: `<div class="form-grid cols-2">
      <div class="field"><label>Nama Lengkap <span class="req">*</span></label><input class="input" name="name" value="${esc(row?.name || '')}" required></div>
      <div class="field"><label>Username <span class="req">*</span></label><input class="input" name="username" value="${esc(row?.username || '')}" required><span class="hint">Huruf kecil, angka, titik, atau garis.</span></div>
      <div class="field"><label>Role <span class="req">*</span></label><select class="select" name="role" id="u-role">
        ${['admin_reg', 'regional', 'finance', 'gm_dev', 'gm_ops', 'approver', 'admin'].map((r) => `<option value="${r}" ${row?.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}
      </select></div>
      <div class="field"><label>Regional</label><select class="select" name="regional_id">${regionOptions}</select></div>
      <div class="field"><label>Jabatan</label><input class="input" name="title" value="${esc(row?.title || '')}" placeholder="Kepala Regional / Finance"></div>
      <div class="field"><label>Email</label><input class="input" name="email" type="email" value="${esc(row?.email || '')}"></div>
      <div class="field" style="grid-column:1 / -1"><label>Tautan Karyawan (NIP)</label>
        <select class="select" name="employee_code" id="u-employee"><option value="">— Tidak ditautkan —</option>${employeeOptions}</select>
        <span class="hint">Untuk Approver / pejabat, tautkan ke daftar karyawan agar NIP tampil pada tanda tangan persetujuan.</span></div>
      <div class="field" style="grid-column:1 / -1"><label>Hak Akses Menu</label><div id="u-menu">${menuHtml(row?.role || 'admin_reg')}</div></div>
      <div class="field" style="grid-column:1 / -1"><label>${isNew ? 'Password' : 'Reset Password (opsional)'} ${isNew ? '<span class="req">*</span>' : ''}</label>
        <input class="input" name="password" type="password" ${isNew ? 'required' : ''} placeholder="${isNew ? 'Minimal 6 karakter' : 'Biarkan kosong jika tidak diubah'}"></div>
      ${!isNew ? `<div class="field" style="grid-column:1 / -1"><label class="checkline"><input type="checkbox" name="active" ${row.active ? 'checked' : ''}> Akun aktif</label></div>` : ''}
    </div>`,
    onSubmit: async (formData) => {
      const fd = new FormData(formData);
      const role = fd.get('role');
      const body = {
        name: fd.get('name'),
        username: fd.get('username'),
        role,
        regional_id: fd.get('regional_id') ? Number(fd.get('regional_id')) : null,
        title: fd.get('title'),
        email: fd.get('email'),
        employee_code: fd.get('employee_code') || '',
        password: fd.get('password') || undefined,
        active: fd.get('active') ? 1 : (isNew ? 1 : 0),
      };
      if (role !== 'admin') body.menu_keys = fd.getAll('menu_keys');
      if (isNew) await api('/api/users', { method: 'POST', body });
      else await api(`/api/users/${row.id}`, { method: 'PUT', body });
      closeModal();
      toast(isNew ? 'Pengguna berhasil ditambahkan' : 'Pengguna diperbarui. Minta pengguna login ulang untuk menerapkan hak akses.');
      await loadPendingCount();
      await pageMasterUsers();
    },
  });

  const roleSel = form.querySelector('#u-role');
  const menuWrap = form.querySelector('#u-menu');
  roleSel?.addEventListener('change', () => { menuWrap.innerHTML = menuHtml(roleSel.value); });
  form.querySelector('#u-employee')?.addEventListener('change', (e) => {
    const emp = employees.find((x) => x.code === e.target.value);
    if (!emp) return;
    const nameInput = form.querySelector('[name="name"]');
    const titleInput = form.querySelector('[name="title"]');
    if (!nameInput.value.trim()) nameInput.value = emp.name;
    if (!titleInput.value.trim()) titleInput.value = emp.category || '';
  });
}

/* ================================================================== */
/* Master Alur Approval                                                */
/* ================================================================== */
export async function pageMasterApproval() {
  const regions = state.regionals;
  if (!state.ui.approvalRegion && regions.length) state.ui.approvalRegion = regions[0].id;
  const rid = Number(state.ui.approvalRegion);
  const [stepsRes, usersRes, empRes] = await Promise.all([
    api(`/api/regionals/${rid}/approvers`),
    api('/api/users'),
    api('/api/employees/master'),
  ]);
  const users = usersRes.users;
  const employees = (empRes.employees || [])
    .filter((e) => /^01\..+\..+/.test(String(e.code || '')))
    .sort((a, b) => String(a.code).localeCompare(String(b.code)));
  const usersByEmp = new Map();
  for (const u of users.filter((x) => x.employee_code)) {
    if (!usersByEmp.has(u.employee_code)) usersByEmp.set(u.employee_code, []);
    usersByEmp.get(u.employee_code).push(u);
  }
  let steps = stepsRes.steps.map((s) => ({
    title: s.title, role: s.role, user_id: s.user_id || '',
    employee_code: s.employee_code || '', approver_name: s.approver_name || '',
  }));

  const approverOptions = (step) => {
    const legacy = step.user_id && !step.employee_code
      ? users.find((u) => String(u.id) === String(step.user_id))
      : null;
    const employeeList = employees.map((e) => {
      const accs = usersByEmp.get(e.code) || [];
      const mark = accs.length
        ? ` · ${accs.length > 1 ? `${accs.length} akun` : 'akun'} ${accs.map((a) => a.username).join(', ')}`
        : ' · belum ada akun';
      return `<option value="${esc(e.code)}" ${step.employee_code === e.code ? 'selected' : ''}>${esc(e.code)} — ${esc(e.name)}${e.category ? ` (${esc(e.category)})` : ''}${mark}</option>`;
    }).join('');
    const legacyOption = legacy
      ? `<option value="user:${legacy.id}" selected>${esc(legacy.name)} · akun tanpa NIP</option>`
      : '';
    return `<option value="">Otomatis — semua ${esc(roleLabel(step.role))}</option>${legacyOption}${employeeList}`;
  };

  const paint = () => {
    const wrap = qs('#step-editor');
    if (!wrap) return;
    wrap.innerHTML = steps.map((s, i) => `
      <div class="step-row" data-step="${i}">
        <div class="num-badge">${i + 1}</div>
        <div class="field"><label>Judul Tahap</label><input class="input" data-sf="title" value="${esc(s.title)}" placeholder="Verifikasi Finance HO"></div>
        <div class="field"><label>Role</label><select class="select" data-sf="role">${['admin_reg', 'regional', 'gm_dev', 'gm_ops', 'finance', 'approver', 'admin'].map((r) => `<option value="${r}" ${s.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}</select></div>
        <div class="field"><label>Approver (Daftar Karyawan)</label><select class="select" data-sf="employee_code">${approverOptions(s)}</select></div>
        <button type="button" class="icon-btn danger" data-remove-step="${i}" title="Hapus tahap">${ic('trash', 15)}</button>
      </div>`).join('');
  };

  const editor = `<div class="step-editor" id="step-editor"></div>`;

  const body = `
    ${pageHead('Alur Approval', 'Konfigurasi tahapan persetujuan per regional', `<button class="btn btn-outline" id="btn-add-step">${ic('plus', 15)} Tambah Tahap</button>`)}
    <div class="card" style="margin-bottom:18px">
      <div class="toolbar" style="padding:16px 20px;margin:0;border-bottom:1px solid var(--line)">
        <label class="small strong">Regional</label>
        <select class="select" id="f-appr-region" style="width:260px">
          ${regions.map((r) => `<option value="${r.id}" ${r.id === rid ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}
        </select>
        <span class="small muted">Pengajuan dari regional ini akan mengikuti urutan tahap di bawah.</span>
        <button class="btn btn-primary" id="btn-save-steps" style="margin-left:auto">${ic('check', 15)} Simpan Alur</button>
      </div>
      <div class="card-body">
        ${editor}
        <div class="small muted" style="margin-top:12px">Tahap dijalankan berurutan. Approver dipilih dari <b>Daftar Karyawan</b> (kode 01.xx.xxx). Jika karyawan memiliki akun login (ditandai “akun”), tahap langsung tertuju ke akun tersebut; jika belum, semua pengguna dengan role tahap dapat menyetujui. Opsi “Otomatis” berarti seluruh pengguna dengan role tersebut dapat menyetujui.</div>
      </div>
    </div>
    <div class="notice info">${ic('shield', 17)}<div><b>Alur standar 4 tahap.</b> <b>Dibuat oleh Admin Keuangan Reg</b> (otomatis terisi saat pengajuan diajukan) → <b>Diperiksa oleh PM Regional masing-masing</b> → <b>Diketahui oleh GM Development</b> → <b>Disetujui oleh GM Operasional</b>. Perubahan alur hanya berlaku untuk pengajuan yang diajukan setelah disimpan.</div></div>`;

  renderPage('master-approval', 'Alur Approval', 'Master Data', body, { period: false });
  paint();

  qs('#f-appr-region')?.addEventListener('change', async (e) => {
    state.ui.approvalRegion = Number(e.target.value);
    await pageMasterApproval();
  });

  const editorEl = qs('#step-editor');
  editorEl.addEventListener('input', (e) => {
    const row = e.target.closest('[data-step]');
    if (!row) return;
    const idx = Number(row.dataset.step);
    const field = e.target.dataset.sf;
    if (field === 'title') steps[idx].title = e.target.value;
  });
  editorEl.addEventListener('change', (e) => {
    const row = e.target.closest('[data-step]');
    if (!row) return;
    const idx = Number(row.dataset.step);
    const field = e.target.dataset.sf;
    if (field === 'role') {
      steps[idx].role = e.target.value;
      steps[idx].user_id = '';
      steps[idx].employee_code = '';
      paint();
    }
    if (field === 'employee_code') {
      const value = e.target.value;
      if (value.startsWith('user:')) {
        steps[idx].user_id = value.slice(5);
        steps[idx].employee_code = '';
      } else {
        steps[idx].employee_code = value;
        steps[idx].user_id = '';
      }
    }
  });
  editorEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-step]');
    if (!btn) return;
    if (steps.length <= 1) return toast('Minimal satu tahap approval', 'err');
    steps.splice(Number(btn.dataset.removeStep), 1);
    paint();
  });
  qs('#btn-add-step')?.addEventListener('click', () => {
    if (steps.length >= 5) return toast('Maksimal 5 tahap', 'err');
    steps.push({ title: `Tahap ${steps.length + 1}`, role: 'regional', user_id: '' });
    paint();
  });
  qs('#btn-save-steps')?.addEventListener('click', async () => {
    try {
      const cleaned = steps.filter((s) => s.title.trim());
      if (!cleaned.length) throw new Error('Minimal satu tahap dengan judul');
      await api(`/api/regionals/${rid}/approvers`, { method: 'PUT', body: { steps: cleaned } });
      toast('Alur approval disimpan');
      await pageMasterApproval();
    } catch (err) { toast(err.message, 'err'); }
  });
}

/* ================================================================== */
/* Akun & COA                                                          */
/* ================================================================== */
export async function pageAkun() {
  const isAdmin = state.user.role === 'admin';
  const d = isAdmin ? await api('/api/accounts/summary') : { accounts: state.accounts };
  if (isAdmin) state.accounts = d.accounts.map(({ code, name, header, nature }) => ({ code, name, header, nature }));
  const rows = d.accounts.map((a) => {
    const usage = Number(a.journal_count || 0) + Number(a.item_count || 0) + Number(a.child_count || 0);
    return `<tr data-akun data-search="${esc(`${a.code} ${a.name} ${a.header}`.toLowerCase())}">
      <td class="mono strong">${esc(a.code)}</td>
      <td>${esc(a.name)}</td>
      <td class="small muted">${esc(a.header || '')}</td>
      <td class="small">${esc(a.nature || '')}</td>
      ${isAdmin ? `<td class="small">${usage ? `<span class="badge badge-neutral">${fmt(usage)} pemakaian</span>` : '<span class="muted">Belum dipakai</span>'}</td>
      <td class="actions-cell">
        <button class="icon-btn" data-edit-akun="${esc(a.code)}" title="Ubah akun">${ic('edit', 15)}</button>
        <button class="icon-btn danger" data-del-akun="${esc(a.code)}" title="Hapus akun">${ic('trash', 15)}</button>
      </td>` : ''}
    </tr>`;
  }).join('');

  const body = `
    ${pageHead('Akun & Chart of Accounts', `${d.accounts.length} akun COA PT. Raih Bintang`, isAdmin ? `<button class="btn btn-primary" id="btn-add-akun">${ic('plus', 15)} Tambah Akun</button>` : '')}
    <div class="toolbar">
      <div class="search-box grow" style="max-width:380px">${ic('search', 15)}<input id="q-akun" placeholder="Cari kode atau nama akun..."></div>
      <span class="small muted" id="akun-count" style="margin-left:auto"></span>
    </div>
    <div class="card">
      <div class="table-wrap" style="max-height:calc(100vh - 300px)"><table class="data"><thead><tr><th>Kode Akun</th><th>Nama Akun</th><th>Akun Header</th><th>Tanda</th>${isAdmin ? '<th>Pemakaian</th><th></th>' : ''}</tr></thead>
        <tbody id="akun-rows">${rows || `<tr><td colspan="${isAdmin ? 6 : 4}">${emptyState('activity', 'Belum ada akun', 'Tambahkan akun COA untuk mulai mencatat jurnal.')}</td></tr>`}</tbody></table></div>
    </div>`;
  renderPage('akun', 'Akun & COA', 'Referensi', body, { period: false });

  const search = qs('#q-akun');
  const count = qs('#akun-count');
  const filter = () => {
    const q = search.value.trim().toLowerCase();
    let n = 0;
    document.querySelectorAll('[data-akun]').forEach((tr) => {
      const show = !q || tr.dataset.search.includes(q);
      tr.style.display = show ? '' : 'none';
      if (show) n += 1;
    });
    count.textContent = `${n} akun`;
  };
  search.addEventListener('input', filter);
  filter();

  if (!isAdmin) return;
  qs('#btn-add-akun')?.addEventListener('click', () => accountModal(null));
  document.querySelectorAll('[data-edit-akun]').forEach((b) => b.addEventListener('click', () => {
    const acc = d.accounts.find((x) => x.code === b.dataset.editAkun);
    if (acc) accountModal(acc);
  }));
  document.querySelectorAll('[data-del-akun]').forEach((b) => b.addEventListener('click', async () => {
    const acc = d.accounts.find((x) => x.code === b.dataset.delAkun);
    if (!acc) return;
    const ok = await confirmDialog({
      title: 'Hapus Akun',
      message: `Hapus akun ${acc.code} — ${acc.name}? Akun yang sudah dipakai jurnal / pengajuan tidak dapat dihapus.`,
      confirmLabel: 'Hapus Akun',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(acc.code)}`, { method: 'DELETE' });
      toast('Akun dihapus');
      await pageAkun();
    } catch (err) { toast(err.message, 'err'); }
  }));
}

function accountModal(row) {
  const isNew = !row;
  const headerOptions = state.accounts
    .filter((a) => a.code !== row?.code)
    .map((a) => `<option value="${esc(a.code)}" ${row?.header === a.code ? 'selected' : ''}>${esc(a.code)} · ${esc(a.name)}</option>`)
    .join('');
  openModal({
    title: isNew ? 'Tambah Akun COA' : 'Ubah Akun COA',
    subtitle: isNew ? 'Akun baru untuk jurnal & pengajuan' : `${row.code} · ${row.name}`,
    submitLabel: isNew ? 'Simpan Akun' : 'Simpan Perubahan',
    body: `<div class="form-grid cols-2">
      <div class="field"><label>Kode Akun <span class="req">*</span></label><input class="input" name="code" value="${esc(row?.code || '')}" required placeholder="10-222.02.04"></div>
      <div class="field"><label>Nama Akun <span class="req">*</span></label><input class="input" name="name" value="${esc(row?.name || '')}" required></div>
      <div class="field"><label>Akun Header</label><select class="select" name="header"><option value="">— Tanpa header —</option>${headerOptions}</select></div>
      <div class="field"><label>Tanda / Sifat</label><input class="input" name="nature" value="${esc(row?.nature || '')}" placeholder="Debet / Kredit"></div>
      ${!isNew ? `<div class="field" style="grid-column:1 / -1"><span class="hint">Mengubah kode akun akan memperbarui jurnal dan rincian pengajuan yang memakai kode lama.</span></div>` : ''}
    </div>`,
    onSubmit: async (form) => {
      const fd = new FormData(form);
      const body = {
        code: String(fd.get('code') || '').trim(),
        name: String(fd.get('name') || '').trim(),
        header: String(fd.get('header') || '').trim(),
        nature: String(fd.get('nature') || '').trim(),
      };
      if (isNew) await api('/api/accounts', { method: 'POST', body });
      else await api(`/api/accounts/${encodeURIComponent(row.code)}`, { method: 'PUT', body });
      closeModal();
      toast(isNew ? 'Akun ditambahkan' : 'Akun diperbarui');
      await pageAkun();
    },
  });
}

/* ================================================================== */
/* Pengaturan                                                          */
/* ================================================================== */
export async function pagePengaturan() {
  const s = state.settings;
  const em = s.email || {};
  const body = `
    ${pageHead('Pengaturan Aplikasi', 'Identitas perusahaan, email notifikasi & konfigurasi umum', '')}
    <div class="grid grid-2">
      <div class="card">
        <div class="card-head"><div><h3>Identitas Perusahaan</h3><div class="sub">Tampil pada form cetak & aplikasi</div></div></div>
        <div class="card-body">
          <form id="form-settings" class="form-grid">
            <div class="field"><label>Nama Perusahaan</label><input class="input" name="company_name" value="${esc(s.company_name || '')}"></div>
            <div class="field"><label>Tagline</label><input class="input" name="tagline" value="${esc(s.tagline || '')}"></div>
            <div class="field"><label>Alamat</label><input class="input" name="address" value="${esc(s.address || '')}"></div>
            <div class="field"><label>Nama Aplikasi</label><input class="input" name="app_name" value="${esc(s.app_name || '')}"></div>
            <div class="field" style="grid-column:1 / -1"><label>Folder Nota Google Drive</label>
              <input class="input" name="nota_drive_folder" value="${esc(s.nota_drive_folder || '')}" placeholder="https://drive.google.com/drive/folders/...">
              <span class="hint">Tautan folder arsip nota. Tombol “Folder Nota Drive” pada halaman Jurnal mengarah ke tautan ini.</span>
            </div>
            <div class="form-actions"><button class="btn btn-primary" type="submit">${ic('check', 15)} Simpan Pengaturan</button></div>
          </form>
        </div>
      </div>
      <div class="stack">
        <div class="card card-pad">
          <div class="flex" style="gap:14px"><img src="/logo.png" alt="Logo" style="height:46px"><div><b>${esc(s.company_name || 'PT. RAIH BINTANG')}</b><div class="small muted">${esc(s.tagline || '')}</div></div></div>
          <div class="divider"></div>
          <div class="small muted">Logo perusahaan digunakan pada halaman login, sidebar, form pengajuan, dan dokumen cetak.</div>
        </div>
        <div class="card card-pad">
          <div class="section-title">Informasi Sistem</div>
          <div class="stat-strip" style="gap:18px">
            <div class="item"><div class="l">Aplikasi</div><div class="v" style="font-size:14px">${esc(s.app_name || 'Pengajuan & Jurnal')}</div></div>
            <div class="item"><div class="l">Database</div><div class="v" style="font-size:14px">SQLite (lokal)</div></div>
            <div class="item"><div class="l">Akun COA</div><div class="v" style="font-size:14px">${fmt(state.accounts.length)}</div></div>
          </div>
          <div class="divider"></div>
          <div class="small muted">Data jurnal Head Office diimpor dari file <i>JURNAL LAPORAN KEUANGAN PT. RAIH BINTANG.xlsx</i> (Sep–Nov 2026). Data jurnal regional merupakan contoh untuk demonstrasi.</div>
        </div>
      </div>
    </div>
    <div class="card" style="margin-top:18px">
      <div class="card-head"><div><h3>Notifikasi Email &amp; Approval via Email</h3><div class="sub">Kirim notifikasi pengajuan dan buka approval aman langsung dari email</div></div><span class="badge ${em.enabled ? 'badge-approved' : 'badge-neutral'}"><span class="dot"></span>${em.enabled ? 'Aktif' : 'Nonaktif'}</span></div>
      <div class="card-body">
        <div class="notice info" style="margin-bottom:16px">${ic('info', 17)}<div><b>Alur email.</b> Pemohon menerima konfirmasi saat pengajuan dikirim. Approver aktif menerima tautan approval satu kali yang berlaku sementara. Saat approval selesai, tahap berikutnya diberi tahu dan pemohon menerima kabar persetujuan/penolakan. Tanda tangan approver tetap wajib.</div></div>
        <form id="form-email-settings" class="form-grid">
          <label class="checkline" style="grid-column:1 / -1"><input type="checkbox" name="email_enabled" ${em.enabled ? 'checked' : ''}> Aktifkan pengiriman notifikasi email</label>
          <div class="field"><label>SMTP Host</label><input class="input" name="smtp_host" value="${esc(em.host || '')}" placeholder="smtp.hostinger.com" autocomplete="off"></div>
          <div class="field"><label>Port SMTP</label><input class="input" name="smtp_port" type="number" min="1" max="65535" value="${esc(em.port || 587)}"></div>
          <div class="field"><label>Keamanan SMTP</label><select class="select" name="smtp_security"><option value="starttls" ${em.security === 'starttls' ? 'selected' : ''}>STARTTLS (biasanya port 587)</option><option value="ssl" ${em.security === 'ssl' ? 'selected' : ''}>SSL/TLS (biasanya port 465)</option><option value="none" ${em.security === 'none' ? 'selected' : ''}>Tanpa TLS (hanya jaringan tepercaya)</option></select></div>
          <div class="field"><label>Username SMTP</label><input class="input" name="smtp_username" value="${esc(em.username || '')}" placeholder="email@domain.com" autocomplete="off"></div>
          <div class="field"><label>Password SMTP</label><input class="input" name="smtp_password" type="password" placeholder="${em.password_set ? 'Tersimpan — biarkan kosong jika tidak diubah' : 'Password email / app password'}" autocomplete="new-password"><label class="checkline" style="margin-top:6px"><input type="checkbox" name="clear_smtp_password"> Hapus password tersimpan</label></div>
          <div class="field"><label>Nama Pengirim</label><input class="input" name="email_from_name" value="${esc(em.from_name || 'PT. Raih Bintang')}"></div>
          <div class="field"><label>Email Pengirim</label><input class="input" name="email_from_address" type="email" value="${esc(em.from_address || '')}" placeholder="no-reply@domain.com"></div>
          <div class="field" style="grid-column:1 / -1"><label>URL Aplikasi</label><input class="input" name="app_base_url" value="${esc(em.base_url || '')}" placeholder="https://aplikasi.domain.com"><span class="hint">Wajib untuk tautan approval email. Gunakan URL HTTPS produksi tanpa garis miring di akhir.</span></div>
          <div class="field"><label>Masa Berlaku Tautan Approval (jam)</label><input class="input" name="email_approval_expiry_hours" type="number" min="1" max="168" value="${esc(em.expiry_hours || 72)}"></div>
          <div class="field"><label>Notifikasi Pemohon</label><label class="checkline" style="min-height:42px"><input type="checkbox" name="email_notify_requester" ${em.notify_requester !== false ? 'checked' : ''}> Kirim email saat diajukan, disetujui, atau ditolak</label></div>
          <div class="form-actions" style="grid-column:1 / -1"><button class="btn btn-primary" type="submit">${ic('check', 15)} Simpan Konfigurasi Email</button></div>
        </form>
        <div class="divider"></div>
        <div class="section-title">Tes &amp; Status Pengiriman</div>
        <div class="flex" style="gap:10px;align-items:end;flex-wrap:wrap;margin-top:12px">
          <div class="field" style="flex:1;min-width:240px"><label>Email tujuan pengujian</label><input class="input" id="email-test-to" type="email" value="${esc(state.user?.email || '')}" placeholder="admin@domain.com"></div>
          <button class="btn btn-navy" type="button" id="email-test-btn">${ic('send', 15)} Kirim Email Tes</button>
        </div>
        <div id="email-status" class="small muted" style="margin-top:12px">Memuat status email...</div>
      </div>
    </div>`;
  renderPage('pengaturan', 'Pengaturan', 'Administrasi', body, { period: false });

  qs('#form-settings')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/settings', { method: 'PUT', body: Object.fromEntries(fd.entries()) });
      state.settings = { ...state.settings, ...Object.fromEntries(fd.entries()) };
      toast('Pengaturan disimpan');
      await pagePengaturan();
    } catch (err) { toast(err.message, 'err'); }
  });

  const loadEmailStatus = async () => {
    const box = qs('#email-status');
    if (!box) return;
    try {
      const d = await api('/api/email/status');
      const count = (status) => Number(d.counts.find((x) => x.status === status)?.n || 0);
      const failed = d.recent.find((x) => x.status === 'failed');
      box.innerHTML = `Antrean: <b>${count('pending') + count('sending')}</b> · Terkirim: <b>${count('sent')}</b> · Gagal: <b>${count('failed')}</b>${failed ? `<div class="small" style="color:var(--red);margin-top:5px">Error terakhir: ${esc(failed.last_error || 'tidak diketahui')}</div>` : ''}`;
    } catch (err) { box.textContent = `Gagal memuat status: ${err.message}`; }
  };
  await loadEmailStatus();

  qs('#form-email-settings')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    body.email_enabled = fd.has('email_enabled') ? '1' : '0';
    body.email_notify_requester = fd.has('email_notify_requester') ? '1' : '0';
    body.clear_smtp_password = fd.has('clear_smtp_password') ? '1' : '0';
    const passwordInput = e.target.querySelector('input[name="smtp_password"]');
    const smtpPassword = String(passwordInput?.value || '');
    if (smtpPassword.trim()) body.smtp_password = smtpPassword;
    else delete body.smtp_password;
    if (!em.password_set && !smtpPassword.trim()) {
      toast('Isi Password SMTP terlebih dahulu', 'err');
      return;
    }
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await api('/api/settings', { method: 'PUT', body });
      const saved = await api('/api/settings');
      state.settings = { ...state.settings, ...saved };
      toast('Konfigurasi email disimpan');
      await pagePengaturan();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
  });

  qs('#email-test-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const to = qs('#email-test-to')?.value.trim();
    if (!to) { toast('Isi email tujuan pengujian', 'err'); return; }
    btn.disabled = true;
    btn.textContent = 'Mengirim...';
    try {
      await api('/api/email/test', { method: 'POST', body: { to } });
      toast('Email tes berhasil dikirim');
      await loadEmailStatus();
    } catch (err) { toast(err.message, 'err'); }
    btn.disabled = false;
    btn.innerHTML = `${ic('send', 15)} Kirim Email Tes`;
  });
}

/* ================================================================== */
/* Buku Besar Akun                                                     */
/* ================================================================== */
export async function pageBukuBesarAkun() {
  const f = state.ui.ledgerAkun;
  const global = !['regional', 'admin_reg'].includes(state.user.role);
  const params = new URLSearchParams();
  params.set('period', state.period || state.currentPeriod);
  if (f.regional_id) params.set('regional_id', f.regional_id);
  if (f.account_code) params.set('account_code', f.account_code);
  const d = await api(`/api/reports/ledger-account?${params.toString()}`);
  f.account_code = d.account.code;

  const globalFilter = global
    ? `<select class="select" id="lba-region" style="width:210px"><option value="">Semua Regional</option>${state.regionals.map((r) => `<option value="${r.id}" ${String(f.regional_id) === String(r.id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`
    : '';

  const exportParams = new URLSearchParams();
  exportParams.set('period', d.period);
  if (d.regional_id) exportParams.set('regional_id', d.regional_id);
  exportParams.set('account_code', d.account.code);

  const entries = d.entries.map((r) => `
    <tr>
      <td class="nowrap">${fmtDate(r.date)}<div class="cell-sub">${esc(r.journal_no || '')}</div></td>
      ${global ? `<td>${esc(r.regional_name)}<div class="cell-sub">${esc(r.regional_code)}</div></td>` : ''}
      <td><div class="cell-main">${esc(r.uraian)}</div><div class="cell-sub">${esc(r.keterangan || '')}</div></td>
      <td class="small">${esc(r.penerima || '-')}<div class="cell-sub">${esc(r.employee_code || '')}</div></td>
      <td class="num"><b>${fmt(r.credit)}</b></td>
      <td class="num strong">${fmt(Math.abs(r.balance))}</td>
    </tr>`).join('');

  const body = `
    ${pageHead('Buku Besar Akun', `${d.account.code} — ${d.account.name}${d.account.header_name ? ` · ${d.account.header_name}` : ''} · ${monthLabel(d.period)}`,
    `<a class="btn btn-outline" href="/api/reports/ledger-account.csv?${exportParams.toString()}">${ic('download', 15)} Export CSV</a>`)}
    <div class="kpi-grid">
      ${kpiCard({ label: 'Saldo Awal', value: rp(d.opening), sub: 'saldo sebelum periode', tone: 'blue', icon: 'coins' })}
      ${kpiCard({ label: 'Total Debit', value: rp(d.totals.debit), sub: `${fmt(d.totals.count)} mutasi periode ini`, tone: 'green', icon: 'download' })}
      ${kpiCard({ label: 'Total Kredit', value: rp(d.totals.credit), sub: 'pemakaian / pengeluaran', tone: 'accent', icon: 'wallet' })}
      ${kpiCard({ label: 'Saldo Akhir', value: rp(d.totals.closing), sub: 'saldo berjalan akhir periode', tone: 'amber', icon: 'chart' })}
    </div>
    <div class="card">
      <div class="toolbar" style="padding:14px 18px;margin:0;border-bottom:1px solid var(--line)">
        <label class="small strong">Akun</label>
        <select class="select" id="lba-account" style="width:340px">${accountOptions(d.account.code)}</select>
        ${globalFilter}
        <span class="small muted" style="margin-left:auto">${d.entries.length} baris mutasi</span>
      </div>
      <div class="table-wrap">
        <table class="data"><thead><tr>
          <th>Tanggal / No. Jurnal</th>${global ? '<th>Regional</th>' : ''}<th>Uraian</th><th>Penerima</th>
          <th class="right">Debit</th><th class="right">Kredit</th><th class="right">Saldo</th>
        </tr></thead>
        <tbody>
          <tr><td colspan="${global ? 4 : 3}" style="text-align:right" class="small strong">Saldo awal periode</td><td class="num"></td><td class="num"></td><td class="num strong">${fmt(d.opening)}</td></tr>
          ${entries || `<tr><td colspan="${global ? 7 : 6}" class="muted" style="text-align:center;padding:22px">Belum ada mutasi pada periode ini.</td></tr>`}
        </tbody>
        <tfoot><tr>
          <td colspan="${global ? 4 : 3}" style="text-align:right">Total periode</td>
          <td class="num">${fmt(d.totals.debit)}</td><td class="num">${fmt(d.totals.credit)}</td><td class="num strong">${fmt(d.totals.closing)}</td>
        </tr></tfoot></table>
      </div>
    </div>`;

  renderPage('buku-besar-akun', 'Buku Besar Akun', 'Keuangan', body, { period: true });

  qs('#lba-account')?.addEventListener('change', (e) => {
    f.account_code = e.target.value;
    pageBukuBesarAkun();
  });
  qs('#lba-region')?.addEventListener('change', (e) => {
    f.regional_id = e.target.value;
    f.account_code = '';
    pageBukuBesarAkun();
  });
}

/* ================================================================== */
/* Buku Besar Penerima                                                 */
/* ================================================================== */
export async function pageBukuBesarPenerima() {
  const f = state.ui.ledgerPenerima;
  const global = !['regional', 'admin_reg'].includes(state.user.role);
  const params = new URLSearchParams();
  params.set('period', state.period || state.currentPeriod);
  if (f.regional_id) params.set('regional_id', f.regional_id);
  if (f.employee_code) params.set('employee_code', f.employee_code);
  else if (f.name) params.set('name', f.name);
  const d = await api(`/api/reports/ledger-penerima?${params.toString()}`);
  if (d.selected) {
    if (d.selected.employee_code) { f.employee_code = d.selected.employee_code; f.name = ''; }
    else { f.employee_code = ''; f.name = d.selected.name; }
  }

  const globalFilter = global
    ? `<select class="select" id="lbp-region" style="width:100%"><option value="">Semua Regional</option>${state.regionals.map((r) => `<option value="${r.id}" ${String(f.regional_id) === String(r.id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`
    : '';

  const list = d.recipients.map((r) => `
    <button type="button" class="ledger-item ${d.selected && r.key === d.selected.key ? 'active' : ''}"
      data-code="${esc(r.employee_code || '')}" data-name="${esc(r.employee_code ? '' : r.name)}">
      <div style="min-width:0">
        <div class="li-name">${esc(r.name)}</div>
        <div class="li-cat">${esc(r.category)}${r.employee_code ? ` · ${esc(r.employee_code)}` : ''}</div>
      </div>
      <div class="li-amt">${esc(shortRp(Number(r.credit) || 0))}
        <div class="li-cat">${fmt(r.tx)} transaksi</div>
      </div>
    </button>`).join('') || emptyState('users', 'Belum ada penerima', 'Penerima akan tampil setelah ada transaksi jurnal.');

  const sel = d.selected;
  const exportParams = new URLSearchParams();
  exportParams.set('period', d.period);
  if (d.regional_id) exportParams.set('regional_id', d.regional_id);
  if (sel?.employee_code) exportParams.set('employee_code', sel.employee_code);
  else if (sel) exportParams.set('name', sel.name);

  const ledgerRows = d.entries.map((r) => `
    <tr>
      <td class="nowrap">${fmtDate(r.date)}<div class="cell-sub">${esc(r.journal_no || '')}</div></td>
      <td class="small">${esc(r.account_code || '')}<div class="cell-sub">${esc(r.account_name || '')}</div></td>
      <td><div class="cell-main">${esc(r.uraian)}</div><div class="cell-sub">${esc(r.regional_name || '')}</div></td>
      <td class="num"><b>${fmt(r.credit)}</b></td>
      <td class="num strong">${fmt(Math.abs(r.balance))}</td>
    </tr>`).join('');

  const body = `
    ${pageHead('Buku Besar Penerima', `${sel ? sel.name : 'Pilih penerima'} · ${monthLabel(d.period)} · ${d.recipients.length} penerima`,
    sel ? `<a class="btn btn-outline" href="/api/reports/ledger-penerima.csv?${exportParams.toString()}">${ic('download', 15)} Export CSV</a>` : '')}
    <div class="ledger-layout">
      <div class="card">
        <div class="card-head" style="padding:14px 16px"><div><h3 style="font-size:14px">Daftar Penerima</h3><div class="sub">Karyawan & rekanan</div></div></div>
        <div style="padding:0 12px 12px"><div class="search-box">${ic('search', 15)}<input id="q-penerima" placeholder="Cari nama / kode..." value=""></div></div>
        ${globalFilter ? `<div style="padding:0 12px 12px">${globalFilter}</div>` : ''}
        <div class="ledger-list">${list}</div>
      </div>
      <div class="stack">
        ${sel ? `<div class="kpi-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
          ${kpiCard({ label: 'Pemakaian Sebelumnya', value: rp(Math.abs(sel.opening)), sub: 'sebelum periode ini', tone: 'blue', icon: 'coins' })}
          ${kpiCard({ label: 'Pemakaian Periode', value: rp(sel.period_credit), sub: 'pembayaran ke penerima', tone: 'accent', icon: 'wallet' })}
          ${kpiCard({ label: 'Transaksi', value: fmt(sel.tx), sub: 'baris jurnal periode', tone: 'green', icon: 'book' })}
          ${kpiCard({ label: 'Total s.d. Periode', value: rp(Math.abs(sel.closing)), sub: 'akumulasi pemakaian', tone: 'amber', icon: 'chart' })}
        </div>` : ''}
        <div class="card">
          <div class="card-head"><div><h3>${esc(sel ? sel.name : 'Buku Besar Penerima')}</h3>
            <div class="sub">${esc(sel ? `${sel.category}${sel.employee_code ? ` · ${sel.employee_code}` : ''}` : 'Pilih penerima pada daftar di samping')}</div></div></div>
          <div class="table-wrap">
            ${sel ? `<table class="data"><thead><tr>
              <th>Tanggal / No. Jurnal</th><th>Akun</th><th>Uraian</th>
              <th class="right">Pemakaian (Kredit)</th><th class="right">Akumulasi</th>
            </tr></thead>
            <tbody>
              <tr><td colspan="3" style="text-align:right" class="small strong">Akumulasi pemakaian sebelum periode</td><td class="num"></td><td class="num strong">${fmt(Math.abs(sel.opening))}</td></tr>
              ${ledgerRows || '<tr><td colspan="5" class="muted" style="text-align:center;padding:22px">Belum ada mutasi periode ini.</td></tr>'}
            </tbody>
            <tfoot><tr><td colspan="3" style="text-align:right">Total periode</td><td class="num">${fmt(sel.period_credit)}</td><td class="num strong">${fmt(Math.abs(sel.closing))}</td></tr></tfoot></table>`
    : emptyState('users', 'Belum ada penerima dipilih', 'Pilih penerima dari daftar untuk melihat buku besar.')}
          </div>
        </div>
      </div>
    </div>`;

  renderPage('buku-besar-penerima', 'Buku Besar Penerima', 'Keuangan', body, { period: true });

  qs('#lbp-region')?.addEventListener('change', (e) => {
    f.regional_id = e.target.value;
    f.employee_code = '';
    f.name = '';
    pageBukuBesarPenerima();
  });
  qs('#q-penerima')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll('[data-code]').forEach((el) => {
      const show = !q || el.textContent.toLowerCase().includes(q);
      el.style.display = show ? '' : 'none';
    });
  });
  document.querySelectorAll('[data-code]').forEach((el) => el.addEventListener('click', () => {
    f.employee_code = el.dataset.code || '';
    f.name = el.dataset.code ? '' : (el.dataset.name || '');
    pageBukuBesarPenerima();
  }));
}

/* ================================================================== */
/* Buku Besar Project                                                  */
/* ================================================================== */
export async function pageBukuBesarProject() {
  const f = state.ui.ledgerProject;
  const global = !['regional', 'admin_reg'].includes(state.user.role);
  const params = new URLSearchParams();
  params.set('period', state.period || state.currentPeriod);
  if (f.regional_id) params.set('regional_id', f.regional_id);
  if (f.project_code) params.set('project_code', f.project_code);
  const d = await api(`/api/reports/ledger-project?${params.toString()}`);
  if (d.selected) f.project_code = d.selected.project_code;

  const globalFilter = global
    ? `<select class="select" id="lbj-region" style="width:100%"><option value="">Semua Regional</option>${state.regionals.map((r) => `<option value="${r.id}" ${String(f.regional_id) === String(r.id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`
    : '';

  const list = d.projects.map((p) => `
    <button type="button" class="ledger-item ${d.selected?.project_code === p.project_code ? 'active' : ''}" data-project="${esc(p.project_code)}">
      <div style="min-width:0">
        <div class="li-name">${esc(p.project_name || p.project_code)}</div>
      </div>
      <div class="li-amt">${esc(shortRp(Number(p.credit) || 0))}
        <div class="li-cat">${fmt(p.tx)} transaksi</div>
      </div>
    </button>`).join('') || emptyState('target', 'Belum ada transaksi project', 'Pilih Nama Proyek saat mencatat jurnal agar transaksi masuk ke buku besar project.');

  const sel = d.selected;
  const exportParams = new URLSearchParams();
  exportParams.set('period', d.period);
  if (d.regional_id) exportParams.set('regional_id', d.regional_id);
  if (sel) exportParams.set('project_code', sel.project_code);

  const ledgerRows = d.entries.map((r) => `
    <tr>
      <td class="nowrap">${fmtDate(r.date)}<div class="cell-sub">${esc(r.journal_no || '')}</div></td>
      ${global ? `<td>${esc(r.regional_name)}</td>` : ''}
      <td class="small">${esc(r.account_code || '')}<div class="cell-sub">${esc(r.account_name || '')}</div></td>
      <td><div class="cell-main">${esc(r.uraian)}</div><div class="cell-sub">${esc(r.penerima || '')}${r.keterangan ? ` · ${esc(r.keterangan)}` : ''}</div></td>
      <td class="num">${r.debit ? `<b>${fmt(r.debit)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="num">${r.credit ? `<b>${fmt(r.credit)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="num strong">${fmt(Math.abs(r.balance))}</td>
    </tr>`).join('');

  const meta = sel
    ? [sel.site ? `Site: ${esc(sel.site)}` : '', sel.status ? `Status: ${esc(sel.status)}` : '', sel.year ? `Tahun: ${esc(sel.year)}` : '',
      sel.contract_amount ? `Nilai project: ${rp(sel.contract_amount)}` : ''].filter(Boolean).join(' · ')
    : '';

  const body = `
    ${pageHead('Buku Besar Project', `${sel ? `${sel.project_name} · ${monthLabel(d.period)}` : 'Pilih project'} · ${d.projects.length} project bertransaksi`,
    sel ? `<a class="btn btn-outline" href="/api/reports/ledger-project.csv?${exportParams.toString()}">${ic('download', 15)} Export CSV</a>` : '')}
    ${sel ? `<div class="notice info" style="margin-bottom:16px">${ic('target', 17)}<div><b>${esc(sel.project_name)}</b>${meta ? `<br><span class="small">${meta}</span>` : ''}</div></div>` : ''}
    <div class="ledger-layout">
      <div class="card">
        <div class="card-head" style="padding:14px 16px"><div><h3 style="font-size:14px">Daftar Project</h3><div class="sub">Project dengan transaksi jurnal</div></div></div>
        <div style="padding:0 12px 12px"><div class="search-box">${ic('search', 15)}<input id="q-project" placeholder="Cari nama proyek..." value=""></div></div>
        ${globalFilter ? `<div style="padding:0 12px 12px">${globalFilter}</div>` : ''}
        <div class="ledger-list">${list}</div>
      </div>
      <div class="stack">
        ${sel ? `<div class="kpi-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
          ${kpiCard({ label: 'Saldo Awal', value: rp(sel.opening), sub: 'sebelum periode ini', tone: 'blue', icon: 'coins' })}
          ${kpiCard({ label: 'Penerimaan (Debit)', value: rp(sel.period_debit), sub: 'dana masuk project', tone: 'green', icon: 'download' })}
          ${kpiCard({ label: 'Pemakaian (Kredit)', value: rp(sel.period_credit), sub: 'biaya project periode ini', tone: 'accent', icon: 'wallet' })}
          ${kpiCard({ label: 'Saldo Akhir', value: rp(sel.closing), sub: `${fmt(sel.period_tx)} transaksi periode`, tone: 'amber', icon: 'chart' })}
        </div>` : ''}
        <div class="card">
          <div class="card-head"><div><h3>${esc(sel ? sel.project_name : 'Buku Besar Project')}</h3>
            <div class="sub">${esc(sel ? `${monthLabel(d.period)} · ${fmt(sel.period_tx)} transaksi periode` : 'Pilih project pada daftar di samping')}</div></div></div>
          <div class="table-wrap">
            ${sel ? `<table class="data"><thead><tr>
              <th>Tanggal / No. Jurnal</th>${global ? '<th>Regional</th>' : ''}<th>Akun</th><th>Uraian</th>
              <th class="right">Debit</th><th class="right">Kredit</th><th class="right">Saldo</th>
            </tr></thead>
            <tbody>
              <tr><td colspan="${global ? 4 : 3}" style="text-align:right" class="small strong">Saldo awal periode</td><td class="num"></td><td class="num"></td><td class="num strong">${fmt(sel.opening)}</td></tr>
              ${ledgerRows || `<tr><td colspan="${global ? 7 : 6}" class="muted" style="text-align:center;padding:22px">Belum ada mutasi periode ini.</td></tr>`}
            </tbody>
            <tfoot><tr><td colspan="${global ? 4 : 3}" style="text-align:right">Total periode</td>
              <td class="num">${fmt(sel.period_debit)}</td><td class="num">${fmt(sel.period_credit)}</td><td class="num strong">${fmt(sel.closing)}</td>
            </tr></tfoot></table>`
    : emptyState('target', 'Belum ada project dipilih', 'Pilih project dari daftar untuk melihat buku besar.')}
          </div>
        </div>
      </div>
    </div>`;

  renderPage('buku-besar-project', 'Buku Besar Project', 'Keuangan', body, { period: true });

  qs('#lbj-region')?.addEventListener('change', (e) => {
    f.regional_id = e.target.value;
    f.project_code = '';
    pageBukuBesarProject();
  });
  qs('#q-project')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll('[data-project]').forEach((el) => {
      el.style.display = !q || el.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
  document.querySelectorAll('[data-project]').forEach((el) => el.addEventListener('click', () => {
    f.project_code = el.dataset.project || '';
    pageBukuBesarProject();
  }));
}

/* ================================================================== */
/* Rincian Pemakaian Bulanan                                           */
/* ================================================================== */
export async function pageRincianPemakaian() {
  const f = state.ui.pemakaian;
  const global = !['regional', 'admin_reg'].includes(state.user.role);
  if (!f.year) f.year = (state.period || state.currentPeriod || '').slice(0, 4);
  const params = new URLSearchParams();
  params.set('year', f.year);
  if (f.month) params.set('month', f.month);
  if (f.regional_id) params.set('regional_id', f.regional_id);
  const d = await api(`/api/reports/monthly-usage?${params.toString()}`);
  f.month = d.month;
  f.year = d.year;

  const years = [...new Set(state.periods.map((p) => p.value.slice(0, 4)).concat([d.year, state.currentPeriod.slice(0, 4)]))].sort().reverse();
  const regionSel = global
    ? `<select class="select" id="rp-region" style="width:200px"><option value="">Semua Regional</option>${state.regionals.map((r) => `<option value="${r.id}" ${String(f.regional_id) === String(r.id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`
    : '';
  const yearSel = `<select class="select" id="rp-year" style="width:110px">${years.map((y) => `<option value="${y}" ${y === d.year ? 'selected' : ''}>${y}</option>`).join('')}</select>`;
  const monthSel = `<select class="select" id="rp-month" style="width:150px">${d.months.map((m) => `<option value="${m.value}" ${m.value === d.month ? 'selected' : ''}>${esc(monthLabel(m.value))}</option>`).join('')}</select>`;

  const selMonth = d.months.find((m) => m.value === d.month) || { credit: 0, tx: 0 };
  const exportParams = new URLSearchParams();
  exportParams.set('year', d.year);
  exportParams.set('month', d.month);
  if (d.regional_id) exportParams.set('regional_id', d.regional_id);

  const headCells = d.months.map((m) => `<th class="right ${m.value === d.month ? 'col-sel' : ''}">${esc(m.label)}</th>`).join('');
  const matrixRows = d.byAccount.map((a) => `
    <tr>
      <td class="mono strong" style="white-space:nowrap">${esc(a.code)}</td>
      <td>${esc(a.name)}<div class="cell-sub">${esc(a.header || '')}</div></td>
      ${d.months.map((m) => {
    const v = a.months[m.value.slice(5, 7)] || 0;
    return `<td class="num ${m.value === d.month ? 'col-sel' : ''}">${v ? fmt(v) : '<span class="muted">—</span>'}</td>`;
  }).join('')}
      <td class="num strong">${fmt(a.total)}</td>
    </tr>`).join('');

  const detailRows = d.detail.map((r) => `
    <tr>
      <td class="nowrap">${fmtDate(r.date)}<div class="cell-sub">${esc(r.journal_no || '')}</div></td>
      <td class="small">${esc(r.account_code || '')}<div class="cell-sub">${esc(r.account_name)}</div></td>
      <td><div class="cell-main">${esc(r.uraian)}</div><div class="cell-sub">${esc(r.penerima || '')}</div></td>
      <td class="num"><b>${fmt(r.credit)}</b></td>
    </tr>`).join('');

  const body = `
    ${pageHead('Rincian Pemakaian Bulanan', `Pemakaian kas per akun dan per bulan · ${d.year}`,
    `<a class="btn btn-outline" href="/api/reports/monthly-usage.csv?${exportParams.toString()}">${ic('download', 15)} Export CSV</a>`)}
    <div class="kpi-grid">
      ${kpiCard({ label: 'Pemakaian Tahun Ini', value: rp(d.totals.credit), sub: `${fmt(d.totals.tx)} transaksi`, tone: 'accent', icon: 'wallet' })}
      ${kpiCard({ label: `Pemakaian ${monthLabel(d.month)}`, value: rp(selMonth.credit), sub: `${fmt(selMonth.tx)} transaksi bulan ini`, tone: 'blue', icon: 'calendar' })}
      ${kpiCard({ label: 'Penerimaan Tahun Ini', value: rp(d.totals.debit), sub: 'dana masuk (debit)', tone: 'green', icon: 'download' })}
      ${kpiCard({ label: 'Akun Terpakai', value: fmt(d.totals.accounts), sub: 'akun dengan pemakaian', tone: 'amber', icon: 'activity' })}
    </div>
    <div class="card" style="margin-bottom:18px">
      <div class="card-head"><div><h3>Tren Bulanan</h3><div class="sub">Penerimaan vs pemakaian ${d.year}</div></div></div>
      <div class="card-body">${trendChart(d.months, { aKey: 'debit', bKey: 'credit', aLabel: 'Penerimaan', bLabel: 'Pemakaian' })}</div>
    </div>
    <div class="card" style="margin-bottom:18px">
      <div class="toolbar" style="padding:14px 18px;margin:0;border-bottom:1px solid var(--line)">
        <label class="small strong">Tahun</label>${yearSel}
        <label class="small strong">Bulan</label>${monthSel}
        ${regionSel}
        <span class="small muted" style="margin-left:auto">Kolom bulan terpilih disorot</span>
      </div>
      <div class="table-wrap">
        <table class="data matrix"><thead><tr>
          <th>Kode</th><th>Nama Akun</th>${headCells}<th class="right">Total</th>
        </tr></thead>
        <tbody>${matrixRows || `<tr><td colspan="15" class="muted" style="text-align:center;padding:22px">Belum ada pemakaian pada tahun ini.</td></tr>`}</tbody>
        <tfoot><tr>
          <td colspan="2" style="text-align:right">Total pemakaian</td>
          ${d.months.map((m) => `<td class="num ${m.value === d.month ? 'col-sel' : ''}">${m.credit ? fmt(m.credit) : '<span class="muted">—</span>'}</td>`).join('')}
          <td class="num strong">${fmt(d.totals.credit)}</td>
        </tr></tfoot></table>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Rincian Transaksi ${esc(monthLabel(d.month))}</h3><div class="sub">${d.detail.length} transaksi pemakaian</div></div></div>
      <div class="table-wrap">
        ${d.detail.length ? `<table class="data"><thead><tr>
          <th>Tanggal / No. Jurnal</th><th>Akun</th><th>Uraian / Penerima</th><th class="right">Kredit</th>
        </tr></thead><tbody>${detailRows}</tbody>
        <tfoot><tr><td colspan="3" style="text-align:right">Total ${esc(monthLabel(d.month))}</td><td class="num strong">${fmt(selMonth.credit)}</td></tr></tfoot></table>`
    : emptyState('chart', 'Belum ada pemakaian', 'Tidak ada transaksi pemakaian pada bulan ini.')}
      </div>
    </div>`;

  renderPage('rincian-pemakaian', 'Rincian Pemakaian', 'Keuangan', body, { period: false });

  qs('#rp-region')?.addEventListener('change', (e) => { f.regional_id = e.target.value; pageRincianPemakaian(); });
  qs('#rp-year')?.addEventListener('change', (e) => { f.year = e.target.value; f.month = ''; pageRincianPemakaian(); });
  qs('#rp-month')?.addEventListener('change', (e) => { f.month = e.target.value; pageRincianPemakaian(); });
}

/* ================================================================== */
/* Daftar Karyawan                                                     */
/* ================================================================== */
export async function pageKaryawan() {
  const f = state.ui.karyawan;
  const isAdmin = state.user.role === 'admin';
  const params = new URLSearchParams();
  params.set('prefix', '01');
  if (state.period) params.set('period', state.period);
  const [d, master] = await Promise.all([
    api(`/api/employees?${params.toString()}`),
    isAdmin ? api('/api/employees/master').catch(() => ({ employees: [] })) : Promise.resolve({ employees: [] }),
  ]);
  const masterRows = master.employees || [];
  const masterByKey = new Map();
  for (const m of masterRows) {
    const key = `${m.code}__${String(m.name).toLowerCase()}`;
    if (!masterByKey.has(key)) masterByKey.set(key, m);
  }
  const totalDebit = d.employees.reduce((a, b) => a + (Number(b.debit) || 0), 0);
  const totalCredit = d.employees.reduce((a, b) => a + (Number(b.credit) || 0), 0);

  const rows = d.employees.map((e) => {
    const masterRow = masterByKey.get(`${e.code}__${String(e.name).toLowerCase()}`);
    return `
    <tr data-emp data-search="${esc(`${e.code} ${e.name} ${e.category}`.toLowerCase())}" data-cat="${esc(e.category || '')}">
      <td class="mono strong" style="white-space:nowrap">${esc(e.code)}</td>
      <td><div class="cell-main">${esc(e.name)}</div><div class="cell-sub">${esc([e.category, masterRow?.position].filter(Boolean).join(' · '))}</div></td>
      <td class="num">${e.debit ? `<b style="color:var(--green)">${fmt(e.debit)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="num">${e.credit ? `<b>${fmt(e.credit)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="num">${fmt(e.tx)}</td>
      <td class="small nowrap">${e.last_date ? fmtDate(e.last_date) : '—'}</td>
      <td class="actions-cell">
        <button class="btn btn-sm btn-outline" data-ledger="${esc(e.code)}">${ic('book', 13)} Buku besar</button>
        ${isAdmin && masterRow ? `<button class="icon-btn" data-edit-emp="${masterRow.id}" title="Ubah karyawan">${ic('edit', 15)}</button>
        <button class="icon-btn danger" data-del-emp="${masterRow.id}" data-emp-name="${esc(e.name)}" title="Hapus karyawan">${ic('trash', 15)}</button>` : ''}
      </td>
    </tr>`;
  }).join('');

  const body = `
    ${pageHead('Daftar Karyawan', `${d.employees.length} karyawan terhubung ke penerimaan & pemakaian jurnal${state.period ? ` · ${monthLabel(state.period)}` : ''}`,
      isAdmin ? `<button class="btn btn-primary" id="btn-add-emp">${ic('plus', 15)} Tambah Karyawan</button>` : '')}
    <div class="kpi-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      ${kpiCard({ label: 'Total Karyawan', value: fmt(d.employees.length), sub: `${d.categories.length} kategori jabatan`, tone: 'blue', icon: 'users' })}
      ${kpiCard({ label: 'Penerimaan via Karyawan', value: rp(totalDebit), sub: 'dana diterima karyawan', tone: 'green', icon: 'download' })}
      ${kpiCard({ label: 'Pemakaian via Karyawan', value: rp(totalCredit), sub: 'pengeluaran melalui karyawan', tone: 'accent', icon: 'wallet' })}
      ${kpiCard({ label: 'Transaksi Terhubung', value: fmt(d.employees.reduce((a, b) => a + (Number(b.tx) || 0), 0)), sub: 'baris jurnal dengan karyawan', tone: 'amber', icon: 'book' })}
    </div>
    <div class="notice info" style="margin-bottom:16px">${ic('info', 17)}<div><b>Terhubung ke jurnal.</b> Pilih karyawan pada form <b>Catat Jurnal</b> bagian Penerima agar transaksi otomatis masuk ke Buku Besar Penerima. Klik <b>Buku besar</b> untuk melihat mutasi per karyawan.${isAdmin ? ' Administrator dapat menambah, mengubah, dan menghapus data karyawan di halaman ini.' : ''}</div></div>
    <div class="toolbar">
      <div class="search-box grow" style="max-width:360px">${ic('search', 15)}<input id="q-karyawan" placeholder="Cari nama, kode, atau jabatan..." value="${esc(f.q)}"></div>
      <select class="select" id="f-kategori" style="width:250px"><option value="">Semua kategori</option>${d.categories.map((c) => `<option value="${esc(c)}" ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <span class="small muted" id="emp-count" style="margin-left:auto"></span>
    </div>
    <div class="card">
      <div class="table-wrap" style="max-height:calc(100vh - 380px)"><table class="data"><thead><tr>
        <th>Kode</th><th>Nama / Jabatan</th><th class="right">Penerimaan</th><th class="right">Pemakaian</th><th class="right">Transaksi</th><th>Terakhir</th><th></th>
      </tr></thead><tbody id="emp-rows">${rows || `<tr><td colspan="7">${emptyState('users', 'Belum ada karyawan', 'Data karyawan belum tersedia.')}</td></tr>`}</tbody></table></div>
    </div>`;

  renderPage('karyawan', 'Daftar Karyawan', 'Referensi', body, { period: true });

  const apply = () => {
    const q = qs('#q-karyawan').value.trim().toLowerCase();
    const cat = qs('#f-kategori').value;
    let n = 0;
    document.querySelectorAll('[data-emp]').forEach((tr) => {
      const show = (!q || tr.dataset.search.includes(q)) && (!cat || tr.dataset.cat === cat);
      tr.style.display = show ? '' : 'none';
      if (show) n += 1;
    });
    qs('#emp-count').textContent = `${n} karyawan`;
  };
  qs('#q-karyawan')?.addEventListener('input', (e) => { f.q = e.target.value; apply(); });
  qs('#f-kategori')?.addEventListener('change', (e) => { f.category = e.target.value; apply(); });
  document.querySelectorAll('[data-ledger]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    state.ui.ledgerPenerima.employee_code = b.dataset.ledger;
    state.ui.ledgerPenerima.name = '';
    location.hash = '#/buku-besar-penerima';
  }));
  apply();

  if (!isAdmin) return;
  qs('#btn-add-emp')?.addEventListener('click', () => employeeModal(null));
  document.querySelectorAll('[data-edit-emp]').forEach((b) => b.addEventListener('click', () => {
    const row = masterRows.find((x) => String(x.id) === b.dataset.editEmp);
    if (row) employeeModal(row);
  }));
  document.querySelectorAll('[data-del-emp]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.delEmp;
    const ok = await confirmDialog({
      title: 'Hapus Karyawan',
      message: `Hapus data karyawan ${b.dataset.empName}? Data yang sudah terhubung ke jurnal tidak dapat dihapus.`,
      confirmLabel: 'Hapus Karyawan',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/employees/${id}`, { method: 'DELETE' });
      toast('Data karyawan dihapus');
      await pageKaryawan();
    } catch (err) { toast(err.message, 'err'); }
  }));
}

function employeeModal(row) {
  const isNew = !row;
  openModal({
    title: isNew ? 'Tambah Karyawan' : 'Ubah Karyawan',
    subtitle: isNew ? 'Data karyawan / penerima jurnal' : `${row.code} · ${row.name}`,
    submitLabel: isNew ? 'Simpan Karyawan' : 'Simpan Perubahan',
    body: `<div class="form-grid cols-2">
      <div class="field"><label>Kode / NIP</label><input class="input" name="code" value="${esc(row?.code || '')}" placeholder="Kosongkan untuk kode otomatis"><span class="hint">Otomatis: 01.99.xxx</span></div>
      <div class="field"><label>Nama Lengkap <span class="req">*</span></label><input class="input" name="name" value="${esc(row?.name || '')}" required></div>
      <div class="field"><label>Jabatan / Kategori</label><input class="input" name="category" value="${esc(row?.category || '')}" placeholder="Staff / Kepala Bagian"></div>
      <div class="field"><label>Posisi</label><input class="input" name="position" value="${esc(row?.position || '')}" placeholder="Area Finance"></div>
      <div class="field"><label>Telepon</label><input class="input" name="phone" value="${esc(row?.phone || '')}" placeholder="08xx..."></div>
      ${!isNew ? `<div class="field" style="grid-column:1 / -1"><span class="hint">Karyawan ini terhubung ke ${fmt(row.tx || 0)} baris jurnal. Mengubah kode akan memperbarui tautan jurnal.</span></div>` : ''}
    </div>`,
    onSubmit: async (form) => {
      const fd = new FormData(form);
      const body = {
        code: String(fd.get('code') || '').trim(),
        name: String(fd.get('name') || '').trim(),
        category: String(fd.get('category') || '').trim(),
        position: String(fd.get('position') || '').trim(),
        phone: String(fd.get('phone') || '').trim(),
      };
      if (isNew) await api('/api/employees', { method: 'POST', body });
      else await api(`/api/employees/${row.id}`, { method: 'PUT', body });
      closeModal();
      toast(isNew ? 'Karyawan ditambahkan' : 'Data karyawan diperbarui');
      await pageKaryawan();
    },
  });
}
