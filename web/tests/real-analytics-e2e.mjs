// 真实浏览器端到端：启动真实后端 + 静态 Web + headless Chrome，
// 打开真实 /upload 页面，选择真实 PDF 文件并用真实鼠标输入点击“开始审查”按钮，
// 经由页面自身 upload.js 的 visit -> upload_start -> 创建任务(带 X-CG 匿名头) -> 报告页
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
const BACKEND = process.env.CG_BACKEND_DIR || '/home/fangkun/work-m1/contract-guard-integration';
const E2E_DATABASE_URL = process.env.CG_E2E_DATABASE_URL || '';
const PY = process.env.CG_PYTHON || '/home/fangkun/work-m1/venv/bin/python';
const API_PORT = 18080;
const WEB_PORT = 15173;
const CDP_PORT = 19222;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const ADMIN_TOKEN = 'e2e-admin-token';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-b-e2e-'));
const dbFile = path.join(tmpDir, 'e2e.db');
const pdfPath = path.join(tmpDir, 'e2e.pdf');
const chromeDir = path.join(tmpDir, 'chrome');
const procs = [];
let chrome;

function buildPdf(filePath) {
  const content = 'BT /F1 12 Tf 72 720 Td (This agreement includes a penalty clause and unilateral termination right.) Tj ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(filePath, pdf);
}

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
  buildPdf(pdfPath);
  console.log('启动后端 / Web / headless Chrome…', E2E_DATABASE_URL ? '(PostgreSQL)' : '(SQLite)');
  spawnProc(PY, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(API_PORT)], {
    cwd: BACKEND,
    env: {
      ...process.env,
      DATABASE_URL: E2E_DATABASE_URL || `sqlite+pysqlite:///${dbFile}`,
      ...(E2E_DATABASE_URL ? { CG_TEST_PG_ADMIN_DSN: E2E_DATABASE_URL } : {}),
      ADMIN_TOKEN,
      ALLOW_MOCK_PAYMENT: 'true',
      ANALYTICS_MIN_COHORT_SIZE: '0',
      CORS_ORIGINS: `http://127.0.0.1:${WEB_PORT},http://localhost:${WEB_PORT}`,
      APP_ENV: 'development',
    },
  });
  spawnProc(process.execPath, ['web/server.mjs'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(WEB_PORT), API_BASE: API, MOCK_DEFAULT: 'false' },
  });
  await waitFor(`${API}/api/v1/health`);
  await waitFor(WEB);

  fs.mkdirSync(chromeDir, { recursive: true });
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
  await send('DOM.enable');

  async function evaluate(expression, awaitPromise = true) {
    const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error('浏览器流程异常: ' + JSON.stringify(result.exceptionDetails.exception?.description || result.exceptionDetails));
    }
    return result.result.value;
  }

  async function poll(fn, timeoutMs = 30000, interval = 200) {
    const start = Date.now();
    let last;
    while (Date.now() - start < timeoutMs) {
      try {
        const v = await fn();
        if (v) return v;
      } catch (e) { last = e; }
      await new Promise((r) => setTimeout(r, interval));
    }
    throw last || new Error('poll timeout');
  }

  const today = new Date().toISOString().slice(0, 10);
  async function summary() {
    const r = await fetch(`${API}/api/v1/admin/analytics/summary?date_from=${today}&date_to=${today}`, {
      headers: { 'X-Admin-Token': ADMIN_TOKEN },
    });
    if (!r.ok) throw new Error('summary HTTP ' + r.status);
    return r.json();
  }
  async function eventCount(name) {
    const s = await summary();
    return (s.by_name && s.by_name[name] && s.by_name[name].events) || 0;
  }

  await send('Page.navigate', { url: `${WEB}/upload` });
  await poll(() => evaluate(`document.readyState === 'complete' && !!document.getElementById('submitBtn')`), 15000);
  // 等待 upload.js 自身 fire-and-forget 的 visit 记录落库，确保时间顺序与真实用户一致。
  await poll(async () => (await eventCount('visit')) >= 1, 10000);
  console.log('  ✓ 真实上传页已加载，visit 已由页面脚本上报');

  // 通过 CDP 设置真实文件输入并触发 change，走 upload.js 的 setFile 校验。
  const { root } = await send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
  assert(nodeId > 0, '找到真实 #fileInput');
  await send('DOM.setFileInputFiles', { nodeId, files: [pdfPath] });
  await evaluate(`document.getElementById('fileInput').dispatchEvent(new Event('change', { bubbles: true })); true`);
  await poll(() => evaluate(`!document.getElementById('submitBtn').disabled && !document.getElementById('fileName').hidden`), 8000);
  const fileLabel = await evaluate(`document.getElementById('fileName').textContent`);
  assert(/e2e\.pdf/.test(fileLabel), '真实文件选择后提交按钮启用: ' + fileLabel);

  // 用 CDP Input 真实鼠标点击“开始审查”按钮（不绕过 upload.js）。
  await evaluate(`document.getElementById('submitBtn').scrollIntoView({ block: 'center' }); true`);
  const btnRect = await evaluate(`(() => { const r = document.getElementById('submitBtn').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btnRect.x, y: btnRect.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btnRect.x, y: btnRect.y, button: 'left', clickCount: 1 });

  // 等待 upload.js 创建任务并 location.assign 到报告页。
  const reportPath = await poll(async () => {
    const p = await evaluate(`location.pathname`);
    if (p.startsWith('/report/')) return p;
    const err = await evaluate(`document.getElementById('uploadError') && !document.getElementById('uploadError').hidden ? document.getElementById('uploadError').textContent : ''`);
    if (err) throw new Error('上传页报错: ' + err);
    return '';
  }, 30000);
  const jobId = decodeURIComponent(reportPath.split('/').filter(Boolean).pop());
  assert(Boolean(jobId), '点击“开始审查”后真实跳转到报告页: ' + reportPath);
  console.log('真实浏览器创建任务:', jobId);

  // 等待报告页展示（任务处理完成、report_done 服务端权威事件与 paywall_view 客户端事件已落库）。
  await poll(() => evaluate(`location.pathname.startsWith('/report/') && !document.getElementById('reportPanel').hidden`), 30000);
  await poll(async () => (await eventCount('report_done')) >= 1, 15000);
  await poll(async () => (await eventCount('paywall_view')) >= 1, 15000);
  assert(true, '报告页已展示并记录 report_done / paywall_view');

  // 使用页面自身的匿名/会话标识调用 mock-pay 解锁（与用户在收银台完成支付一致）。
  await evaluate(`(async () => {
    const session = await import('/assets/session.js');
    const r = await fetch(${JSON.stringify(API)} + '/api/v1/jobs/' + encodeURIComponent(${JSON.stringify(jobId)}) + '/mock-pay', {
      method: 'POST',
      headers: {
        'X-CG-Anon-Id': session.getAnonId(),
        'X-CG-Session-Id': session.getSessionId(),
      },
    });
    if (!r.ok) throw new Error('mock-pay failed: ' + r.status);
    return true;
  })()`);
  await poll(async () => (await eventCount('unlock')) >= 1, 10000);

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
  console.log('真实浏览器按钮点击埋点端到端通过');
} finally {
  try { chrome && chrome.kill('SIGKILL'); } catch {}
  for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
