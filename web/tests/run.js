// Web 自动化测试（零依赖，node web/tests/run.js）：
// 覆盖刷新恢复、历史记录、删除与 404/失效 token/断网降级、Mock 全流程与静态合规检查。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');

// ---- 浏览器环境最小 shim（localStorage / window / location / history） ----
function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
    _map: map,
  };
}
globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();
globalThis.window = {
  CG_CONFIG: {
    API_BASE: 'http://localhost:8000',
    PAYMENT_QR_URL: '',
    ANALYTICS_ENDPOINT: '',
    LAUNCH_PRICE_CNY: '9.9',
    MOCK_DEFAULT: false,
  },
};
globalThis.location = {
  search: '',
  hash: '',
  pathname: '/upload',
  origin: 'http://127.0.0.1:5173',
  href: 'http://127.0.0.1:5173/upload',
};
globalThis.history = { replaceState: () => {} };

// 动态导入浏览器模块（在 shim 就绪之后）
const session = await import('../assets/session.js');
const store = await import('../assets/store.js');
const restore = await import('../assets/restore.js');
const api = await import('../assets/api.js');
const analytics = await import('../assets/analytics.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n    ') : err}`);
  }
}

function resetEnv() {
  localStorage.clear();
  location.search = '';
  location.hash = '';
  session.setMockMode(false);
}

function doneJob(id, overrides = {}) {
  return {
    id,
    status: 'done',
    report: {
      summary: { total_risks: 3, high: 2, medium: 1, low: 0 },
      unlocked: false,
      risks: [{ id: 'r1', level: 'high', title: '违约金偏高', quote: '...', page_no: 1, reason: '...', fix: '...' }],
    },
    ...overrides,
  };
}

console.log('Web 测试开始');

await test('刷新恢复：持久化 token/当前任务/历史，重新加载后可恢复并更新报告状态', async () => {
  resetEnv();
  session.setToken('token-abc', 'user-1');
  assert.equal(localStorage.getItem('cg_token'), 'token-abc');
  assert.equal(session.getToken(), 'token-abc');
  store.upsertHistory({ id: 'job-1', filename: '劳动合同.pdf', status: 'queued', createdAt: 1000 });
  store.setCurrentJob({ id: 'job-1', filename: '劳动合同.pdf', status: 'queued' });

  // 模拟刷新后页面只剩 localStorage：读取当前任务并用后端数据恢复
  const cur = store.getCurrentJob();
  assert.equal(cur.id, 'job-1');
  const res = await restore.fetchAndApplyJob(cur.id, { getJobFn: async () => doneJob('job-1') });
  assert.equal(res.ok, true);
  assert.equal(store.getCurrentJob().status, 'done');
  const history = store.getHistory();
  assert.equal(history.length, 1);
  assert.equal(history[0].status, 'done');
  assert.equal(history[0].total_risks, 3);
  assert.equal(history[0].unlocked, false);
  assert.equal(history[0].filename, '劳动合同.pdf');
  assert.ok(store.getJobSnapshot('job-1').report, '应缓存已完成报告快照');
});

await test('历史记录：按用户过滤、更新合并、排序、失效标记与移除', async () => {
  resetEnv();
  session.setToken('t1', 'user-1');
  store.upsertHistory({ id: 'j1', filename: 'A合同.pdf', status: 'queued', updatedAt: 100 });
  store.upsertHistory({ id: 'j2', filename: 'B合同.pdf', status: 'done', total_risks: 2, unlocked: true, updatedAt: 200 });
  session.setToken('t2', 'user-2');
  store.upsertHistory({ id: 'j3', filename: 'C合同.pdf', status: 'done', updatedAt: 300 });

  session.setToken('t1', 'user-1');
  let list = store.getHistory();
  assert.deepEqual(list.map((x) => x.id), ['j2', 'j1'], '按最近更新时间倒序');

  // upsert 合并保留文件名与创建时间
  store.upsertHistory({ id: 'j1', status: 'done', total_risks: 5, unlocked: false });
  list = store.getHistory();
  const j1 = list.find((x) => x.id === 'j1');
  assert.equal(j1.filename, 'A合同.pdf');
  assert.equal(j1.status, 'done');
  assert.equal(j1.total_risks, 5);
  assert.equal(list[0].id, 'j1', '最近更新应排在最前');

  store.markHistoryStatus('j2', 'expired');
  assert.equal(store.getHistory().find((x) => x.id === 'j2').status, 'expired');

  store.removeHistory('j1');
  list = store.getHistory();
  assert.deepEqual(list.map((x) => x.id), ['j2']);
});

await test('删除：调用 DELETE 成功后清理本地历史/快照/当前任务', async () => {
  resetEnv();
  session.setToken('t1', 'user-1');
  store.upsertHistory({ id: 'del-1', filename: '待删.pdf', status: 'done', total_risks: 1 });
  store.cacheJobSnapshot(doneJob('del-1'));
  store.setCurrentJob({ id: 'del-1' });
  let calledWith = '';
  const res = await restore.deleteJobAndLocal('del-1', {
    deleteJobFn: async (id) => { calledWith = id; return { deleted: true }; },
  });
  assert.equal(res.ok, true);
  assert.equal(calledWith, 'del-1');
  assert.equal(store.getHistory().length, 0);
  assert.equal(store.getJobSnapshot('del-1'), null);
  assert.equal(store.getCurrentJob(), null);
});

await test('删除降级：404 视为已删除并清理本地；网络失败保留本地并给出提示', async () => {
  resetEnv();
  store.upsertHistory({ id: 'gone-1', filename: '已删.pdf', status: 'done' });
  const res404 = await restore.deleteJobAndLocal('gone-1', {
    deleteJobFn: async () => { throw new api.ApiError('任务不存在或已删除', 404); },
  });
  assert.equal(res404.ok, true);
  assert.equal(res404.alreadyGone, true);
  assert.equal(store.getHistory().length, 0);

  store.upsertHistory({ id: 'keep-1', filename: '保留.pdf', status: 'done' });
  const resNet = await restore.deleteJobAndLocal('keep-1', {
    deleteJobFn: async () => { throw new api.ApiError('无法连接后端', 0); },
  });
  assert.equal(resNet.ok, false);
  assert.equal(resNet.kind, 'network');
  assert.match(resNet.message, /无法连接后端/);
  assert.equal(store.getHistory().length, 1, '网络失败不得误删本地记录');
});

await test('失效 token/404 降级：明确提示，401 保留本地记录，404 标记为已失效', async () => {
  resetEnv();
  session.setToken('bad-token', 'user-1');
  store.upsertHistory({ id: 'auth-1', filename: '权限.pdf', status: 'done' });
  const unauthorized = await restore.fetchAndApplyJob('auth-1', {
    getJobFn: async () => { throw new api.ApiError('登录已失效，请重新配对', 401); },
  });
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.kind, 'unauthorized');
  assert.match(unauthorized.message, /登录状态已失效/);
  assert.equal(store.getHistory().find((x) => x.id === 'auth-1').status, 'done', '鉴权失败不应误删/改状态');

  store.upsertHistory({ id: 'miss-1', filename: '过期.pdf', status: 'done' });
  const notFound = await restore.fetchAndApplyJob('miss-1', {
    getJobFn: async () => { throw new api.ApiError('任务不存在或已过期', 404); },
  });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.kind, 'not_found');
  assert.match(notFound.message, /不存在、已过期或已被删除/);
  assert.equal(store.getHistory().find((x) => x.id === 'miss-1').status, 'expired');
});

await test('断网降级：有本地快照时返回缓存报告供页面展示', async () => {
  resetEnv();
  store.upsertHistory({ id: 'net-1', filename: '缓存.pdf', status: 'done', total_risks: 3 });
  store.cacheJobSnapshot(doneJob('net-1'));
  const res = await restore.fetchAndApplyJob('net-1', {
    getJobFn: async () => { throw new api.ApiError('无法连接后端', 0); },
  });
  assert.equal(res.ok, false);
  assert.equal(res.kind, 'network');
  assert.ok(res.cached && res.cached.report, '应返回本地缓存快照');
  assert.equal(res.cached.report.summary.total_risks, 3);
});

await test('同步历史：逐个向后端校验，404 计数、401 提前停止并上报登录失效', async () => {
  resetEnv();
  session.setToken('t1', 'user-1');
  store.upsertHistory({ id: 'old-1', status: 'done', updatedAt: 1 });
  store.upsertHistory({ id: 'ok-1', status: 'done', updatedAt: 2 });
  const seen = [];
  const res = await restore.syncHistory({
    batchSize: 1,
    getJobFn: async (id) => {
      seen.push(id);
      if (id === 'ok-1') return doneJob('ok-1', { report: { summary: { total_risks: 4, high: 1, medium: 2, low: 1 }, unlocked: true, risks: [] } });
      throw new api.ApiError('任务不存在或已过期', 404);
    },
  });
  assert.deepEqual(seen, ['ok-1', 'old-1']);
  assert.equal(res.notFoundCount, 1);
  assert.equal(res.authExpired, false);
  const okItem = store.getHistory().find((x) => x.id === 'ok-1');
  assert.equal(okItem.total_risks, 4);
  assert.equal(okItem.unlocked, true);

  store.upsertHistory({ id: 'auth-2', status: 'done' });
  let calls = 0;
  const resAuth = await restore.syncHistory({
    batchSize: 1,
    getJobFn: async () => { calls += 1; throw new api.ApiError('登录已失效', 401); },
  });
  assert.equal(resAuth.authExpired, true);
  assert.equal(calls, 1, '登录失效后不应继续请求剩余条目');
});

await test('Mock 模式端到端：配对码保存 token → 上传持久化 → 轮询完成 → 兑换解锁 → 删除', async () => {
  resetEnv();
  session.setMockMode(true);
  const pair = await api.createPairCode();
  assert.match(pair.code, /^[0-9A-F]{32}$/);
  assert.equal(new Set(pair.code).size > 6, true, '配对码应为高熵随机值');
  session.setToken(pair.token, pair.user_id);
  assert.equal(session.getToken(), pair.token);

  const blob = new Blob(['%PDF-1.4 mock'], { type: 'application/pdf' });
  Object.defineProperty(blob, 'name', { value: '劳动合同.pdf' });
  const created = await api.createJobFromFile(blob);
  assert.ok(created.job_id);
  store.upsertHistory({ id: created.job_id, filename: '劳动合同.pdf', status: 'queued', mock: true });
  store.setCurrentJob({ id: created.job_id, filename: '劳动合同.pdf', status: 'queued' });

  // Mock 任务约 600ms 后完成，等待后模拟报告页恢复/轮询
  await new Promise((r) => setTimeout(r, 680));
  const restored = await restore.fetchAndApplyJob(created.job_id);
  assert.equal(restored.ok, true);
  assert.equal(restored.job.status, 'done');
  assert.ok(restored.job.report.summary.total_risks > 0);
  assert.equal(store.getHistory().find((x) => x.id === created.job_id).status, 'done');
  assert.ok(store.getJobSnapshot(created.job_id), '完成后应写入报告快照');

  await api.redeemJob(created.job_id, 'CG-MOCK');
  const unlocked = await restore.fetchAndApplyJob(created.job_id);
  assert.equal(unlocked.job.report.unlocked, true);
  assert.equal(store.getHistory().find((x) => x.id === created.job_id).unlocked, true);

  const del = await restore.deleteJobAndLocal(created.job_id);
  assert.equal(del.ok, true);
  assert.equal(store.getHistory().length, 0);
  const after = await restore.fetchAndApplyJob(created.job_id);
  assert.equal(after.kind, 'not_found');
});

await test('Session 兼容：token 仍存 cg_token，扩展 fragment 传入 token/api 可被接收并清理地址栏', async () => {
  resetEnv();
  location.hash = '#token=from-ext&api=http%3A%2F%2F127.0.0.1%3A9000&mock=0';
  session.initSession();
  assert.equal(localStorage.getItem('cg_token'), 'from-ext');
  assert.equal(session.getApiBase(), 'http://127.0.0.1:9000');
  assert.equal(session.getToken(), 'from-ext');
});

await test('历史隔离：未登录 getHistory 只返回匿名记录，登录只返回本人/无 owner 记录', async () => {
  resetEnv();
  session.setToken('t1', 'user-1');
  store.upsertHistory({ id: 'mine', filename: '我的.pdf', status: 'done' });
  session.clearToken();
  store.upsertHistory({ id: 'anon', filename: '匿名.pdf', status: 'done' });
  // 未登录（owner=''）不能看到 user-1 的历史
  assert.deepEqual(store.getHistory().map((x) => x.id), ['anon']);
  assert.deepEqual(store.getHistory('').map((x) => x.id), ['anon']);
  // 重新登录 user-1 只看到本人记录 + 无 owner 的匿名旧记录
  session.setToken('t1', 'user-1');
  const ids = store.getHistory().map((x) => x.id);
  assert.ok(ids.includes('mine'));
  assert.ok(ids.includes('anon'));
  // 切到 user-2 看不到 user-1 的记录
  session.setToken('t2', 'user-2');
  assert.deepEqual(store.getHistory().map((x) => x.id), ['anon']);
});

await test('快照隔离与清理：按 owner 读取、切账号/登出清理、TTL 过期自动失效', async () => {
  resetEnv();
  session.setToken('t1', 'user-1');
  store.upsertHistory({ id: 'snap-1', filename: '解锁.pdf', status: 'done', unlocked: true });
  store.cacheJobSnapshot({ ...doneJob('snap-1'), report: { ...doneJob('snap-1').report, unlocked: true } });
  store.setCurrentJob({ id: 'snap-1', filename: '解锁.pdf' });
  assert.ok(store.getJobSnapshot('snap-1'), '同账号可读取快照');

  // 直接写入其他 owner 快照，当前账号不可见
  store.cacheJobSnapshot({ ...doneJob('snap-1'), owner: 'user-other' });
  assert.equal(store.getJobSnapshot('snap-1'), null, 'owner 不一致的快照不可见');

  // 恢复本账号快照后切换账号：快照与当前任务被清理
  store.cacheJobSnapshot({ ...doneJob('snap-1'), owner: 'user-1' });
  session.setToken('t2', 'user-2');
  assert.equal(localStorage.getItem('cg_job_cache'), null, '切账号应清理快照');
  assert.equal(store.getJobSnapshot('snap-1'), null);

  // 登出同样清理快照
  session.setToken('t1', 'user-1');
  store.cacheJobSnapshot({ ...doneJob('snap-1') });
  session.clearToken();
  assert.equal(localStorage.getItem('cg_job_cache'), null, '登出应清理快照');
  assert.equal(store.getCurrentJob(), null);

  // TTL：把快照时间改为超过 24 小时，读取返回 null 并清理
  session.setToken('t1', 'user-1');
  store.cacheJobSnapshot(doneJob('snap-ttl'));
  const map = JSON.parse(localStorage.getItem('cg_job_cache'));
  map['snap-ttl'].savedAt = Date.now() - store.SNAPSHOT_TTL_MS - 1;
  localStorage.setItem('cg_job_cache', JSON.stringify(map));
  assert.equal(store.getJobSnapshot('snap-ttl'), null, '过期快照不应返回');
  assert.equal(JSON.parse(localStorage.getItem('cg_job_cache'))['snap-ttl'], undefined, '过期快照应被清理');
});

await test('删除降级补充：401/403 允许仅移除本地记录；localOnly 不调用 DELETE', async () => {
  resetEnv();
  session.setToken('t1', 'user-1');
  store.upsertHistory({ id: 'local-1', filename: '本地.pdf', status: 'done' });
  store.cacheJobSnapshot(doneJob('local-1'));
  store.setCurrentJob({ id: 'local-1' });
  const res = await restore.deleteJobAndLocal('local-1', {
    deleteJobFn: async () => { throw new api.ApiError('登录已失效', 401); },
  });
  assert.equal(res.ok, false);
  assert.equal(res.kind, 'unauthorized');
  assert.equal(res.canRemoveLocal, true);
  assert.equal(store.getHistory().length, 1, '401 时先保留本地，等待用户确认仅移除本地');
  let called = false;
  const local = await restore.deleteJobAndLocal('local-1', {
    localOnly: true,
    deleteJobFn: async () => { called = true; },
  });
  assert.equal(local.ok, true);
  assert.equal(local.localOnly, true);
  assert.equal(called, false, 'localOnly 不应再请求后端 DELETE');
  assert.equal(store.getHistory().length, 0);
  assert.equal(store.getJobSnapshot('local-1'), null);
  assert.equal(store.getCurrentJob(), null);
});

await test('同步历史跳过 expired 项；404 清理快照；fetchAndApplyJob 透传 timeoutMs', async () => {
  resetEnv();
  session.setToken('t1', 'user-1');
  store.upsertHistory({ id: 'exp-1', status: 'done' });
  store.markHistoryStatus('exp-1', 'expired');
  store.upsertHistory({ id: 'live-1', status: 'done' });
  const seen = [];
  const res = await restore.syncHistory({
    getJobFn: async (id, opts) => {
      seen.push([id, opts && opts.timeoutMs]);
      return doneJob(id);
    },
  });
  assert.deepEqual(seen.map((x) => x[0]), ['live-1'], 'expired 项不应再次请求后端');
  assert.equal(seen[0][1], 15000, '默认超时应透传');
  assert.equal(res.items.length, 2, '返回结果仍包含已失效项供用户清理');

  // 404 应清理本地快照并返回 cached=null
  store.upsertHistory({ id: 'gone-2', status: 'done' });
  store.cacheJobSnapshot(doneJob('gone-2'));
  const miss = await restore.fetchAndApplyJob('gone-2', {
    timeoutMs: 8000,
    getJobFn: async (id, opts) => {
      assert.equal(opts.timeoutMs, 8000);
      throw new api.ApiError('任务不存在', 404);
    },
  });
  assert.equal(miss.ok, false);
  assert.equal(miss.cached, null);
  assert.equal(store.getJobSnapshot('gone-2'), null, '404 后应清理本地快照');
  assert.equal(store.getHistory().find((x) => x.id === 'gone-2').status, 'expired');
});

await test('本地存储写入失败：标记不可用并给出提示文案，写入恢复后可重新可用', async () => {
  resetEnv();
  const originalSetItem = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    store.upsertHistory({ id: 'fail-1', status: 'queued' });
    assert.equal(store.isStorageAvailable(), false);
    assert.match(store.storageWarning(), /本地存储不可用/);
    // 探测同样能识别不可写
    assert.equal(session.probeLocalStorage(), false);
  } finally {
    localStorage.setItem = originalSetItem;
  }
  assert.equal(session.probeLocalStorage(), true);
  store.upsertHistory({ id: 'ok-2', status: 'queued' });
  assert.equal(store.isStorageAvailable(), true);
  assert.equal(store.storageWarning(), '');
});

await test('hidden 属性样式优先级：组件 display 规则不得让 hidden 元素仍显示', async () => {
  const css = fs.readFileSync(path.join(WEB_ROOT, 'assets/styles.css'), 'utf8');
  // 全局 [hidden] 必须使用 display:none !important，才能压过 .btn/.status-box/.resume-card 等 display 声明
  assert.match(css, /(^|\n)\s*\[hidden\]\s*\{[^}]*display:\s*none\s*!important\s*;?[^}]*\}/);
  // 组件规则不应使用 !important 反压 hidden（避免后续新增样式破坏隐藏语义）
  for (const cls of ['.btn', '.status-box', '.resume-card', '.history-list', '.success-box']) {
    const blockRe = new RegExp(`\\${cls}\\s*\\{([^}]*)\\}`, 'g');
    for (const match of css.matchAll(blockRe)) {
      const imp = match[1].match(/display\s*:\s*([^;]*!important)/);
      // 允许打印态用 display:none !important 隐藏按钮，但不得用其它 display 值压过 [hidden]
      if (imp) assert.match(imp[1], /^none\s*!important$/, `${cls} 不应以非 none 的 !important display 覆盖 [hidden]`);
    }
  }
  const uploadHtml = fs.readFileSync(path.join(WEB_ROOT, 'upload.html'), 'utf8');
  assert.match(uploadHtml, /<div id="resumeCard"[^>]*hidden>/);
  const reportHtml = fs.readFileSync(path.join(WEB_ROOT, 'report.html'), 'utf8');
  assert.match(reportHtml, /<button id="printBtn"[^>]*hidden>/);
  assert.match(reportHtml, /<button id="retryBtn"[^>]*hidden>/);
  assert.match(reportHtml, /<a id="reLoginLink"[^>]*hidden>/);
  const checkoutHtml = fs.readFileSync(path.join(WEB_ROOT, 'checkout.html'), 'utf8');
  assert.match(checkoutHtml, /<button id="checkoutRetryBtn"[^>]*hidden>/);
  assert.match(checkoutHtml, /id="redeemInput"[^>]*maxlength="128"/);
  const reportJs = fs.readFileSync(path.join(WEB_ROOT, 'assets/report.js'), 'utf8');
  assert.match(reportJs, /printBtn\.hidden = true/);
  assert.match(reportJs, /retryBtn\.hidden = true/);
  const checkoutJs = fs.readFileSync(path.join(WEB_ROOT, 'assets/checkout.js'), 'utf8');
  assert.match(checkoutJs, /if \(res\.ok\) \{[\s\S]*?checkoutRetryBtn\.hidden = true;/);
});

await test('P0-2/P0-1：配置支持生产同源/运行时注入并保留本地开发默认，收款码回退占位图', async () => {
  resetEnv();
  const cfg = globalThis.window.CG_CONFIG;
  const savedCfg = { ...cfg };
  const savedOrigin = location.origin;
  try {
    // 本地静态服务（127.0.0.1:5173）未配置 API_BASE 时回退到同主机 8000 端口
    cfg.API_BASE = '';
    location.origin = 'http://127.0.0.1:5173';
    assert.equal(session.getApiBase(), 'http://127.0.0.1:8000');
    // 生产同源部署：使用当前 origin（由反代 /api 到后端）
    location.origin = 'https://contractguard.example.com';
    assert.equal(session.getApiBase(), 'https://contractguard.example.com');
    // 生产环境忽略 localStorage.apiBase，显式运行时配置优先
    localStorage.setItem('cg_api_base', 'https://evil.example.com');
    assert.equal(session.getApiBase(), 'https://contractguard.example.com');
    session.setApiBase('https://evil.example.com');
    assert.equal(localStorage.getItem('cg_api_base'), 'https://evil.example.com');
    cfg.API_BASE = 'https://api.example.com';
    assert.equal(session.getApiBase(), 'https://api.example.com');

    // 生产环境忽略 URL ?api=/?mock=，且保留业务 query；token 仍可接收
    history.replaceState = () => {};
    location.search = '?job_id=keep-me&mock=1&api=http://evil.example.com';
    location.hash = '#token=prod-token&api=http%3A%2F%2Fevil.example.com&mock=1';
    session.setToken('');
    localStorage.removeItem('cg_mock_mode');
    session.initSession();
    assert.equal(session.getApiBase(), 'https://api.example.com');
    assert.equal(session.isMock(), false);
    assert.equal(localStorage.getItem('cg_mock_mode'), null);
    assert.equal(localStorage.getItem('cg_api_base'), null);
    assert.equal(session.getToken(), 'prod-token');

    // 本地开发 host 仍允许存储/URL 覆盖与 Mock
    location.origin = 'http://127.0.0.1:5173';
    location.search = '';
    location.hash = '#api=http%3A%2F%2F127.0.0.1%3A9000&mock=1';
    session.initSession();
    assert.equal(session.getApiBase(), 'http://127.0.0.1:9000');
    assert.equal(session.isMock(), true);
  } finally {
    session.clearApiBase();
    history.replaceState = () => {};
    location.origin = savedOrigin;
    location.search = '';
    location.hash = '';
    localStorage.removeItem('cg_mock_mode');
    Object.assign(cfg, savedCfg);
  }

  const config = fs.readFileSync(path.join(WEB_ROOT, 'assets/config.js'), 'utf8');
  assert.match(config, /API_BASE:\s*''/);
  assert.match(config, /PAYMENT_QR_URL:\s*''/);
  assert.match(config, /LAUNCH_PRICE_CNY:\s*'9\.9'/);
  assert.doesNotMatch(config, /payment-qr\.jpg/);
  // 配置层价格规范化：09.9/9.90 规范化为 9.9，非法值回退 9.9
  const vm = await import('node:vm');
  for (const [inputPrice, expectedPrice] of [[' 09.90 ', '9.9'], ['9.90', '9.9'], ['12.50', '12.5'], ['9.999', '9.9'], ['abc', '9.9'], ['0', '9.9']]) {
    const ctx = { window: { CG_CONFIG: { LAUNCH_PRICE_CNY: inputPrice } } };
    vm.runInNewContext(config, ctx);
    assert.equal(ctx.window.CG_CONFIG.LAUNCH_PRICE_CNY, expectedPrice, `config.js LAUNCH_PRICE_CNY=${JSON.stringify(inputPrice)} 应规范化为 ${expectedPrice}`);
  }
  assert.equal(fs.existsSync(path.join(WEB_ROOT, 'assets/payment-qr.svg')), true, '占位图应保留供回退');
  const checkoutJs = fs.readFileSync(path.join(WEB_ROOT, 'assets/checkout.js'), 'utf8');
  assert.match(checkoutJs, /cfg\(\)\.PAYMENT_QR_URL \|\| '\/assets\/payment-qr\.svg'/);
  assert.match(checkoutJs, /LAUNCH_PRICE_CNY \|\| '9\.9'/);
  const reportJs = fs.readFileSync(path.join(WEB_ROOT, 'assets/report.js'), 'utf8');
  assert.match(reportJs, /LAUNCH_PRICE_CNY \|\| '9\.9'/);
  const checkoutHtml = fs.readFileSync(path.join(WEB_ROOT, 'checkout.html'), 'utf8');
  assert.match(checkoutHtml, /首发价[\s\S]*¥[\s\S]*9\.9/);
  assert.match(checkoutHtml, /虚拟数字服务/);
  assert.match(checkoutHtml, /仅已解锁的完整报告数字内容不支持退款/);
  assert.match(checkoutHtml, /硅基小馆/);
  assert.match(checkoutHtml, /904475094@qq\.com/);
  assert.match(checkoutHtml, /未能交付/);
  assert.doesNotMatch(checkoutHtml, /待 owner|待填写|占位/);
  // 退款/虚拟服务/联系邮箱披露必须位于付款方式/收款码/兑换码操作之前（DOM 顺序）
  const disclosureIdx = checkoutHtml.indexOf('id="refundDisclosure"');
  const gridIdx = checkoutHtml.indexOf('class="checkout-grid"');
  const qrIdx = checkoutHtml.indexOf('id="paymentQr"');
  const redeemIdx = checkoutHtml.indexOf('id="redeemInput"');
  assert.ok(disclosureIdx > 0 && gridIdx > disclosureIdx, '收银台披露块应位于付款区域之前');
  assert.ok(qrIdx > disclosureIdx && redeemIdx > disclosureIdx, '退款披露应早于收款码与兑换码输入');
  const checkoutDisclosure = checkoutHtml.slice(disclosureIdx, gridIdx);
  assert.match(checkoutDisclosure, /仅已解锁的完整报告数字内容不支持退款/);
  assert.match(checkoutDisclosure, /904475094@qq\.com/);
  assert.match(checkoutDisclosure, /硅基小馆/);
  const footnoteMatch = checkoutHtml.match(/<p class="footnote">([\s\S]*?)<\/p>/);
  assert.ok(footnoteMatch, '收银台应保留页脚免责声明');
  assert.doesNotMatch(footnoteMatch[1], /不支持退款|904475094@qq\.com/, '退款与联系邮箱不应只放在页脚脚注');
  const reportHtml = fs.readFileSync(path.join(WEB_ROOT, 'report.html'), 'utf8');
  assert.match(reportHtml, /首发价[\s\S]*¥[\s\S]*9\.9/);
  const unlockDisclosureIdx = reportHtml.indexOf('id="unlockDisclosure"');
  const checkoutLinkIdx = reportHtml.indexOf('id="checkoutLink"');
  assert.ok(unlockDisclosureIdx > 0 && unlockDisclosureIdx < checkoutLinkIdx, '报告解锁前须知应位于解锁按钮之前');
  assert.match(reportHtml.slice(unlockDisclosureIdx, checkoutLinkIdx), /仅已解锁的完整报告数字内容不支持退款/);
  assert.match(reportHtml.slice(unlockDisclosureIdx, checkoutLinkIdx), /904475094@qq\.com/);
  const privacyHtml = fs.readFileSync(path.join(WEB_ROOT, 'privacy.html'), 'utf8');
  assert.match(privacyHtml, /第三方[\s\S]*大语言模型|第三方 AI 模型/);
  assert.match(privacyHtml, /opencode-go \/ DeepSeek 模型服务/);
  assert.match(privacyHtml, /不发送给模型的信息/);
  assert.match(privacyHtml, /TLS 终止与传输转发/);
  assert.match(privacyHtml, /Tailscale/);
  assert.match(privacyHtml, /云端不保存合同正文、报告数据库、收款码或模型密钥/);
  assert.match(privacyHtml, /保留 14 天后轮转清理/);
  assert.match(privacyHtml, /每日加密异地备份/);
  assert.match(privacyHtml, /当前 staging 尚未启用自动异地备份/);
  assert.match(privacyHtml, /上线前置/);
  assert.match(privacyHtml, /第 8 节渠道联系我们/);
});

await test('静态检查：合规文案与关键恢复/历史 DOM 入口齐全', async () => {
  for (const file of ['index.html', 'upload.html', 'report.html', 'checkout.html', 'privacy.html']) {
    const html = fs.readFileSync(path.join(WEB_ROOT, file), 'utf8');
    assert.match(html, /辅助参考，不构成法律意见/, `${file} 应保留合规文案`);
  }
  const uploadHtml = fs.readFileSync(path.join(WEB_ROOT, 'upload.html'), 'utf8');
  assert.match(uploadHtml, /id="historyList"/);
  assert.match(uploadHtml, /id="resumeCard"/);
  const reportHtml = fs.readFileSync(path.join(WEB_ROOT, 'report.html'), 'utf8');
  assert.match(reportHtml, /id="cacheBanner"/);
  assert.match(reportHtml, /href="\/upload#history"/);
  const checkoutHtml = fs.readFileSync(path.join(WEB_ROOT, 'checkout.html'), 'utf8');
  assert.match(checkoutHtml, /id="checkoutStatus"/);
  assert.match(checkoutHtml, /id="alreadyUnlocked"/);
  const uploadJs = fs.readFileSync(path.join(WEB_ROOT, 'assets/upload.js'), 'utf8');
  assert.match(uploadJs, /store\.upsertHistory/);
  assert.match(uploadJs, /deleteJobAndLocal/);
  assert.match(uploadJs, /canRemoveLocal/);
  assert.match(uploadJs, /localOnly:\s*true/);
  assert.match(uploadHtml, /id="storageWarning"/);
  assert.match(reportHtml, /id="storageWarning"/);

  // 收银台重试成功需复位表单与错误提示，并对齐 timeoutMs
  const checkoutJs = fs.readFileSync(path.join(WEB_ROOT, 'assets/checkout.js'), 'utf8');
  assert.match(checkoutJs, /if \(res\.ok\) \{[\s\S]*?checkoutBody\.hidden = false;/);
  assert.match(checkoutJs, /showError\(checkoutError, ''\)/);
  assert.match(checkoutJs, /fetchAndApplyJob\(jobId, \{ timeoutMs: 15000 \}\)/);
  assert.match(checkoutHtml, /id="storageWarning"/);

  // 报告页：404 清理快照、5xx 连续 4 次才放弃、登录失效/404 按钮改为移除本地记录并仅清理本地
  const reportJs = fs.readFileSync(path.join(WEB_ROOT, 'assets/report.js'), 'utf8');
  assert.match(reportJs, /store\.removeJobCache\(jobId\)/);
  assert.match(reportJs, /if \(consecutiveErrors >= 4\)/);
  assert.match(reportJs, /deleteJobBtn\.textContent = '移除本地记录'/);
  assert.match(reportJs, /localOnly:\s*true/);
  assert.match(reportJs, /showStorageWarning/);
});

await test('埋点上报：匿名 payload 不含 job_id/user_id 与 Authorization，仅白名单 props', async () => {
  resetEnv();
  const cfg = globalThis.window.CG_CONFIG;
  const saved = { ...cfg };
  const savedFetch = globalThis.fetch;
  const requests = [];
  try {
    cfg.ANALYTICS_ENDPOINT = 'https://events.example.test/collect';
    globalThis.fetch = async (url, opts) => {
      requests.push({ url, opts });
      return { ok: true };
    };
    session.setToken('user-token-123', 'user-1');
    const payload = analytics.track('upload_start', {
      track_id: 'a'.repeat(32),
      job_id: 'job-secret',
      user_id: 'user-secret',
      filename: 'contract.pdf',
      file_type: 'application/pdf',
      size_kb: 12,
      nested: { a: 1 },
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://events.example.test/collect');
    assert.equal('Authorization' in requests[0].opts.headers, false, '匿名上报不应带 Authorization');
    const body = JSON.parse(requests[0].opts.body);
    assert.equal(body.name, 'upload_start');
    assert.match(body.anon_id, /^anon_[0-9a-f]{32}$/);
    assert.match(body.session_id, /^sess_[0-9a-f]{24}$/);
    assert.match(body.event_id, /^[0-9a-f]{24}$/);
    assert.equal(body.track_id, 'a'.repeat(32));
    assert.equal(body.props.file_type, 'application/pdf');
    assert.equal(body.props.size_kb, 12);
    assert.equal('job_id' in body, false);
    assert.equal('job_id' in body.props, false);
    assert.equal('user_id' in body.props, false);
    assert.equal('filename' in body.props, false);
    assert.equal('nested' in body.props, false);
    assert.equal(JSON.stringify(body).includes('user-token-123'), false);
    assert.equal(payload.name, 'upload_start');
    // 本地调试记录同样不含 job_id/user_id
    const stored = JSON.parse(localStorage.getItem('cg_events'));
    const last = stored[stored.length - 1];
    assert.equal('job_id' in last, false);
    assert.equal('user_id' in last, false);
  } finally {
    globalThis.fetch = savedFetch;
    session.clearToken();
    Object.assign(cfg, saved);
  }
});

await test('事件白名单与旧事件映射：未知/服务端权威事件不上报', async () => {
  resetEnv();
  const cfg = globalThis.window.CG_CONFIG;
  const saved = { ...cfg };
  const savedFetch = globalThis.fetch;
  const requests = [];
  try {
    cfg.ANALYTICS_ENDPOINT = 'https://events.example.test/collect';
    globalThis.fetch = async (url, opts) => { requests.push(JSON.parse(opts.body)); return { ok: true }; };
    assert.equal(analytics.track('paywall_click', { job_id: 'x' }), null);
    assert.equal(analytics.track('upload_success', {}), null);
    assert.equal(analytics.track('report_done', {}), null);
    assert.equal(analytics.track('unlock', {}), null);
    assert.equal(requests.length, 0);
    analytics.track('upload', { file_type: 'image/png' });
    analytics.track('report', { unlocked: true });
    analytics.track('paywall', {});
    analytics.track('pay', { mock: false });
    analytics.track('web_open', {});
    analytics.trackError('upload', 'http_500');
    assert.deepEqual(requests.map((r) => r.name), [
      'upload_start', 'report_view', 'paywall_view', 'checkout_start', 'visit', 'error',
    ]);
    const err = requests.find((r) => r.name === 'error');
    assert.equal(err.props.step, 'upload');
    assert.equal(err.props.error_code, 'http_500');
  } finally {
    globalThis.fetch = savedFetch;
    Object.assign(cfg, saved);
  }
});

await test('anon_id：本地随机 128bit，同一周期稳定，180 天后轮换', async () => {
  resetEnv();
  const now = Date.now();
  const first = session.getAnonId(now);
  assert.match(first, /^anon_[0-9a-f]{32}$/);
  assert.equal(session.getAnonId(now + 1000), first);
  assert.equal(session.getAnonId(now + 179 * 86400000), first);
  const stored = JSON.parse(localStorage.getItem('cg_anon_id_v1'));
  assert.equal(stored.id, first);
  const rotated = session.getAnonId(now + 181 * 86400000);
  assert.match(rotated, /^anon_[0-9a-f]{32}$/);
  assert.notEqual(rotated, first);
  // 损坏/被篡改的 id 会重新生成
  localStorage.setItem('cg_anon_id_v1', JSON.stringify({ id: 'user-1', rotatedAt: now }));
  assert.notEqual(session.getAnonId(now), 'user-1');
});

await test('隐私披露：匿名统计口径、180 天轮换、云链路/备份与独立退款章节', async () => {
  const html = fs.readFileSync(path.join(WEB_ROOT, 'privacy.html'), 'utf8');
  assert.match(html, /anon_id/);
  assert.match(html, /180 天/);
  assert.match(html, /upload_start/);
  assert.match(html, /report_view/);
  assert.match(html, /运营主体：<\/strong>硅基小馆/);
  assert.match(html, /联系方式：<\/strong>904475094@qq\.com/);
  assert.match(html, /仅已解锁的完整报告数字内容不支持退款/);
  assert.match(html, /未能交付解锁权益/);
  assert.doesNotMatch(html, /\[待 owner 填写/);
  assert.doesNotMatch(html, /待 owner|上线前.*填写/);
  // 既有隐私/删除边界事实保持不变
  assert.match(html, /最长不超过 180 天/);
  assert.match(html, /不保留原始任务 ID/);
  // 章节归类：虚拟服务与退款为独立章节，不再放在“我们不做的事”下
  assert.match(html, /<h2>6\. 虚拟服务与退款<\/h2>/);
  assert.match(html, /<h2>7\. 我们不做的事<\/h2>/);
  assert.match(html, /<h2>8\. 联系我们<\/h2>/);
  const notDoneSection = html.split('<h2>7. 我们不做的事</h2>')[1].split('<h2>8. 联系我们</h2>')[0];
  assert.doesNotMatch(notDoneSection, /不支持退款|虚拟数字服务/);
  const refundSection = html.split('<h2>6. 虚拟服务与退款</h2>')[1].split('<h2>7. 我们不做的事</h2>')[0];
  assert.match(refundSection, /仅已解锁的完整报告数字内容不支持退款/);
  assert.match(refundSection, /904475094@qq\.com/);
});

await test('P0 回归：任务 API 携带 X-CG 匿名/会话头，upload_start 早于创建任务', async () => {
  resetEnv();
  const savedFetch = globalThis.fetch;
  let captured = null;
  try {
    session.setMockMode(false);
    const anon = session.getAnonId();
    const sess = session.getSessionId();
    globalThis.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 202, text: async () => JSON.stringify({ job_id: 'j1', track_id: 'a'.repeat(32) }) };
    };
    const file = new File([new Uint8Array([1, 2, 3])], 'c.pdf', { type: 'application/pdf' });
    await api.createJobFromFile(file);
    assert.ok(captured, '应发起创建任务请求');
    const h = captured.opts.headers || {};
    assert.equal(h['X-CG-Anon-Id'], anon);
    assert.equal(h['X-CG-Session-Id'], sess);
    assert.match(anon, /^anon_[0-9a-f]{32}$/);
    assert.match(sess, /^sess_[0-9a-f]{24}$/);
    // 静态检查真实上传页顺序：先 await 上报 upload_start，再调用 createJobFromFile
    const uploadSrc = fs.readFileSync(path.join(WEB_ROOT, 'assets', 'upload.js'), 'utf8');
    const analyticsImport = uploadSrc.split('\n').find((l) => l.includes("from './analytics.js'"));
    assert.ok(analyticsImport, 'upload.js 必须从 analytics.js 导入埋点函数');
    assert.match(analyticsImport, /\btrackAsync\b/, 'upload.js 必须实际导入 trackAsync，否则运行时报错且核心漏斗断链');
    const trackIdx = uploadSrc.indexOf("await trackAsync('upload_start'");
    const createIdx = uploadSrc.indexOf('createJobFromFile(file)');
    assert.ok(trackIdx >= 0 && createIdx > trackIdx, 'upload_start 必须在创建任务之前上报并等待完成');
    assert.equal(uploadSrc.includes("track('upload',"), false, '不应在上传成功后重复上报 upload_start');
    for (const rel of ['session.js', 'analytics.js']) {
      const src = fs.readFileSync(path.join(WEB_ROOT, 'assets', rel), 'utf8');
      assert.doesNotMatch(src, /Math\.random\s*\(/, `${rel} 不得使用 Math.random 兜底`);
    }
  } finally {
    globalThis.fetch = savedFetch;
    session.clearToken();
  }
});

await test('trackAsync：等待上报完成后 resolve，失败/超时静默不影响主流程', async () => {
  resetEnv();
  const cfg = globalThis.window.CG_CONFIG;
  const saved = { ...cfg };
  const savedFetch = globalThis.fetch;
  try {
    cfg.ANALYTICS_ENDPOINT = 'https://events.example.test/collect';
    let resolved = false;
    let release;
    globalThis.fetch = () => new Promise((resolve) => { release = () => { resolved = true; resolve({ ok: true }); }; });
    const p = analytics.trackAsync('upload_start', { file_type: 'pdf' }).then((payload) => ({ payload, seen: resolved }));
    assert.equal(resolved, false, '未收到响应前 trackAsync 不应 resolve');
    release();
    const { payload, seen } = await p;
    assert.equal(seen, true);
    assert.equal(payload.name, 'upload_start');
    // 上报异常静默
    globalThis.fetch = async () => { throw new Error('network'); };
    const p2 = await analytics.trackAsync('visit', {});
    assert.equal(p2.name, 'visit');
  } finally {
    globalThis.fetch = savedFetch;
    Object.assign(cfg, saved);
  }
});

console.log(`\nWeb 测试结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
