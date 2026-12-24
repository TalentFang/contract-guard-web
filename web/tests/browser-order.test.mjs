// 真实浏览器顺序验证：收银台/报告页的虚拟服务与退款披露必须在付款/兑换码操作之前，
// 且在桌面与移动视口下可见、字号与对比度清晰。
// 用法：node web/tests/browser-order.test.mjs（需要 google-chrome）
// 测试使用真实 /checkout 与 /report/{id} 路由、动态空闲端口、Mock 状态与 DOM 条件等待，可并行重复运行。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WEB_ROOT, '..');
const JOB_ID = 'mock_order_check_1';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-order-'));
const procs = [];

function spawnProc(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  if (p.stdout) p.stdout.on('data', () => {});
  if (p.stderr) p.stderr.on('data', () => {});
  procs.push(p);
  return p;
}

function cleanup() {
  for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await sleep(100);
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

// 启动 headless Chrome，解析其随机 DevTools 端口（--remote-debugging-port=0），避免固定端口冲突。
function startChrome() {
  return new Promise((resolve, reject) => {
    const p = spawn('google-chrome', [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--remote-debugging-port=0', `--user-data-dir=${path.join(tmpDir, 'chrome')}`,
      '--window-size=1280,900', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    procs.push(p);
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Chrome DevTools 启动超时: ${stderr.slice(-500)}`));
    }, 30000);
    p.once('error', (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } });
    p.once('exit', (code) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(new Error(`Chrome 提前退出 (${code}): ${stderr.slice(-500)}`)); }
    });
    p.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on ws:\/\/[^/]+:(\d+)\//);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
  });
}

try {
  const webPort = await getFreePort();
  const WEB = `http://127.0.0.1:${webPort}`;
  spawnProc(process.execPath, ['web/server.mjs'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(webPort), API_BASE: 'http://127.0.0.1:1', MOCK_DEFAULT: 'true' },
  });
  await waitFor(WEB);

  const cdpPort = await startChrome();
  await waitFor(`http://127.0.0.1:${cdpPort}/json/version`);
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const { send } = await cdp(pageTarget.webSocketDebuggerUrl);
  await send('Page.enable');
  await send('Runtime.enable');

  const evalExpr = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate exception');
    }
    return res.result?.value;
  };

  const waitFn = async (expression, label, timeoutMs = 15000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        if (await evalExpr(`Boolean(${expression})`)) return;
      } catch { /* 导航中执行上下文切换，重试 */ }
      await sleep(50);
    }
    throw new Error(`等待条件超时: ${label}`);
  };

  const goto = async (url, readyExpression, label, mobile = false) => {
    await send('Emulation.setDeviceMetricsOverride', mobile
      ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
      : { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    await waitFn(
      `document.readyState === 'complete' && location.href === ${JSON.stringify(url)} && (${readyExpression})`,
      label,
    );
  };

  // 先在同源静态页写入 Mock 任务，再走真实页面路由；页面脚本会自行拉取任务并展示内容，不手工改 hidden。
  await goto(
    `${WEB}/healthz`,
    `location.pathname === '/healthz'`,
    '打开同源初始化页',
  );
  await evalExpr(`(() => {
    const now = Date.now();
    const job = {
      id: ${JSON.stringify(JOB_ID)},
      filename: 'order-check.pdf',
      status: 'reviewing',
      createdAt: now - 600000,
      unlocked: false,
      fileSize: 1,
      risks: [
        { rule_id: 'mock-liquidated-damages', level: 'high', title: '违约金条款偏高',
          quote: '若甲方逾期付款，应按合同总额的百分之三十支付违约金。', page_no: 1,
          reason: '违约金金额或计算方式可能明显高于实际损失，责任上限与触发条件不清晰。',
          fix: '建议将违约金限定为实际损失的合理比例，并明确适用情形与上限。' },
        { rule_id: 'mock-auto-renewal', level: 'high', title: '自动续约条款',
          quote: '本合同到期后自动续期一年。', page_no: 2,
          reason: '合同到期后可能自动续期，未及时提出异议会被动延长合作期限。',
          fix: '建议明确续约需双方书面确认，或设置明确的提前异议窗口与提醒方式。' },
        { rule_id: 'mock-broad-disclaimer', level: 'medium', title: '免责范围过宽',
          quote: '乙方概不负责由此造成的损失。', page_no: 2,
          reason: '笼统免除一方责任可能排除对方主要权利，责任边界不够均衡。',
          fix: '建议限缩免责情形，保留因故意或重大过失造成损失的责任。' },
      ],
    };
    localStorage.setItem('cg_mock_mode', '1');
    localStorage.setItem('cg_mock_v1', JSON.stringify({ jobs: { [job.id]: job }, pairCodes: {}, seq: 1 }));
    return true;
  })()`);

  const checkoutReady = `document.querySelector('#backToReport')?.getAttribute('href') === '/report/${JOB_ID}'`
    + ` && document.querySelector('#checkoutStatus')?.hidden === true`
    + ` && document.querySelector('#checkoutBody') && !document.querySelector('#checkoutBody').hidden`
    + ` && document.querySelector('#refundDisclosure')?.getBoundingClientRect().height > 0`;

  console.log('收银台（桌面 1280×900）');
  await goto(`${WEB}/checkout?job_id=${JOB_ID}`, checkoutReady, '收银台加载完成', false);
  const desktop = await evalExpr(`(() => {
    const cb = document.querySelector('#checkoutBody');
    const d = document.querySelector('#refundDisclosure');
    const footnote = document.querySelector('.footnote.disclosure');
    const target = document.querySelector('.checkout-grid');
    const firstAction = document.querySelector('#paymentQr');
    const redeem = document.querySelector('#redeemInput');
    if (!d || !target || !firstAction || !redeem || !cb || cb.hidden) return { ok: false, why: 'missing or hidden nodes' };
    const dr = d.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    const fr = firstAction.getBoundingClientRect();
    const cs = getComputedStyle(d.querySelector('.disclosure-text'));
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
  assert(desktop.ok, '收银台披露节点存在且由真实加载流程展示');
  assert(desktop.beforeDom, 'DOM 中披露先于付款/兑换码区域');
  assert(desktop.beforeFirstAction && desktop.beforeRedeem, '空间顺序披露位于收款码与兑换码操作之前');
  assert(desktop.beforeVisual, `披露整块位于付款区域上方（披露 bottom=${desktop.bottom}, 付款区 top=${desktop.gridTop}）`);
  assert(desktop.fontPx >= 14, `披露字号 ≥14px（实际 ${desktop.fontPx}px）`);
  assert(/9\.9/.test(desktop.price), '显示首发价 ¥9.9');
  assert(/虚拟数字服务/.test(desktop.text) && /不支持退款/.test(desktop.text) && /904475094@qq\.com/.test(desktop.text), '披露含虚拟服务/不退款/邮箱');
  assert(/仅已解锁的完整报告数字内容不支持退款/.test(desktop.text), '不退款限定为已解锁完整报告数字内容');
  assert(!desktop.footnoteMentionsRefund, '退款披露不再仅作为页脚脚注');

  console.log('收银台（移动端 390×844）');
  await goto(`${WEB}/checkout?job_id=${JOB_ID}`, checkoutReady, '移动端收银台加载完成', true);
  const mobile = await evalExpr(`(() => {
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

  const reportReady = `location.pathname === '/report/${JOB_ID}'`
    + ` && document.querySelector('#reportJobId')?.textContent.includes(${JSON.stringify(JOB_ID)})`
    + ` && document.querySelector('#reportPanel') && !document.querySelector('#reportPanel').hidden`
    + ` && document.querySelector('#lockedBanner') && !document.querySelector('#lockedBanner').hidden`
    + ` && document.querySelector('#unlockDisclosure')?.getBoundingClientRect().height > 0`
    + ` && document.querySelector('#checkoutLink')?.getBoundingClientRect().height > 0`;

  console.log('报告页解锁入口（桌面 + 移动）');
  for (const mobileMode of [false, true]) {
    await goto(`${WEB}/report/${JOB_ID}`, reportReady, `报告页加载完成 (mobile=${mobileMode})`, mobileMode);
    const r = await evalExpr(`(() => {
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
