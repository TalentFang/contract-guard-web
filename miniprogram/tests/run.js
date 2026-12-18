// 纯 JS 单元测试入口：node miniprogram/tests/run.js
const assert = require('assert');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.message}`);
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.message}`);
  }
}

const reportUtil = require('../utils/report.js');
const tracker = require('../utils/tracker.js');
const mock = require('../utils/mock.js');
const http = require('../utils/http.js');
const poll = require('../utils/poll.js');
const storage = require('../utils/storage.js');
const env = require('../utils/env.js');

console.log('\n[report.js]');
test('未解锁只展示 1 条完整高风险，其余计入 lockedCount', () => {
  const report = mock.buildReport(false);
  const view = reportUtil.buildReportView(report);
  assert.strictEqual(view.unlocked, false);
  assert.strictEqual(view.visible.length, 1);
  assert.strictEqual(view.visible[0].level, 'high');
  assert.strictEqual(view.lockedCount, 3);
  assert.deepStrictEqual(view.summary, { total_risks: 4, high: 2, medium: 1, low: 1 });
});

test('已解锁展示全部风险并按高→中→低排序', () => {
  const report = mock.buildReport(true);
  const view = reportUtil.buildReportView(report);
  assert.strictEqual(view.unlocked, true);
  assert.strictEqual(view.visible.length, 4);
  assert.strictEqual(view.lockedCount, 0);
  assert.deepStrictEqual(view.visible.map(r => r.level), ['high', 'high', 'medium', 'low']);
});

test('后端未标 locked 但多条完整内容时仍只展示 1 条', () => {
  const report = {
    summary: { total_risks: 3, high: 1, medium: 1, low: 1 },
    unlocked: false,
    risks: [
      { id: 'a', level: 'medium', title: 'x', quote: 'q', reason: 'r', fix: 'f' },
      { id: 'b', level: 'high', title: 'y', quote: 'q2', reason: 'r2', fix: 'f2' },
      { id: 'c', level: 'low', title: 'z', quote: 'q3', reason: 'r3', fix: 'f3' }
    ]
  };
  const view = reportUtil.buildReportView(report);
  assert.strictEqual(view.visible.length, 1);
  assert.strictEqual(view.visible[0].id, 'b');
  assert.strictEqual(view.lockedCount, 2);
});

test('summary 缺失时按 risks 兜底计算', () => {
  const view = reportUtil.buildReportView({
    unlocked: true,
    risks: [{ level: 'high' }, { level: 'low' }, { level: 'low' }]
  });
  assert.deepStrictEqual(view.summary, { total_risks: 3, high: 1, medium: 0, low: 2 });
});

test('空报告不报错且无锁定占位', () => {
  const view = reportUtil.buildReportView(null);
  assert.deepStrictEqual(view.summary, { total_risks: 0, high: 0, medium: 0, low: 0 });
  assert.strictEqual(view.visible.length, 0);
  assert.strictEqual(view.lockedCount, 0);
});

test('decorateRisk 生成等级/页码展示字段', () => {
  const item = reportUtil.decorateRisk({ id: 'r1', level: 'high', title: 'T', quote: 'Q', reason: 'R', fix: 'F', page_no: 2 });
  assert.strictEqual(item.levelLabel, '高风险');
  assert.strictEqual(item.levelShort, '高');
  assert.strictEqual(item.levelClass, 'level-high');
  assert.strictEqual(item.pageText, '第 2 页');
});

test('buildLockPlaceholders 最多 3 个占位', () => {
  const list = reportUtil.buildLockPlaceholders(5, 3);
  assert.strictEqual(list.length, 3);
  assert.strictEqual(list[2].more, true);
  assert.strictEqual(list[2].moreCount, 2);
  assert.strictEqual(reportUtil.buildLockPlaceholders(0).length, 0);
});

console.log('\n[tracker.js]');
test('extractSource 提取 scene / UTM 参数', () => {
  const source = tracker.extractSource({ scene: '1047', utm_source: 'wx', from: 'poster', utm_medium: '' });
  assert.strictEqual(source.scene, '1047');
  assert.strictEqual(source.utm_source, 'wx');
  assert.strictEqual(source.from, 'poster');
  assert.strictEqual(source.utm_medium, undefined);
});

test('parseSceneQuery 解析 URL 编码的 scene query', () => {
  const source = tracker.extractSource({ scene: encodeURIComponent('utm_source=share&utm_campaign=launch') });
  assert.strictEqual(source.utm_source, 'share');
  assert.strictEqual(source.utm_campaign, 'launch');
  assert.strictEqual(source.scene, 'utm_source=share&utm_campaign=launch');
});

test('capture 合并来源且不被空参数覆盖', () => {
  storage.clearMemory();
  tracker.capture({ utm_source: 'p1', scene: '1001' });
  tracker.capture({});
  const merged = tracker.capture({ utm_campaign: 'c1' });
  assert.strictEqual(merged.utm_source, 'p1');
  assert.strictEqual(merged.scene, '1001');
  assert.strictEqual(merged.utm_campaign, 'c1');
  const saved = tracker.getSource();
  assert.strictEqual(saved.utm_source, 'p1');
});

console.log('\n[env.js]');
test('useMock 默认值来自 config，可被本地开关覆盖', () => {
  storage.clearMemory();
  assert.strictEqual(env.isMock(), false);
  env.setMock(true);
  assert.strictEqual(env.isMock(), true);
  env.setMock(false);
  assert.strictEqual(env.isMock(), false);
});

console.log('\n[http.js]');
test('parseBody 解析 JSON 字符串与处理非 JSON', () => {
  assert.deepStrictEqual(http.parseBody({ data: '{"a":1}' }), { a: 1 });
  assert.deepStrictEqual(http.parseBody({ data: 'not-json' }), { raw: 'not-json' });
  assert.deepStrictEqual(http.parseBody({ data: { b: 2 } }), { b: 2 });
});

test('assertOk 2xx 返回 body，非 2xx 抛出后端 detail', () => {
  assert.deepStrictEqual(http.assertOk({ statusCode: 202, data: '{"job_id":"j1"}' }), { job_id: 'j1' });
  let caught = null;
  try {
    http.assertOk({ statusCode: 400, data: '{"detail":"兑换码无效"}' });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof Error);
  assert.strictEqual(caught.message, '兑换码无效');
  assert.strictEqual(caught.statusCode, 400);
});

console.log('\n[mock.js]');
test('Mock 任务状态按时间推进到 done', () => {
  const base = 1000000;
  const job = { created_at: base, redeemed: false };
  assert.strictEqual(mock.computeStatus(job, base), 'queued');
  assert.strictEqual(mock.computeStatus(job, base + 1200), 'parsing');
  assert.strictEqual(mock.computeStatus(job, base + 3000), 'reviewing');
  assert.strictEqual(mock.computeStatus(job, base + 5000), 'done');
});

test('Mock 解锁前仅 1 条高风险完整、其余 locked 且敏感字段为空', () => {
  const locked = mock.buildReport(false);
  const fullCount = locked.risks.filter(r => !r.locked).length;
  assert.strictEqual(fullCount, 1);
  const lockedRisks = locked.risks.filter(r => r.locked);
  assert.strictEqual(lockedRisks.length, 3);
  lockedRisks.forEach(r => {
    assert.strictEqual(r.quote, '');
    assert.strictEqual(r.reason, '');
    assert.strictEqual(r.fix, '');
  });
});

test('Mock 解锁后可看到全部风险', () => {
  const unlocked = mock.buildReport(true);
  assert.strictEqual(unlocked.unlocked, true);
  assert.strictEqual(unlocked.risks.length, 4);
  assert.ok(unlocked.risks.every(r => r.quote && r.fix));
});

test('Mock 创建/查询/解锁/删除完整流程', () => {
  storage.clearMemory();
  const created = mock.createJob([{ name: 'contract.pdf', path: '/tmp/a.pdf' }]);
  assert.ok(created.job_id);
  assert.strictEqual(created.status, 'queued');
  // 强制任务进入 done 状态
  const jobs = storage.get(mock.JOBS_KEY, {});
  jobs[created.job_id].created_at = Date.now() - 10000;
  storage.set(mock.JOBS_KEY, jobs);
  const job = mock.getJob(created.job_id);
  assert.strictEqual(job.status, 'done');
  assert.strictEqual(job.report.unlocked, false);
  assert.strictEqual(job.report.risks.length, 4);
  assert.deepStrictEqual(mock.redeemJob(created.job_id, 'ABC123'), { unlocked: true });
  const afterRedeem = mock.getJob(created.job_id);
  assert.strictEqual(afterRedeem.report.unlocked, true);
  assert.deepStrictEqual(mock.deleteJob(created.job_id), { deleted: true });
  assert.throws(() => mock.getJob(created.job_id), /任务不存在/);
  assert.throws(() => mock.redeemJob(created.job_id, 'x'), /任务不存在/);
  assert.throws(() => mock.redeemJob('any', '   '), /请输入兑换码/);
});

console.log('\n[poll.js]');
(async () => {
  await asyncTest('状态从 queued→done 后停止轮询并 resolve', async () => {
    const statuses = ['queued', 'parsing', 'reviewing', 'done'];
    let i = 0;
    const updates = [];
    const poller = poll.pollJob(
      () => ({ status: statuses[Math.min(i++, statuses.length - 1)] }),
      'j1',
      { interval: 5, timeout: 1000, onUpdate: j => updates.push(j.status) }
    );
    const job = await poller.promise;
    assert.strictEqual(job.status, 'done');
    assert.deepStrictEqual(updates, ['queued', 'parsing', 'reviewing', 'done']);
  });

  await asyncTest('failed 状态直接结束', async () => {
    const poller = poll.pollJob(() => ({ status: 'failed', error: 'boom' }), 'j2', { interval: 5, timeout: 500 });
    const job = await poller.promise;
    assert.strictEqual(job.status, 'failed');
    assert.strictEqual(job.error, 'boom');
  });

  await asyncTest('超时返回 POLL_TIMEOUT 错误', async () => {
    const poller = poll.pollJob(() => ({ status: 'parsing' }), 'j3', { interval: 5, timeout: 20 });
    let err = null;
    try {
      await poller.promise;
    } catch (e) {
      err = e;
    }
    assert.ok(err);
    assert.strictEqual(err.code, 'POLL_TIMEOUT');
  });

  await asyncTest('stop() 后不再继续请求', async () => {
    let calls = 0;
    const poller = poll.pollJob(() => { calls += 1; return { status: 'parsing' }; }, 'j4', { interval: 10, timeout: 500 });
    await new Promise(r => setTimeout(r, 25));
    poller.stop();
    const callsAtStop = calls;
    await new Promise(r => setTimeout(r, 30));
    assert.strictEqual(calls, callsAtStop);
  });

  console.log(`\n测试完成：通过 ${passed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})();
