/* ============================================================
   Halaman administrator — import & kosongkan jurnal/pengajuan
   ============================================================ */
import {
  state, api, ic, esc, fmt, rp, fmtDate, fmtDateTime, monthLabel, kpiCard, pageHead, renderPage,
  toast, confirmDialog, loadPendingCount,
} from './core.js';

const qs = (sel, root = document) => root.querySelector(sel);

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

/* ================================================================== */
/* Import Jurnal Excel                                                 */
/* ================================================================== */

export async function pageImportJurnal() {
  const regionOptions = state.regionals.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
  const body = `
    ${pageHead('Import Jurnal Excel', 'Unggah transaksi jurnal pemakaian dari file Excel / CSV', `<a class="btn btn-outline" href="/api/admin/journals/import-template.csv">${ic('download', 15)} Unduh Template</a>`)}
    <div class="notice info" style="margin-bottom:16px">${ic('info', 17)}<div><b>Format yang didukung:</b> .xlsx dan .csv (maksimal 10 MB, 5.000 baris). Kolom wajib <b>Tanggal</b> dan <b>Uraian</b>. Kolom lain: Regional, Kode Akun, Penerima, Kode Karyawan, Metode, Jenis, Debit, Kredit, Jumlah, Keterangan, No Jurnal. Regional dapat dipilih sebagai default di bawah.</div></div>
    <div class="grid grid-2" style="align-items:start">
      <div class="card">
        <div class="card-head"><div><h3>Unggah File</h3><div class="sub">Data akan dipreview sebelum disimpan</div></div></div>
        <div class="card-body">
          <div class="field" style="margin-bottom:14px"><label>Regional Default</label>
            <select class="select" id="imp-region"><option value="">— Ikuti kolom Regional di file —</option>${regionOptions}</select>
            <span class="hint">Dipakai jika baris tidak memiliki kolom / nilai Regional.</span>
          </div>
          <div class="drop-zone" id="drop-zone" tabindex="0">
            <div class="dz-icon">${ic('download', 34)}</div>
            <h4>Klik atau seret file ke sini</h4>
            <div class="small muted">Template .csv / .xlsx · maks 10 MB</div>
            <input type="file" id="imp-file" accept=".xlsx,.csv,text/csv" style="display:none">
          </div>
          <div id="imp-file-info" class="small muted" style="margin-top:10px"></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Petunjuk Penting</h3><div class="sub">Agar import berhasil</div></div></div>
        <div class="card-body">
          <ol class="small" style="margin:0;padding-left:18px;line-height:1.9">
            <li>Gunakan template agar nama kolom dikenali otomatis.</li>
            <li>Tanggal: <b>dd/mm/yyyy</b>, <b>yyyy-mm-dd</b>, atau tanggal Excel.</li>
            <li>Jumlah: angka polos (1500000) atau format Rp 1.500.000.</li>
            <li>Isi <b>Debit</b> ATAU <b>Kredit</b> (bukan keduanya). Jika hanya Jumlah, gunakan kolom Jenis.</li>
            <li>Kode Akun, Regional, dan Kode Karyawan harus sudah terdaftar di aplikasi.</li>
            <li>Daftar <b>Nama Proyek</b> pada jurnal diambil dari sheet <b>daftar proyek</b> file Excel sumber.</li>
            <li>Baris yang error tidak akan diimpor dan ditampilkan pada preview.</li>
          </ol>
        </div>
      </div>
    </div>
    <div class="card" style="margin-top:18px">
      <div class="card-head">
        <div><h3>Muat Ulang Data Excel</h3><div class="sub">File yang pernah diimpor dapat dimuat ulang ke preview tanpa unggah ulang</div></div>
        <button class="btn btn-sm btn-outline" id="btn-project-sync">${ic('refresh', 14)} Sinkron Nama Proyek</button>
        <button class="btn btn-sm btn-outline" id="btn-history-refresh">${ic('refresh', 14)} Muat Ulang Daftar</button>
      </div>
      <div class="card-body" id="imp-history"><div class="small muted">Memuat riwayat file...</div></div>
    </div>
    <input type="file" id="imp-swap-file" accept=".xlsx,.xlsm,.csv" style="display:none">
    <div id="imp-preview" style="margin-top:18px"></div>`;

  renderPage('import-jurnal', 'Import Jurnal Excel', 'Master Data', body, { period: false });

  const fileInput = qs('#imp-file');
  const drop = qs('#drop-zone');
  const info = qs('#imp-file-info');
  const preview = qs('#imp-preview');
  const historyWrap = qs('#imp-history');
  const swapInput = qs('#imp-swap-file');
  let current = null;
  let upload = null;
  let swapTarget = null;
  let historyFiles = [];

  const openPicker = () => fileInput.click();
  drop.addEventListener('click', openPicker);
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') openPicker(); });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('dragover'); }));
  drop.addEventListener('drop', (e) => {
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  });
  fileInput.addEventListener('change', () => { if (fileInput.files?.[0]) handleFile(fileInput.files[0]); });

  async function handleFile(file) {
    if (file.size > 10 * 1024 * 1024) return toast('Ukuran file maksimal 10 MB', 'err');
    info.textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB — membaca...`;
    preview.innerHTML = '';
    try {
      const content = await readFileBase64(file);
      const payload = {
        filename: file.name,
        content,
        regional_id: qs('#imp-region').value ? Number(qs('#imp-region').value) : null,
      };
      const result = await api('/api/admin/journals/import/preview', { method: 'POST', body: payload });
      current = result;
      upload = payload;
      info.textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB`;
      renderPreview(result);
    } catch (err) {
      info.textContent = `${file.name} · gagal dibaca`;
      preview.innerHTML = `<div class="notice danger">${ic('alert', 17)}<div>${esc(err.message)}</div></div>`;
    }
  }

  function renderPreview(result) {
    const rows = result.rows || [];
    const replaceMode = !!result.replace;
    const rep = result.replace || null;
    const tableRows = rows.map((r) => {
      const bad = r.errors && r.errors.length;
      return `<tr class="${bad ? 'row-error' : ''}">
        <td class="mono">${r.row}</td>
        <td class="nowrap">${esc(r.date || '—')}</td>
        <td class="small">${esc(r.regional_code || r.regional_name || '—')}</td>
        <td class="small">${esc(r.account_code)}<div class="cell-sub">${esc(r.account_name)}</div></td>
        <td class="small">${esc(r.uraian)}</td>
        <td class="small">${esc(r.penerima || '—')}${r.employee_code ? `<div class="cell-sub mono">${esc(r.employee_code)}</div>` : ''}</td>
        <td class="small nowrap">${r.flow === 'debit' ? '<span class="badge badge-info">Debit</span>' : '<span class="badge badge-neutral">Kredit</span>'}</td>
        <td class="num nowrap">${fmt(r.amount)}</td>
        <td class="small">${bad ? `<span style="color:var(--red)">${esc(r.errors.join('; '))}</span>` : '<span class="badge badge-approved"><span class="dot"></span>Valid</span>'}</td>
      </tr>`;
    }).join('');
    const scopeRows = (rep?.by_regional || []).map((r) => `<tr>
      <td>${esc(r.regional_name || '—')}<div class="cell-sub mono">${esc(r.regional_code || '')}</div></td>
      <td class="small nowrap">${esc(r.from || '—')}</td>
      <td class="small nowrap">${esc(r.to || '—')}</td>
      <td class="num">${fmt(r.count)}</td>
      <td class="num">${rp(r.debit)}</td>
      <td class="num">${rp(r.credit)}</td>
    </tr>`).join('');
    const replaceNotice = replaceMode ? `<div class="notice danger" style="margin-bottom:14px">${ic('alert', 17)}<div><b>Mode ganti data.</b> ${fmt(rep?.total_count || 0)} jurnal lama pada cakupan regional dan rentang tanggal file ini akan dihapus permanen, lalu diganti dengan ${fmt(result.valid)} baris dari file. Nota yang menempel pada jurnal lama ikut terhapus. Data di luar cakupan tidak berubah.</div></div>` : '';
    const historyNotice = !replaceMode && result.history_id ? `<div class="notice info" style="margin-bottom:14px">${ic('refresh', 17)}<div><b>File dimuat ulang dari riwayat import${result.sheet_name ? ` (sheet ${esc(result.sheet_name)})` : ''}.</b> Baris yang sama dengan jurnal yang sudah ada akan dilewati otomatis, sehingga aman dimuat ulang kapan saja. Untuk mengganti data lama, gunakan tombol <b>Ganti Data</b>.</div></div>` : '';
    const replaceBlock = replaceMode ? `
      <div class="table-wrap" style="margin-bottom:14px"><table class="data"><thead><tr>
        <th>Regional</th><th>Dari Tanggal</th><th>Sampai Tanggal</th><th class="right">Jurnal Lama</th><th class="right">Debit</th><th class="right">Kredit</th>
      </tr></thead><tbody>${scopeRows || '<tr><td colspan="6" class="muted">Tidak ada jurnal lama pada cakupan file.</td></tr>'}</tbody></table></div>
      <div class="field" style="max-width:360px;margin-bottom:14px">
        <label>Ketik <b>GANTI</b> untuk mengaktifkan tombol ganti data</label>
        <input class="input confirm-input" id="replace-confirm" placeholder="GANTI" autocomplete="off">
      </div>` : '';

    preview.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div><h3>Preview Import</h3><div class="sub">Header terdeteksi pada baris ${fmt(result.header_row)} · ${esc(result.filename || '')}${replaceMode ? ' · Mode Ganti Data' : ''}</div></div>
          <div class="flex" style="gap:8px;flex-wrap:wrap">
            ${replaceMode ? '' : `<button class="btn btn-outline" id="btn-switch-replace">${ic('alert', 15)} Ganti Data</button>`}
            <button class="btn btn-primary" id="btn-do-import" ${result.valid && !replaceMode ? '' : 'disabled'}>${ic(replaceMode ? 'refresh' : 'check', 15)} ${replaceMode ? `Ganti Data (${fmt(result.valid)} Baris)` : `Import ${fmt(result.valid)} Baris Valid`}</button>
          </div>
        </div>
        <div class="card-body">
          ${replaceNotice}${historyNotice}
          <div class="kpi-grid" style="grid-template-columns:repeat(${replaceMode ? 4 : 3},minmax(0,1fr));margin-bottom:14px">
            ${kpiCard({ label: 'Total Baris', value: fmt(result.total), sub: result.truncated ? 'preview 500 baris pertama' : 'seluruh baris file', tone: 'blue', icon: 'file' })}
            ${kpiCard({ label: 'Valid', value: fmt(result.valid), sub: 'siap diimpor', tone: 'green', icon: 'check' })}
            ${kpiCard({ label: 'Error', value: fmt(result.invalid), sub: 'tidak akan diimpor', tone: 'accent', icon: 'alert' })}
            ${replaceMode ? kpiCard({ label: 'Jurnal Lama Diganti', value: fmt(rep?.total_count || 0), sub: 'akan dihapus permanen', tone: 'amber', icon: 'trash' }) : ''}
          </div>
          ${replaceBlock}
          <div class="table-wrap import-table"><table class="data"><thead><tr>
            <th>Baris</th><th>Tanggal</th><th>Regional</th><th>Akun</th><th>Uraian</th><th>Penerima</th><th>Jenis</th><th class="right">Jumlah</th><th>Status</th>
          </tr></thead><tbody>${tableRows || '<tr><td colspan="9" class="muted">Tidak ada baris data.</td></tr>'}</tbody></table></div>
          ${result.truncated ? '<div class="small muted" style="margin-top:8px">Preview dibatasi 500 baris pertama. Semua baris valid tetap diimpor.</div>' : ''}
        </div>
      </div>`;

    qs('#replace-confirm')?.addEventListener('input', (e) => {
      const btn = qs('#btn-do-import');
      if (btn) btn.disabled = !current?.valid || e.target.value.trim().toUpperCase() !== 'GANTI';
    });

    qs('#btn-switch-replace')?.addEventListener('click', async () => {
      if (!upload) return;
      const payload = { ...upload, replace: true };
      try {
        const result = await api('/api/admin/journals/import/preview', { method: 'POST', body: payload });
        current = result;
        upload = payload;
        info.textContent = `Ganti data: ${result.filename}`;
        renderPreview(result);
        preview.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (err) { toast(err.message, 'err'); }
    });

    qs('#btn-do-import')?.addEventListener('click', async () => {
      if (!current || !upload) return;
      if (!current.valid) return toast('Tidak ada baris valid', 'err');
      if (replaceMode) {
        const typed = qs('#replace-confirm')?.value.trim().toUpperCase();
        if (typed !== 'GANTI') return toast('Ketik GANTI untuk mengonfirmasi', 'err');
        const ok = await confirmDialog({
          title: 'Ganti Data Jurnal',
          message: `${fmt(rep?.total_count || 0)} jurnal lama pada cakupan file akan dihapus permanen lalu diganti dengan ${fmt(current.valid)} baris dari file. Lanjutkan?`,
          confirmLabel: 'Ya, Ganti Data',
          danger: true,
        });
        if (!ok) return;
      }
      const btn = qs('#btn-do-import');
      btn.disabled = true;
      btn.textContent = replaceMode ? 'Mengganti data...' : 'Mengimpor...';
      try {
        const res = await api('/api/admin/journals/import', { method: 'POST', body: upload });
        toast(replaceMode
          ? `${fmt(res.imported)} baris diimpor · ${fmt(res.replaced || 0)} jurnal lama diganti`
          : (res.imported ? `${fmt(res.imported)} baris jurnal berhasil diimpor` : 'Tidak ada baris baru — semua data sudah ada'));
        const notes = [];
        if (res.skipped_invalid) notes.push(`${fmt(res.skipped_invalid)} baris tidak valid dilewati`);
        if (res.skipped_duplicate) notes.push(`${fmt(res.skipped_duplicate)} baris sudah ada dan dilewati`);
        if (res.failed) notes.push(`${fmt(res.failed)} baris gagal disimpan`);
        const failed = res.errors && res.errors.length
          ? `<div class="notice danger" style="margin-top:12px">${ic('alert', 17)}<div><b>Detail kegagalan:</b><div class="small" style="margin-top:6px">${res.errors.map(esc).join('<br>')}</div></div></div>`
          : '';
        preview.innerHTML = `<div class="notice info">${ic('check', 17)}<div><b>${replaceMode ? 'Ganti data selesai.' : 'Import selesai.'}</b> ${res.imported ? `${fmt(res.imported)} baris jurnal tersimpan.` : 'Tidak ada baris baru yang disimpan.'}${replaceMode ? ` ${fmt(res.replaced || 0)} jurnal lama dihapus dan diganti.` : ''}${notes.length ? `<div class="small" style="margin-top:4px">${notes.join(' · ')}</div>` : ''}</div></div>${failed}
          <div style="margin-top:14px"><a class="btn btn-outline" href="#/jurnal">${ic('book', 15)} Lihat Jurnal Pemakaian</a></div>`;
        info.textContent = '';
        fileInput.value = '';
        current = null;
        upload = null;
        await loadHistory();
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
        btn.innerHTML = `${ic(replaceMode ? 'refresh' : 'check', 15)} ${replaceMode ? `Ganti Data (${fmt(current.valid)} Baris)` : `Import ${fmt(current.valid)} Baris Valid`}`;
      }
    });
  }

  async function loadHistory() {
    if (!historyWrap) return;
    try {
      const res = await api('/api/admin/journals/import-history');
      const files = res.files || [];
      historyFiles = files;
      if (!files.length) {
        historyWrap.innerHTML = '<div class="notice info">' + ic('info', 17) + '<div>Belum ada file Excel yang pernah diimpor. File akan otomatis tersimpan di riwayat setelah import berhasil.</div></div>';
        return;
      }
      const rows = files.map((f) => {
        const when = f.created_at ? `${fmtDate(f.created_at.slice(0, 10))} ${f.created_at.slice(11, 16)}` : '—';
        return `<tr>
          <td>${esc(f.filename)}<div class="cell-sub">${(Number(f.size) / 1024).toFixed(1)} KB${f.sheet_name ? ` · Sheet ${esc(f.sheet_name)}` : ''}${f.regional_name ? ` · ${esc(f.regional_name)}` : ''}${f.user_name ? ` · ${esc(f.user_name)}` : ''}</div></td>
          <td class="small nowrap">${when}</td>
          <td class="small nowrap">${fmt(f.total_rows)} baris<div class="cell-sub">${Number(f.imported_rows) ? `${fmt(f.imported_rows)} diimpor` : (f.sheet_name ? 'file sumber' : '0 diimpor')}</div></td>
          <td class="actions-cell"><span class="row-actions" style="display:inline-flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-sm btn-outline" data-reload-file="${f.id}">${ic('refresh', 13)} Muat Ulang</button>
            <button class="btn btn-sm btn-outline" data-replace-file="${f.id}">${ic('alert', 13)} Ganti Data</button>
            <button class="btn btn-sm btn-outline" data-swap-file="${f.id}">${ic('upload', 13)} Ganti File</button>
            <a class="btn btn-sm btn-outline" href="/api/admin/journals/import-history/${f.id}/file">${ic('download', 13)} Unduh</a>
          </span></td>
        </tr>`;
      }).join('');
      historyWrap.innerHTML = `<div class="table-wrap import-table"><table class="data"><thead><tr>
        <th>File Excel</th><th>Waktu Import</th><th>Baris</th><th>Aksi</th>
      </tr></thead><tbody>${rows}</tbody></table></div>
      <div class="small muted" style="margin-top:8px"><b>Muat Ulang</b> membuka preview file lama; baris valid yang sudah ada (tanggal, akun, uraian, dan jumlah sama) dilewati otomatis. <b>Ganti Data</b> menghapus jurnal lama pada regional/rentang tanggal file ini lalu menggantinya dengan isi file. <b>Ganti File</b> mengganti file Excel tersimpan dengan unggahan baru — jalankan <b>Ganti Data</b> setelahnya agar perubahan diterapkan ke jurnal.</div>`;
    } catch (err) {
      historyWrap.innerHTML = `<div class="notice danger">${ic('alert', 17)}<div>${esc(err.message)}</div></div>`;
    }
  }

  historyWrap?.addEventListener('click', async (e) => {
    const swapBtn = e.target.closest('[data-swap-file]');
    if (swapBtn) {
      const target = historyFiles.find((f) => String(f.id) === swapBtn.dataset.swapFile);
      if (!target) return;
      swapTarget = target;
      const ext = (target.filename.match(/\.[a-z0-9]+$/i) || ['.xlsx'])[0].toLowerCase();
      swapInput.accept = ext === '.csv' ? '.csv' : (ext === '.xlsm' ? '.xlsm' : '.xlsx');
      swapInput.value = '';
      swapInput.click();
      return;
    }
    const btn = e.target.closest('[data-reload-file],[data-replace-file]');
    if (!btn) return;
    const isReplace = btn.dataset.replaceFile != null;
    const historyId = Number(isReplace ? btn.dataset.replaceFile : btn.dataset.reloadFile);
    info.textContent = isReplace ? 'Memuat preview ganti data dari file Excel...' : 'Memuat ulang file Excel dari riwayat...';
    try {
      const payload = {
        history_id: historyId,
        regional_id: qs('#imp-region').value ? Number(qs('#imp-region').value) : null,
        ...(isReplace ? { replace: true } : {}),
      };
      const result = await api('/api/admin/journals/import/preview', { method: 'POST', body: payload });
      current = result;
      upload = payload;
      info.textContent = `${isReplace ? 'Ganti data: ' : 'Dimuat ulang: '}${result.filename}`;
      renderPreview(result);
      preview.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      info.textContent = '';
      toast(err.message, 'err');
    }
  });

  swapInput?.addEventListener('change', async () => {
    const file = swapInput.files?.[0];
    const target = swapTarget;
    if (!file || !target) return;
    swapInput.value = '';
    if (file.size > 10 * 1024 * 1024) return toast('Ukuran file maksimal 10 MB', 'err');
    const targetExt = (target.filename.match(/\.[a-z0-9]+$/i) || ['.xlsx'])[0].toLowerCase();
    const fileExt = (file.name.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
    if (fileExt !== targetExt) return toast(`File pengganti harus bertipe ${targetExt}`, 'err');
    const ok = await confirmDialog({
      title: 'Ganti File Excel',
      message: `Ganti file "${target.filename}" dengan "${file.name}"? File Excel tersimpan akan diganti dan salinan file sumber di folder aplikasi (jika ada) ikut ditimpa. Data jurnal belum berubah sampai Anda menjalankan Ganti Data.`,
      confirmLabel: 'Ya, Ganti File',
      danger: true,
    });
    if (!ok) return;
    info.textContent = `Mengganti file ${target.filename}...`;
    try {
      const content = await readFileBase64(file);
      const res = await api(`/api/admin/journals/import-history/${target.id}/replace-file`, {
        method: 'POST',
        body: { filename: file.name, content },
      });
      toast(`File ${target.filename} diganti — ${fmt(res.total_rows)} baris terbaca`);
      if (res.projects_synced) toast(`Daftar Nama Proyek diperbarui: ${fmt(res.projects_synced)} project`);
      if (res.warning) toast(res.warning, 'err');
      info.textContent = '';
      preview.innerHTML = '';
      current = null;
      upload = null;
      await loadHistory();
    } catch (err) {
      info.textContent = '';
      toast(err.message, 'err');
    }
  });

  qs('#btn-history-refresh')?.addEventListener('click', loadHistory);
  qs('#btn-project-sync')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/projects/sync', { method: 'POST' });
      toast(`Daftar Nama Proyek diperbarui: ${fmt(res.total)} project`);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });
  await loadHistory();
}

/* ================================================================== */
/* Kosongkan Jurnal                                                    */
/* ================================================================== */

export async function pageKosongkanJurnal() {
  const period = state.period || state.currentPeriod || new Date().toISOString().slice(0, 7);
  const [year, month] = period.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  const defaultFrom = `${period}-01`;
  const defaultTo = `${period}-${String(lastDay).padStart(2, '0')}`;
  const regionOptions = state.regionals.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');

  const body = `
    ${pageHead('Kosongkan Jurnal', 'Hapus transaksi jurnal pemakaian secara permanen', '')}
    <div class="notice danger" style="margin-bottom:16px">${ic('alert', 17)}<div><b>Tindakan permanen.</b> Jurnal yang dihapus tidak dapat dikembalikan dan akan memengaruhi Buku Besar, Rincian Pemakaian, Rekap, serta saldo kas regional. Pastikan sudah melakukan backup / ekspor data.</div></div>
    <div class="card" style="margin-bottom:18px">
      <div class="card-head"><div><h3>Filter Penghapusan</h3><div class="sub">Pilih regional dan rentang tanggal, lalu muat pratinjau</div></div></div>
      <div class="card-body">
        <div class="form-grid cols-4">
          <div class="field"><label>Regional</label><select class="select" id="wipe-region"><option value="">Semua Regional</option>${regionOptions}</select></div>
          <div class="field"><label>Dari Tanggal</label><input class="input" type="date" id="wipe-from" value="${defaultFrom}"></div>
          <div class="field"><label>Sampai Tanggal</label><input class="input" type="date" id="wipe-to" value="${defaultTo}"></div>
          <div class="field" style="justify-content:flex-end"><button class="btn btn-outline" id="btn-wipe-preview">${ic('search', 15)} Muat Pratinjau</button></div>
        </div>
      </div>
    </div>
    <div id="wipe-preview"><div class="card"><div class="card-body muted">Memuat pratinjau...</div></div></div>
    <div class="danger-panel" id="wipe-confirm-panel" style="margin-top:18px">
      <div class="flex" style="gap:12px;align-items:flex-start">
        <div style="color:var(--red)">${ic('alert', 22)}</div>
        <div style="flex:1">
          <h3 style="margin:0 0 4px">Konfirmasi Penghapusan</h3>
          <div class="small muted" style="margin-bottom:10px">Ketik <b>KOSONGKAN</b> pada kolom berikut untuk mengaktifkan tombol hapus.</div>
          <div class="flex" style="gap:10px;flex-wrap:wrap">
            <input class="input confirm-input" id="wipe-confirm" placeholder="KOSONGKAN" autocomplete="off">
            <button class="btn btn-primary" id="btn-wipe" disabled>${ic('trash', 15)} Kosongkan Jurnal</button>
          </div>
        </div>
      </div>
    </div>`;

  renderPage('kosongkan-jurnal', 'Kosongkan Jurnal', 'Master Data', body, { period: false });

  let loaded = null;
  const filters = () => {
    const out = new URLSearchParams();
    const rid = qs('#wipe-region').value;
    const from = qs('#wipe-from').value;
    const to = qs('#wipe-to').value;
    if (rid) out.set('regional_id', rid);
    if (from) out.set('from', from);
    if (to) out.set('to', to);
    return out;
  };

  async function loadPreview() {
    const wrap = qs('#wipe-preview');
    wrap.innerHTML = '<div class="card"><div class="card-body muted">Memuat pratinjau...</div></div>';
    try {
      loaded = await api(`/api/admin/journals/clear-preview?${filters().toString()}`);
      const s = loaded.stats;
      const byRegion = (loaded.by_regional || []).map((r) => `<tr>
        <td>${esc(r.regional_name || '—')}<div class="cell-sub mono">${esc(r.regional_code || '')}</div></td>
        <td class="num">${fmt(r.count)}</td>
        <td class="num">${fmt(r.debit)}</td>
        <td class="num">${fmt(r.credit)}</td>
      </tr>`).join('');
      wrap.innerHTML = `<div class="card">
        <div class="card-head"><div><h3>Pratinjau Data</h3><div class="sub">${esc(qs('#wipe-region').selectedOptions[0]?.textContent || 'Semua Regional')} · ${esc(qs('#wipe-from').value || 'tanpa batas awal')} s.d. ${esc(qs('#wipe-to').value || 'tanpa batas akhir')}</div></div></div>
        <div class="card-body">
          ${s.count ? `<div class="kpi-grid" style="grid-template-columns:repeat(4,minmax(0,1fr));margin-bottom:14px">
            ${kpiCard({ label: 'Jurnal Akan Dihapus', value: fmt(s.count), sub: s.first_date ? `${fmtDate(s.first_date)} — ${fmtDate(s.last_date)}` : '', tone: 'accent', icon: 'trash' })}
            ${kpiCard({ label: 'Total Debit', value: rp(s.debit), sub: 'penerimaan', tone: 'green', icon: 'download' })}
            ${kpiCard({ label: 'Total Kredit', value: rp(s.credit), sub: 'pemakaian', tone: 'blue', icon: 'wallet' })}
            ${kpiCard({ label: 'Regional Terdampak', value: fmt((loaded.by_regional || []).length), sub: 'regional', tone: 'amber', icon: 'building' })}
          </div>
          <div class="table-wrap"><table class="data"><thead><tr><th>Regional</th><th class="right">Jumlah</th><th class="right">Debit</th><th class="right">Kredit</th></tr></thead>
            <tbody>${byRegion || '<tr><td colspan="4" class="muted">Tidak ada data.</td></tr>'}</tbody></table></div>` : `<div class="notice info">${ic('check', 17)}<div>Tidak ada jurnal pada filter ini — tidak ada yang akan dihapus.</div></div>`}
        </div>
      </div>`;
      qs('#btn-wipe').disabled = !s.count || qs('#wipe-confirm').value.trim().toUpperCase() !== 'KOSONGKAN';
    } catch (err) {
      wrap.innerHTML = `<div class="notice danger">${ic('alert', 17)}<div>${esc(err.message)}</div></div>`;
    }
  }

  qs('#btn-wipe-preview').addEventListener('click', loadPreview);
  ['#wipe-region', '#wipe-from', '#wipe-to'].forEach((sel) => qs(sel).addEventListener('change', loadPreview));
  qs('#wipe-confirm').addEventListener('input', (e) => {
    qs('#btn-wipe').disabled = !loaded?.stats?.count || e.target.value.trim().toUpperCase() !== 'KOSONGKAN';
  });
  qs('#btn-wipe').addEventListener('click', async () => {
    if (!loaded?.stats?.count) return;
    const ok = await confirmDialog({
      title: 'Hapus Jurnal Permanen',
      message: `${fmt(loaded.stats.count)} baris jurnal akan dihapus permanen. Lanjutkan?`,
      confirmLabel: 'Ya, Hapus Permanen',
      danger: true,
    });
    if (!ok) return;
    const bodyPayload = {
      regional_id: qs('#wipe-region').value ? Number(qs('#wipe-region').value) : null,
      from: qs('#wipe-from').value || null,
      to: qs('#wipe-to').value || null,
      confirm: qs('#wipe-confirm').value,
    };
    try {
      const res = await api('/api/admin/journals/clear', { method: 'POST', body: bodyPayload });
      toast(`${fmt(res.deleted)} baris jurnal dikosongkan`);
      qs('#wipe-confirm').value = '';
      await loadPreview();
      await loadPendingCount();
    } catch (err) { toast(err.message, 'err'); }
  });

  await loadPreview();
}

/* ================================================================== */
/* Kosongkan Pengajuan                                                 */
/* ================================================================== */

/* ================================================================== */
/* Backup & Restore Data                                               */
/* ================================================================== */

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(2)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

export async function pageBackupRestore() {
  const body = `
    ${pageHead('Backup & Restore Data', 'Cadangkan dan pulihkan seluruh data aplikasi', '')}
    <div class="notice info" style="margin-bottom:16px">${ic('info', 17)}<div><b>Backup lengkap.</b> Arsip berisi database SQLite, pengaturan, pengguna, pengajuan, jurnal, proyek, karyawan, nota, dan riwayat file import. Simpan file backup di tempat yang aman.</div></div>
    <div class="grid grid-2" style="align-items:start">
      <div class="card">
        <div class="card-head"><div><h3>Backup Data</h3><div class="sub">Unduh satu arsip .rbbackup yang siap dipulihkan</div></div></div>
        <div class="card-body">
          <div id="backup-stats"><div class="small muted">Memuat informasi data...</div></div>
          <div class="small muted" id="backup-last" style="margin:12px 0 16px">Belum ada informasi backup.</div>
          <button class="btn btn-primary" id="btn-backup">${ic('download', 15)} Unduh Backup Lengkap</button>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Restore Data</h3><div class="sub">Pulihkan aplikasi dari arsip backup</div></div></div>
        <div class="card-body">
          <div class="drop-zone" id="restore-drop" tabindex="0">
            <div class="dz-icon">${ic('download', 34)}</div>
            <h4>Klik atau seret file backup</h4>
            <div class="small muted">.rbbackup · maksimal 250 MB</div>
            <input type="file" id="restore-file" accept=".rbbackup,.zip,application/octet-stream" style="display:none">
          </div>
          <div id="restore-file-info" class="small muted" style="margin-top:10px">Belum ada file dipilih.</div>
          <div class="notice danger" style="margin:14px 0">${ic('alert', 17)}<div><b>Peringatan.</b> Restore akan mengganti data aplikasi saat ini. Semua sesi login akan diakhiri, lalu sesi administrator yang melakukan restore dipertahankan. Pastikan backup terbaru sudah tersimpan.</div></div>
          <div class="field" style="margin-bottom:12px"><label>Ketik <b>RESTORE</b> untuk mengonfirmasi</label><input class="input confirm-input" id="restore-confirm" placeholder="RESTORE" autocomplete="off"></div>
          <button class="btn btn-primary" id="btn-restore" disabled>${ic('refresh', 15)} Restore Data Sekarang</button>
        </div>
      </div>
    </div>`;

  renderPage('backup-restore', 'Backup & Restore Data', 'Master Data', body, { period: false });

  let selectedFile = null;
  const updateRestoreButton = () => {
    const ready = Boolean(selectedFile) && qs('#restore-confirm').value.trim().toUpperCase() === 'RESTORE';
    qs('#btn-restore').disabled = !ready;
  };

  const loadInfo = async () => {
    try {
      const info = await api('/api/admin/backup/info');
      const c = info.counts || {};
      qs('#backup-stats').innerHTML = `<div class="kpi-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))">
        ${kpiCard({ label: 'Pengguna', value: fmt(c.users || 0), tone: 'blue', icon: 'users' })}
        ${kpiCard({ label: 'Pengajuan', value: fmt(c.submissions || 0), tone: 'accent', icon: 'file' })}
        ${kpiCard({ label: 'Jurnal', value: fmt(c.journals || 0), tone: 'green', icon: 'book' })}
        ${kpiCard({ label: 'Project', value: fmt(c.projects || 0), tone: 'amber', icon: 'target' })}
      </div>
      <div class="small muted" style="margin-top:10px">${fmt(info.file_count || 0)} file pendukung · ${formatBytes((info.database_bytes || 0) + (info.file_bytes || 0))}</div>`;
      qs('#backup-last').innerHTML = `Backup terakhir: <b>${info.last_backup_at ? esc(fmtDateTime(info.last_backup_at)) : 'Belum pernah'}</b><br>Restore terakhir: <b>${info.last_restore_at ? esc(fmtDateTime(info.last_restore_at)) : 'Belum pernah'}</b>`;
    } catch (err) {
      qs('#backup-stats').innerHTML = `<div class="notice danger">${ic('alert', 17)}<div>${esc(err.message)}</div></div>`;
    }
  };

  qs('#btn-backup').addEventListener('click', async () => {
    const btn = qs('#btn-backup');
    btn.disabled = true;
    btn.textContent = 'Menyiapkan backup...';
    try {
      const res = await fetch('/api/admin/backup');
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.error || 'Gagal membuat backup');
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `rb-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.rbbackup`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Backup lengkap berhasil diunduh');
      await loadInfo();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${ic('download', 15)} Unduh Backup Lengkap`;
    }
  });

  const chooseFile = (file) => {
    if (!file) return;
    if (file.size > 250 * 1024 * 1024) {
      toast('Ukuran file backup maksimal 250 MB', 'err');
      return;
    }
    selectedFile = file;
    qs('#restore-file-info').textContent = `${file.name} · ${formatBytes(file.size)}`;
    updateRestoreButton();
  };
  const drop = qs('#restore-drop');
  drop.addEventListener('click', () => qs('#restore-file').click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') qs('#restore-file').click(); });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('dragover'); }));
  drop.addEventListener('drop', (e) => chooseFile(e.dataTransfer.files?.[0]));
  qs('#restore-file').addEventListener('change', () => chooseFile(qs('#restore-file').files?.[0]));
  qs('#restore-confirm').addEventListener('input', updateRestoreButton);

  qs('#btn-restore').addEventListener('click', async () => {
    if (!selectedFile || qs('#restore-confirm').value.trim().toUpperCase() !== 'RESTORE') return;
    const ok = await confirmDialog({
      title: 'Restore seluruh data aplikasi?',
      message: `Data saat ini akan diganti dengan isi ${selectedFile.name}. Tindakan ini tidak dapat dibatalkan tanpa backup cadangan. Lanjutkan?`,
      confirmLabel: 'Ya, Restore Data',
      danger: true,
    });
    if (!ok) return;
    const btn = qs('#btn-restore');
    btn.disabled = true;
    btn.textContent = 'Memulihkan data...';
    try {
      const res = await fetch('/api/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Restore-Confirm': 'RESTORE' },
        body: selectedFile,
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || 'Restore gagal');
      toast(`Restore berhasil · ${fmt(result.counts?.submissions || 0)} pengajuan · ${fmt(result.files_restored || 0)} file`);
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
      btn.innerHTML = `${ic('refresh', 15)} Restore Data Sekarang`;
    }
  });

  await loadInfo();
}

export async function pageKosongkanPengajuan() {
  const period = state.period || state.currentPeriod || '';
  const regionOptions = state.regionals.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
  const periodOptions = () => {
    const sel = qs('#sub-period');
    const current = sel ? sel.value : period;
    const map = new Map();
    for (const p of state.periods) map.set(p.value, p.label);
    const loadedPeriods = loaded?.by_period || [];
    for (const p of loadedPeriods) if (p.period && !map.has(p.period)) map.set(p.period, monthLabel(p.period));
    if (current && !map.has(current)) map.set(current, monthLabel(current));
    const opts = [...map.entries()].sort((a, b) => String(b[0]).localeCompare(String(a[0])));
    return `<option value="">Semua Periode</option>${opts.map(([value, label]) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`).join('')}`;
  };
  const initialPeriodOptions = () => {
    const map = new Map(state.periods.map((p) => [p.value, p.label]));
    if (period && !map.has(period)) map.set(period, monthLabel(period));
    const opts = [...map.entries()].sort((a, b) => String(b[0]).localeCompare(String(a[0])));
    return `<option value="">Semua Periode</option>${opts.map(([value, label]) => `<option value="${esc(value)}" ${value === period ? 'selected' : ''}>${esc(label)}</option>`).join('')}`;
  };

  const body = `
    ${pageHead('Kosongkan Pengajuan', 'Hapus data pengajuan anggaran secara permanen', '')}
    <div class="notice danger" style="margin-bottom:16px">${ic('alert', 17)}<div><b>Tindakan permanen.</b> Pengajuan yang dihapus beserta rincian dan riwayat approval-nya tidak dapat dikembalikan. Data ini memengaruhi Dashboard, Rekap Anggaran, dan status persetujuan. <b>Jurnal pemakaian dan nota tidak ikut terhapus.</b> Pastikan sudah melakukan backup / ekspor data.</div></div>
    <div class="card" style="margin-bottom:18px">
      <div class="card-head"><div><h3>Filter Penghapusan</h3><div class="sub">Pilih regional, periode, dan status pengajuan, lalu muat pratinjau</div></div></div>
      <div class="card-body">
        <div class="form-grid cols-4">
          <div class="field"><label>Regional</label><select class="select" id="sub-region"><option value="">Semua Regional</option>${regionOptions}</select></div>
          <div class="field"><label>Periode</label><select class="select" id="sub-period">${initialPeriodOptions()}</select></div>
          <div class="field"><label>Status</label><select class="select" id="sub-status">
            <option value="">Semua Status</option>
            <option value="draft">Draft</option>
            <option value="submitted">Menunggu Approval</option>
            <option value="approved">Disetujui</option>
            <option value="rejected">Ditolak</option>
          </select></div>
          <div class="field" style="justify-content:flex-end"><button class="btn btn-outline" id="btn-sub-preview">${ic('search', 15)} Muat Pratinjau</button></div>
        </div>
      </div>
    </div>
    <div id="sub-preview"><div class="card"><div class="card-body muted">Memuat pratinjau...</div></div></div>
    <div class="danger-panel" id="sub-confirm-panel" style="margin-top:18px">
      <div class="flex" style="gap:12px;align-items:flex-start">
        <div style="color:var(--red)">${ic('alert', 22)}</div>
        <div style="flex:1">
          <h3 style="margin:0 0 4px">Konfirmasi Penghapusan</h3>
          <div class="small muted" style="margin-bottom:10px">Ketik <b>KOSONGKAN</b> pada kolom berikut untuk mengaktifkan tombol hapus.</div>
          <div class="flex" style="gap:10px;flex-wrap:wrap">
            <input class="input confirm-input" id="sub-confirm" placeholder="KOSONGKAN" autocomplete="off">
            <button class="btn btn-primary" id="btn-sub-wipe" disabled>${ic('trash', 15)} Kosongkan Pengajuan</button>
          </div>
        </div>
      </div>
    </div>`;

  renderPage('kosongkan-pengajuan', 'Kosongkan Pengajuan', 'Master Data', body, { period: false });

  let loaded = null;
  const filters = () => {
    const out = new URLSearchParams();
    const rid = qs('#sub-region').value;
    const per = qs('#sub-period').value;
    const st = qs('#sub-status').value;
    if (rid) out.set('regional_id', rid);
    if (per) out.set('period', per);
    if (st) out.set('status', st);
    return out;
  };

  const filterSummary = () => {
    const region = qs('#sub-region').selectedOptions[0]?.textContent || 'Semua Regional';
    const per = qs('#sub-period').selectedOptions[0]?.textContent || 'Semua Periode';
    const st = qs('#sub-status').selectedOptions[0]?.textContent || 'Semua Status';
    return `${region} · ${per} · ${st}`;
  };

  async function loadPreview() {
    const wrap = qs('#sub-preview');
    wrap.innerHTML = '<div class="card"><div class="card-body muted">Memuat pratinjau...</div></div>';
    try {
      loaded = await api(`/api/admin/submissions/clear-preview?${filters().toString()}`);
      const periodSel = qs('#sub-period');
      if (periodSel) periodSel.innerHTML = periodOptions();
      const s = loaded.stats;
      const byRegional = (loaded.by_regional || []).map((r) => `<tr>
        <td>${esc(r.regional_name || '—')}<div class="cell-sub mono">${esc(r.regional_code || '')}</div></td>
        <td class="num">${fmt(r.draft_count)}</td>
        <td class="num">${fmt(r.submitted_count)}</td>
        <td class="num">${fmt(r.approved_count)}</td>
        <td class="num">${fmt(r.rejected_count)}</td>
        <td class="num">${rp(r.total_amount)}</td>
      </tr>`).join('');
      wrap.innerHTML = `<div class="card">
        <div class="card-head"><div><h3>Pratinjau Data</h3><div class="sub">${esc(filterSummary())}</div></div></div>
        <div class="card-body">
          ${s.count ? `<div class="kpi-grid" style="grid-template-columns:repeat(4,minmax(0,1fr));margin-bottom:14px">
            ${kpiCard({ label: 'Pengajuan Akan Dihapus', value: fmt(s.count), sub: s.first_period ? `${esc(monthLabel(s.first_period))} — ${esc(monthLabel(s.last_period))}` : '', tone: 'accent', icon: 'trash' })}
            ${kpiCard({ label: 'Total Anggaran', value: rp(s.total_amount), sub: 'seluruh pengajuan terpilih', tone: 'blue', icon: 'wallet' })}
            ${kpiCard({ label: 'Total Disetujui', value: rp(s.approved_amount), sub: 'nilai approved', tone: 'green', icon: 'check' })}
            ${kpiCard({ label: 'Regional Terdampak', value: fmt((loaded.by_regional || []).length), sub: 'regional', tone: 'amber', icon: 'building' })}
          </div>
          <div class="table-wrap"><table class="data"><thead><tr><th>Regional</th><th class="right">Draft</th><th class="right">Menunggu</th><th class="right">Disetujui</th><th class="right">Ditolak</th><th class="right">Total Anggaran</th></tr></thead>
            <tbody>${byRegional || '<tr><td colspan="6" class="muted">Tidak ada data.</td></tr>'}</tbody></table></div>` : `<div class="notice info">${ic('check', 17)}<div>Tidak ada pengajuan pada filter ini — tidak ada yang akan dihapus.</div></div>`}
        </div>
      </div>`;
      qs('#btn-sub-wipe').disabled = !s.count || qs('#sub-confirm').value.trim().toUpperCase() !== 'KOSONGKAN';
    } catch (err) {
      wrap.innerHTML = `<div class="notice danger">${ic('alert', 17)}<div>${esc(err.message)}</div></div>`;
    }
  }

  qs('#btn-sub-preview').addEventListener('click', loadPreview);
  ['#sub-region', '#sub-period', '#sub-status'].forEach((sel) => qs(sel).addEventListener('change', loadPreview));
  qs('#sub-confirm').addEventListener('input', (e) => {
    qs('#btn-sub-wipe').disabled = !loaded?.stats?.count || e.target.value.trim().toUpperCase() !== 'KOSONGKAN';
  });
  qs('#btn-sub-wipe').addEventListener('click', async () => {
    if (!loaded?.stats?.count) return;
    const ok = await confirmDialog({
      title: 'Hapus Pengajuan Permanen',
      message: `${fmt(loaded.stats.count)} pengajuan akan dihapus permanen beserta rincian dan riwayat approval. Lanjutkan?`,
      confirmLabel: 'Ya, Hapus Permanen',
      danger: true,
    });
    if (!ok) return;
    const payload = {
      regional_id: qs('#sub-region').value ? Number(qs('#sub-region').value) : null,
      period: qs('#sub-period').value || null,
      status: qs('#sub-status').value || null,
      confirm: qs('#sub-confirm').value,
    };
    try {
      const res = await api('/api/admin/submissions/clear', { method: 'POST', body: payload });
      toast(`${fmt(res.deleted)} pengajuan dikosongkan`);
      qs('#sub-confirm').value = '';
      await loadPreview();
      await loadPendingCount();
    } catch (err) { toast(err.message, 'err'); }
  });

  await loadPreview();
}
