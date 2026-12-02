const app = document.getElementById('email-app');
const token = new URLSearchParams(location.search).get('token') || '';

const rupiah = (value) => `Rp ${Number(value || 0).toLocaleString('id-ID')}`;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const formatDate = (value) => {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || `Permintaan gagal (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return data;
}

function shell(content) {
  app.innerHTML = content;
}

function showError(message, status = 400) {
  const expired = status === 410 || status === 409;
  shell(`<div class="card card-pad email-result">
    <div class="email-result-icon danger">!</div>
    <h1>${expired ? 'Tautan approval tidak dapat digunakan' : 'Data approval tidak tersedia'}</h1>
    <p>${esc(message)}</p>
    <p class="muted">Silakan masuk ke aplikasi dan buka menu <b>Persetujuan</b>, atau minta approver mengirim tautan baru.</p>
    <a class="btn btn-navy" href="/">Buka Aplikasi RB</a>
  </div>`);
}

function summaryRow(label, value) {
  return `<tr><th>${esc(label)}</th><td>${value}</td></tr>`;
}

function renderApproval(data) {
  const s = data.submission;
  const a = data.approval;
  shell(`<div class="email-title">
      <span class="badge badge-submitted"><span class="dot"></span>Menunggu Approval</span>
      <h1>${esc(s.number)}</h1>
      <p>${esc(s.regional_name)} · Periode ${esc(s.period)}</p>
    </div>
    <div class="email-grid">
      <section class="card email-detail">
        <div class="card-head"><div><h3>Ringkasan Pengajuan</h3><div class="sub">Data terkunci dari aplikasi</div></div></div>
        <div class="card-body">
          <table class="email-summary">
            ${summaryRow('Pemohon', esc(s.user_name))}
            ${summaryRow('Regional', esc(s.regional_name))}
            ${summaryRow('Periode', esc(s.period))}
            ${summaryRow('Total Kebutuhan', `<b>${rupiah(s.total_amount)}</b>`)}
            ${summaryRow('Saldo Awal', rupiah(s.saldo_awal))}
            ${summaryRow('Diajukan', `<b>${rupiah(s.requested_amount)}</b>`)}
            ${summaryRow('Diajukan Pada', esc(formatDate(s.submitted_at)))}
            ${summaryRow('Tahap Approval', `<b>Level ${esc(a.level)} — ${esc(a.title)}</b>`)}
            ${summaryRow('Approver', esc(a.approver_name || data.approver.name))}
          </table>
          ${s.note ? `<div class="email-note"><b>Catatan pengajuan</b><p>${esc(s.note).replace(/\n/g, '<br>')}</p></div>` : ''}
        </div>
      </section>
      <aside class="card card-pad email-aside">
        <div class="section-title">Informasi Tautan</div>
        <p class="small muted">Tautan ini hanya untuk <b>${esc(data.approver.name)}</b> dan berlaku hingga:</p>
        <p><b>${esc(formatDate(data.expires_at))}</b></p>
        <div class="divider"></div>
        <p class="small muted">Setelah approve atau reject, tautan langsung tidak aktif. Jangan bagikan tautan ini kepada pihak lain.</p>
      </aside>
    </div>
    <section class="card" style="margin-top:18px">
      <div class="card-head"><div><h3>Rincian Pengajuan</h3><div class="sub">Periksa uraian dan nilai sebelum mengambil keputusan</div></div></div>
      <div class="table-wrap">
        <table class="table items-table email-items">
          <thead><tr><th>No.</th><th>Uraian</th><th>COA</th><th>Nama Proyek / Keterangan</th><th class="num">Minggu 1</th><th class="num">Minggu 2</th><th class="num">Minggu 3</th><th class="num">Minggu 4</th><th class="num">Jumlah</th></tr></thead>
          <tbody>${data.items.map((it) => `<tr>
            <td>${esc(it.line_no)}</td><td><b>${esc(it.uraian)}</b></td><td>${esc(it.account_code || '-')}</td><td>${esc(it.keterangan || '-')}</td>
            <td class="num">${rupiah(it.week1)}</td><td class="num">${rupiah(it.week2)}</td><td class="num">${rupiah(it.week3)}</td><td class="num">${rupiah(it.week4)}</td>
            <td class="num"><b>${rupiah(Number(it.week1) + Number(it.week2) + Number(it.week3) + Number(it.week4))}</b></td>
          </tr>`).join('')}</tbody>
        </table>
      </div>
    </section>
    <section class="card" style="margin-top:18px">
      <div class="card-head"><div><h3>Keputusan Approval</h3><div class="sub">Approval memerlukan tanda tangan; penolakan memerlukan alasan</div></div></div>
      <div class="card-body">
        <div class="form-grid cols-2">
          <div class="field" style="grid-column:1 / -1"><label>Catatan (opsional untuk approve)</label><textarea class="input" id="email-note" rows="3" placeholder="Catatan persetujuan atau alasan penolakan"></textarea></div>
          <div class="field" style="grid-column:1 / -1"><label>Nilai Pengajuan yang Dipenuhi per Minggu (opsional)</label>
            <div class="email-weeks">
              ${[1, 2, 3, 4].map((n) => `<div class="field"><label>Minggu ${n}</label><input class="input" type="number" min="0" step="1000" id="email-week${n}" placeholder="0"></div>`).join('')}
            </div>
            <span class="hint">Kosongkan jika tidak ingin mengubah nilai pengajuan yang dipenuhi.</span>
          </div>
          <div class="field" style="grid-column:1 / -1"><label>Tanda Tangan Approver <span class="req">*</span></label>
            <div class="signature-pad-wrap">
              <canvas id="email-signature" class="signature-pad" width="640" height="180" aria-label="Area gambar tanda tangan"></canvas>
              <div class="signature-pad-foot"><span class="small muted" id="email-signature-status">Gunakan mouse atau sentuhan untuk menandatangani.</span><button class="btn btn-sm btn-outline" type="button" id="email-signature-clear">Hapus Tanda Tangan</button></div>
            </div>
          </div>
        </div>
        <div class="email-actions">
          <button class="btn btn-danger-ghost btn-lg" type="button" id="email-reject">Tolak Pengajuan</button>
          <button class="btn btn-primary btn-lg" type="button" id="email-approve">Setujui &amp; Tanda Tangani</button>
        </div>
        <div id="email-action-message" class="email-action-message" role="alert" hidden></div>
      </div>
    </section>`);

  const canvas = document.getElementById('email-signature');
  const status = document.getElementById('email-signature-status');
  const ctx = canvas.getContext('2d');
  let drawing = false;
  let hasSignature = false;
  let lastPoint = null;

  const pointFromEvent = (event) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (canvas.width / rect.width),
      y: (event.clientY - rect.top) * (canvas.height / rect.height),
    };
  };
  const startDraw = (event) => {
    event.preventDefault();
    drawing = true;
    lastPoint = pointFromEvent(event);
    canvas.setPointerCapture?.(event.pointerId);
    ctx.beginPath();
    ctx.moveTo(lastPoint.x, lastPoint.y);
  };
  const draw = (event) => {
    if (!drawing) return;
    event.preventDefault();
    const point = pointFromEvent(event);
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111827';
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
    lastPoint = point;
    hasSignature = true;
    status.textContent = 'Tanda tangan siap. Pastikan tanda tangan sesuai.';
  };
  const stopDraw = (event) => {
    if (!drawing) return;
    drawing = false;
    lastPoint = null;
    canvas.releasePointerCapture?.(event.pointerId);
  };
  canvas.addEventListener('pointerdown', startDraw);
  canvas.addEventListener('pointermove', draw);
  canvas.addEventListener('pointerup', stopDraw);
  canvas.addEventListener('pointercancel', stopDraw);
  document.getElementById('email-signature-clear').addEventListener('click', () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasSignature = false;
    status.textContent = 'Gunakan mouse atau sentuhan untuk menandatangani.';
  });

  const messageBox = document.getElementById('email-action-message');
  const showMessage = (message, danger = false) => {
    messageBox.hidden = false;
    messageBox.className = `email-action-message${danger ? ' danger' : ''}`;
    messageBox.textContent = message;
  };
  const setBusy = (busy) => {
    document.getElementById('email-approve').disabled = busy;
    document.getElementById('email-reject').disabled = busy;
    document.getElementById('email-approve').textContent = busy ? 'Memproses...' : 'Setujui & Tanda Tangani';
    document.getElementById('email-reject').textContent = busy ? 'Memproses...' : 'Tolak Pengajuan';
  };

  const submitDecision = async (action) => {
    const note = document.getElementById('email-note').value.trim();
    if (action === 'reject' && !note) {
      showMessage('Alasan penolakan wajib diisi.', true);
      document.getElementById('email-note').focus();
      return;
    }
    if (action === 'approve' && !hasSignature) {
      showMessage('Tanda tangan approver wajib diisi.', true);
      canvas.focus();
      return;
    }
    const confirmed = window.confirm(action === 'approve'
      ? 'Setujui pengajuan ini dan gunakan tanda tangan yang telah digambar?'
      : 'Tolak pengajuan ini? Tindakan ini akan mengirim alasan penolakan kepada pemohon.');
    if (!confirmed) return;
    const body = { token, action, note };
    if (action === 'approve') body.signature_data = canvas.toDataURL('image/png');
    const weeks = [1, 2, 3, 4].map((n) => document.getElementById(`email-week${n}`).value);
    if (weeks.some((value) => String(value).trim() !== '')) body.approved_weeks = weeks.map((value) => value === '' ? null : Number(value));
    setBusy(true);
    showMessage('Mengirim keputusan...');
    try {
      const result = await api('/api/public/email-approval', { method: 'POST', body: JSON.stringify(body) });
      history.replaceState(null, '', '/email-approval.html');
      shell(`<div class="card card-pad email-result">
        <div class="email-result-icon ${result.status === 'rejected' ? 'danger' : 'success'}">${result.status === 'rejected' ? '×' : '✓'}</div>
        <h1>${result.status === 'rejected' ? 'Pengajuan ditolak' : result.status === 'approved' ? 'Pengajuan disetujui' : 'Approval berhasil dikirim'}</h1>
        <p>${result.status === 'rejected' ? 'Alasan penolakan sudah dicatat dan dikirim kepada pemohon.' : result.status === 'approved' ? 'Seluruh tahap approval telah selesai.' : 'Pengajuan diteruskan ke approver berikutnya.'}</p>
        <p class="muted">Tautan approval sudah tidak aktif.</p>
        <a class="btn btn-navy" href="/">Buka Aplikasi RB</a>
      </div>`);
    } catch (err) {
      showMessage(err.message, true);
      setBusy(false);
    }
  };

  document.getElementById('email-approve').addEventListener('click', () => submitDecision('approve'));
  document.getElementById('email-reject').addEventListener('click', () => submitDecision('reject'));
}

async function init() {
  if (!token) {
    showError('Tautan approval tidak memuat token.');
    return;
  }
  try {
    const data = await api(`/api/public/email-approval?token=${encodeURIComponent(token)}`);
    renderApproval(data);
  } catch (err) {
    showError(err.message, err.status);
  }
}

init();
