// 真实浏览器端到端：启动真实后端 + 静态 Web + headless Chrome，
// 在 /upload 同源页面中走 visit -> upload_start -> 创建任务(带 X-CG 匿名头) -> 轮询 done
// -> paywall_view -> mock-pay(unlock)，再用管理员接口核对漏斗六步均为 1。
// 用法：node web/tests/real-analytics-e2e.mjs（需要 google-chrome、后端 venv）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WEB_ROOT, '..');
const BACKEND = process.env.CG_BACKEND_DIR || '/home/fangkun/work-m1/contract-guard-analytics';
const PY = process.env.CG_PYTHON || '/home/fangkun/work-m1/venv/bin/python';
const API_PORT = 18080;
const WEB_PORT = 15173;
const CDP_PORT = 19222;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const ADMIN_TOKEN = 'e2e-admin-token';
const dbFile = path.join(os.tmpdir(), `cg-b-e2e-${process.pid}.db`);
const chromeDir = path.join(os.tmpdir(), `cg-b-e2e-chrome-${process.pid}`);
const procs = [];
let chrome;

function spawnProc(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  p.stdout.on('data', () => {});
  p.stderr.on('data', () => {});
  procs.push(p);
  return p;
}

async function waitFor(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timeout waiting for ${url}`);
}

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
  console.log('  ✓ ' + msg);
}

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const myId = ++id;
    pending.set(myId, { resolve, reject });
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  return { ws, send };
}

try {
  console.log('启动后端 / Web / headless Chrome…');
  spawnProc(PY, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(API_PORT)], {
    cwd: BACKEND,
    env: {
      ...process.env,
      DATABASE_URL: `sqlite+pysqlite:///${dbFile}`,
      ADMIN_TOKEN,
      ALLOW_MOCK_PAYMENT: 'true',
      ANALYTICS_MIN_COHORT_SIZE: '0',
      CORS_ORIGINS: `http://127.0.0.1:${WEB_PORT},http://localhost:${WEB_PORT}`,
      APP_ENV: 'development',
    },
  });
  spawnProc(process.execPath, ['web/server.mjs'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(WEB_PORT) },
  });
  await waitFor(`${API}/api/v1/health`);
  await waitFor(WEB);

  chromeDir && fs.mkdirSync(chromeDir, { recursive: true });
  chrome = spawnProc('google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${chromeDir}`, 'about:blank',
  ]);
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const { ws, send } = await cdp(pageTarget.webSocketDebuggerUrl);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${WEB}/upload` });
  await new Promise((r) => setTimeout(r, 1200));

  const expr = `(async () => {
    const API = ${JSON.stringify(API)};
    window.CG_CONFIG.API_BASE = API;
    const session = await import('/assets/session.js');
    const api = await import('/assets/api.js');
    const analytics = await import('/assets/analytics.js');
    session.setMockMode(false);
    await analytics.trackAsync('visit', { page: '/upload' });
    await analytics.trackAsync('upload_start', { file_type: 'application/pdf', size_kb: 1 });
    const content = 'BT /F1 12 Tf 72 720 Td (This agreement includes a penalty clause and unilateral termination right.) Tj ET';
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      '<< /Length ' + content.length + ' >>\\nstream\\n' + content + '\\nendstream',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\\n'; const offsets = [];
    objs.forEach((o, i) => { offsets.push(pdf.length); pdf += (i + 1) + ' 0 obj\\n' + o + '\\nendobj\\n'; });
    const xref = pdf.length;
    pdf += 'xref\\n0 ' + (objs.length + 1) + '\\n0000000000 65535 f \\n';
    for (const off of offsets) pdf += String(off).padStart(10, '0') + ' 00000 n \\n';
    pdf += 'trailer\\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\\nstartxref\\n' + xref + '\\n%%EOF\\n';
    const file = new File([pdf], 'e2e.pdf', { type: 'application/pdf' });
    const created = await api.createJobFromFile(file);
    let job = null;
    for (let i = 0; i < 60; i++) {
      job = await api.getJob(created.job_id);
      if (job.status === 'done') break;
      if (job.status === 'failed') throw new Error('job failed: ' + (job.error || ''));
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!job || job.status !== 'done') throw new Error('job not done');
    await analytics.trackAsync('paywall_view', { track_id: created.track_id, mock: true });
    const r = await fetch(API + '/api/v1/jobs/' + created.job_id + '/mock-pay', {
      method: 'POST',
      headers: {
        'X-CG-Anon-Id': session.getAnonId(),
        'X-CG-Session-Id': session.getSessionId(),
      },
    });
    if (!r.ok) throw new Error('mock-pay failed: ' + r.status);
    await new Promise((r) => setTimeout(r, 500));
    return { jobId: created.job_id, trackId: created.track_id, anon: session.getAnonId() };
  })()`;
  const result = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error('浏览器流程异常: ' + JSON.stringify(result.exceptionDetails.exception?.description || result.exceptionDetails));
  }
  console.log('浏览器流程完成:', JSON.stringify(result.result.value));
  assert(result.result.value.jobId && result.result.value.trackId, '真实浏览器创建任务并完成报告+解锁');

  const today = new Date().toISOString().slice(0, 10);
  const fr = await fetch(`${API}/api/v1/admin/analytics/funnel?date_from=${today}&date_to=${today}&window_days=7`, {
    headers: { 'X-Admin-Token': ADMIN_TOKEN },
  });
  assert(fr.status === 200, '管理员漏斗查询 200');
  assert(fr.headers.get('cache-control') === 'no-store', '管理员响应 Cache-Control: no-store');
  const data = await fr.json();
  const counts = Object.fromEntries(data.steps.map((s) => [s.step, s.users]));
  console.log('漏斗计数:', JSON.stringify(counts));
  for (const step of ['visit', 'upload_start', 'upload_success', 'report_done', 'paywall_view', 'unlock']) {
    assert(counts[step] === 1, `漏斗 ${step} = 1`);
  }
  ws.close();
  console.log('真实浏览器埋点端到端通过');
} finally {
  try { chrome && chrome.kill('SIGKILL'); } catch {}
  for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
  try { fs.rmSync(dbFile, { force: true }); } catch {}
  try { fs.rmSync(chromeDir, { recursive: true, force: true }); } catch {}
}
