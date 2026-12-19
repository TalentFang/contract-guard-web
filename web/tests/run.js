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
globalThis.window = {
  CG_CONFIG: {
    API_BASE: 'http://localhost:8000',
    PAYMENT_QR_URL: '/assets/payment-qr.jpg',
    ANALYTICS_ENDPOINT: '',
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
  assert.match(pair.code, /^[0-9a-f]{8}$/);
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

await test('静态检查：合规文案、真实收款码配置与关键恢复/历史 DOM 入口齐全', async () => {
  const config = fs.readFileSync(path.join(WEB_ROOT, 'assets/config.js'), 'utf8');
  assert.match(config, /PAYMENT_QR_URL:\s*'\/assets\/payment-qr\.jpg'/);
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
});

console.log(`\nWeb 测试结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
