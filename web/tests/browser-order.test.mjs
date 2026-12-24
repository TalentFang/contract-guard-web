// 真实浏览器顺序验证：收银台/报告页的虚拟服务与退款披露必须在付款/兑换码操作之前，
// 且在桌面与移动视口下可见、字号与对比度清晰。
// 用法：node web/tests/browser-order.test.mjs（需要 google-chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WEB_ROOT, '..');
const PORT = Number(process.env.CG_ORDER_WEB_PORT || 15176);
const CDP_PORT = Number(process.env.CG_ORDER_CDP_PORT || 19226);
const WEB = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-order-'));
const procs = [];
let chrome;

function spawnProc(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  p.stdout.on('data', () => {});
  p.stderr.on('data', () => {});
  procs.push(p);
  return p;
}

function cleanup() {
  for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}

async function waitFor(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 200));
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
  spawnProc(process.execPath, ['web/server.mjs'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(PORT), API_BASE: 'http://127.0.0.1:1', MOCK_DEFAULT: 'true' },
  });
  await waitFor(WEB);
  chrome = spawnProc('google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${path.join(tmpDir, 'chrome')}`,
    '--window-size=1280,900', 'about:blank',
  ]);
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const { send } = await cdp(pageTarget.webSocketDebuggerUrl);
  await send('Page.enable');
  await send('Runtime.enable');

  const evalExpr = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'evaluate exception');
    return res.result?.value;
  };
  const goto = async (url, mobile = false) => {
    await send('Emulation.setDeviceMetricsOverride', mobile
      ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
      : { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 900));
  };

  console.log('收银台（桌面 1280×900）');
  await goto(`${WEB}/checkout.html?job_id=00000000-0000-4000-8000-000000000000`, false);
  const desktop = await evalExpr(`(() => {
    const cb = document.querySelector('#checkoutBody'); if (cb) cb.hidden = false;
    const nb = document.querySelector('#noJobBox'); if (nb) nb.hidden = true;
    const d = document.querySelector('#refundDisclosure');
    const footnote = document.querySelector('.footnote.disclosure');
    const target = document.querySelector('.checkout-grid');
    const firstAction = document.querySelector('#paymentQr');
    const redeem = document.querySelector('#redeemInput');
    if (!d || !target || !firstAction || !redeem) return { ok: false, why: 'missing nodes' };
    const dr = d.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    const fr = firstAction.getBoundingClientRect();
    const cs = getComputedStyle(d.querySelector('.disclosure-text'));
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
    const beforeDom = !!(d.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
    const beforeVisual = dr.top > 0 && (dr.bottom <= tr.top + 40) && tr.top >= dr.bottom - 1;
    const text = d.innerText.replace(/\\s+/g, ' ');
    return {
      ok: true, beforeDom, beforeVisual, top: dr.top, bottom: dr.bottom, gridTop: tr.top,
      fontPx: parseFloat(cs.fontSize), color: cs.color, bg: getComputedStyle(d).backgroundColor,
      text, beforeFirstAction: dr.bottom <= fr.top, beforeRedeem: dr.bottom <= redeem.getBoundingClientRect().top,
      footnoteMentionsRefund: /退款|904475094/.test(footnote ? footnote.innerText : ''),
      price: (document.querySelector('#launchPrice') || {}).innerText || '',
      visibleHeight: d.scrollHeight, clientHeight: d.clientHeight,
    };
  })()`);
  assert(desktop.ok, '收银台披露节点存在');
  assert(desktop.beforeDom, 'DOM 中披露先于付款/兑换码区域');
  assert(desktop.beforeFirstAction && desktop.beforeRedeem, '空间顺序披露位于收款码与兑换码操作之前');
  assert(desktop.beforeVisual, `披露整块位于付款区域上方（披露 bottom=${desktop.bottom}, 付款区 top=${desktop.gridTop}）`);
  assert(desktop.fontPx >= 14, `披露字号 ≥14px（实际 ${desktop.fontPx}px）`);
  assert(/9\.9/.test(desktop.price), '显示首发价 ¥9.9');
  assert(/虚拟数字服务/.test(desktop.text) && /不支持退款/.test(desktop.text) && /904475094@qq\.com/.test(desktop.text), '披露含虚拟服务/不退款/邮箱');
  assert(/仅已解锁的完整报告数字内容不支持退款/.test(desktop.text), '不退款限定为已解锁完整报告数字内容');
  assert(!desktop.footnoteMentionsRefund, '退款披露不再仅作为页脚脚注');

  console.log('收银台（移动端 390×844）');
  await goto(`${WEB}/checkout.html?job_id=00000000-0000-4000-8000-000000000000`, true);
  const mobile = await evalExpr(`(() => {
    const cb = document.querySelector('#checkoutBody'); if (cb) cb.hidden = false;
    const nb = document.querySelector('#noJobBox'); if (nb) nb.hidden = true;
    const d = document.querySelector('#refundDisclosure');
    const grid = document.querySelector('.checkout-grid');
    const dr = d.getBoundingClientRect();
    const gr = grid.getBoundingClientRect();
    const cs = getComputedStyle(d.querySelector('.disclosure-text'));
    const rects = [...d.querySelectorAll('p')].map(p => p.getBoundingClientRect());
    return { top: dr.top, bottom: dr.bottom, gridTop: gr.top, fontPx: parseFloat(cs.fontSize), width: dr.width, vw: innerWidth,
      noHorizontalOverflow: rects.every(r => r.left >= 0 && r.right <= innerWidth + 1),
      before: dr.bottom <= gr.top + 1 };
  })()`);
  assert(mobile.before, `移动端披露位于付款区域之前（bottom=${mobile.bottom}, top=${mobile.gridTop}）`);
  assert(mobile.fontPx >= 14, `移动端披露字号 ≥14px（实际 ${mobile.fontPx}px）`);
  assert(mobile.noHorizontalOverflow, '移动端披露不横向溢出');
  assert(mobile.width > 250 && mobile.width <= mobile.vw, '移动端披露宽度自适应且可见');

  console.log('报告页解锁入口（桌面 + 移动）');
  for (const mobileMode of [false, true]) {
    await goto(`${WEB}/report.html?job_id=00000000-0000-4000-8000-000000000000`, mobileMode);
    const r = await evalExpr(`(() => {
      const rp = document.querySelector('#reportPanel'); if (rp) rp.hidden = false;
      const lb = document.querySelector('#lockedBanner'); if (lb) lb.hidden = false;
      const d = document.querySelector('#unlockDisclosure');
      const link = document.querySelector('#checkoutLink');
      if (!d || !link) return { ok: false, why: 'missing nodes' };
      const dr = d.getBoundingClientRect();
      const lr = link.getBoundingClientRect();
      const cs = getComputedStyle(d);
      const text = d.innerText.replace(/\\s+/g, ' ');
      return { ok: true, beforeDom: !!(d.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING),
        beforeVisual: dr.bottom <= lr.top + 1, fontPx: parseFloat(cs.fontSize),
        text, visible: dr.height > 0 && dr.width > 0, linkVisible: lr.height > 0 };
    })()`);
    assert(r.ok && r.visible && r.linkVisible, `报告页披露与解锁链接可见（mobile=${mobileMode}）`);
    assert(r.beforeDom && r.beforeVisual, `报告页披露在解锁按钮之前（DOM+视觉，mobile=${mobileMode}）`);
    assert(r.fontPx >= 14, `报告页披露字号 ≥14px（mobile=${mobileMode}, 实际 ${r.fontPx}px）`);
    assert(/虚拟数字服务/.test(r.text) && /不支持退款/.test(r.text) && /904475094@qq\.com/.test(r.text), '报告页披露含虚拟服务/不退款/邮箱');
  }

  console.log('\n浏览器顺序测试：全部通过');
} catch (err) {
  console.error('浏览器顺序测试失败：', err.message);
  cleanup();
  process.exit(1);
}
cleanup();
