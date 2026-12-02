// Dev-only helper: capture app screenshots at desktop width using Edge + CDP.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9400 + (process.pid % 400);
const user = process.argv[2] || 'admin';
const pass = process.argv[3] || 'admin123';
const route = (process.argv[4] || 'dashboard').replace(/^#?\/+/, '');
const hash = `#/${route}`;
const out = process.argv[5] || 'shot.png';
const width = Number(process.argv[6] || 1440);
const height = Number(process.argv[7] || 1000);
const full = process.argv[8] === 'full';
const clickSelector = process.argv[9] || '';
const printMode = process.argv[10] === 'print';
const loginRegion = Number(process.argv[11] || 1);
const profile = mkdtempSync(join(tmpdir(), 'rbshot-'));

const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, tries = 60, delay = 250) {
  for (let i = 0; i < tries; i += 1) {
    try { const v = await fn(); if (v) return v; } catch { /* retry */ }
    await sleep(delay);
  }
  throw new Error('timeout');
}

let ws;
const pending = new Map();
let msgId = 0;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

try {
  const target = await waitFor(async () => {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    return list.find((t) => t.type === 'page');
  });
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  await send('Page.navigate', { url: 'http://127.0.0.1:3000/' });
  await sleep(1600);

  if (user !== 'guest') {
    const login = await send('Runtime.evaluate', {
      expression: `fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:${JSON.stringify(user)},password:${JSON.stringify(pass)},region_id:${loginRegion}})}).then(r=>r.json())`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (!login.result?.value?.user) throw new Error(`login failed: ${JSON.stringify(login.result?.value)}`);
    await send('Page.reload', { ignoreCache: true });
    await sleep(2400);
  }
  await send('Runtime.evaluate', { expression: `location.hash=${JSON.stringify(hash)}` });
  await sleep(2200);
  if (clickSelector) {
    await send('Runtime.evaluate', {
      expression: `document.querySelector(${JSON.stringify(clickSelector)})?.click()`,
    });
    await sleep(1200);
  }

  if (printMode) await send('Emulation.setEmulatedMedia', { media: 'print' });
  let clip;
  if (full) {
    const metrics = await send('Page.getLayoutMetrics');
    const size = metrics.cssContentSize || metrics.contentSize;
    clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
  } else {
    await send('Runtime.evaluate', { expression: 'window.scrollTo(0,0)' });
  }
  const shot = await send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: full, ...(clip ? { clip } : {}),
  });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(`saved ${out} (${width}x${height}${full ? ' full' : ''})`);
} catch (err) {
  console.error('ERROR', err.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  edge.kill();
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}
