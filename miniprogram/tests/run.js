// 纯 JS 单元测试入口：node miniprogram/tests/run.js
const assert = require('assert');
const fs = require('fs');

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
const api = require('../utils/api.js');
const auth = require('../utils/auth.js');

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
test('randomHex 使用密码学安全随机源且输出长度正确', () => {
  assert.strictEqual(typeof tracker.randomHex, 'function');
  const a = tracker.randomHex(16);
  const b = tracker.randomHex(16);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.match(b, /^[0-9a-f]{32}$/);
  assert.notStrictEqual(a, b);
  const src = fs.readFileSync(require.resolve('../utils/tracker.js'), 'utf8');
  assert.ok(src.includes('getRandomValues'), '优先使用 getRandomValues 安全随机源');
  assert.ok(src.includes('拒绝生成匿名标识'), '无安全随机源时必须 fail-closed');
  assert.ok(!/Math\.random\(\)/.test(src), '不得回退 Math.random 生成 ID');
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const savedWx = globalThis.wx;
  try {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    globalThis.wx = undefined;
    assert.throws(() => tracker.randomHex(16), /安全随机源/);
  } finally {
    Object.defineProperty(globalThis, 'crypto', desc);
    globalThis.wx = savedWx;
  }
});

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

  console.log('\n[api.js createJob 多文件追加]');

  // 临时替身：用内存假后端驱动 api.createJob（HTTP/登录都走桩）
  async function withFakeServer(handler, fn) {
    const origEnsureLogin = auth.ensureLogin;
    const origGetToken = auth.getToken;
    const origUpload = http.upload;
    const origRequest = http.request;
    storage.clearMemory();
    env.setMock(false);
    auth.ensureLogin = async () => ({ token: 'test-token' });
    auth.getToken = () => 'test-token';
    http.upload = opts => Promise.resolve(handler.upload(opts));
    http.request = opts => Promise.resolve(handler.get(opts));
    try {
      await fn();
    } finally {
      auth.ensureLogin = origEnsureLogin;
      auth.getToken = origGetToken;
      http.upload = origUpload;
      http.request = origRequest;
    }
  }

  await asyncTest('追加遇 409 → 轮询到 done → 退避后重试成功 → 最终等 done 返回', async () => {
    const uploadCalls = [];
    const getCalls = [];
    const sleeps = [];
    let appendAttempts = 0;
    // 预置 GET 状态序列：等待第 1 个文件处理完、409 后等待、最终等待
    const statuses = ['parsing', 'reviewing', 'done', 'done', 'parsing', 'done'];
    const handler = {
      upload(opts) {
        uploadCalls.push({ formData: Object.assign({}, opts.formData), filePath: opts.filePath });
        if (!opts.formData || !opts.formData.job_id) {
          return { statusCode: 202, data: JSON.stringify({ job_id: 'job-1', status: 'queued' }) };
        }
        appendAttempts += 1;
        if (appendAttempts === 1) {
          return { statusCode: 409, data: JSON.stringify({ detail: '任务正在处理，请稍后再追加文件' }) };
        }
        return { statusCode: 202, data: JSON.stringify({ job_id: 'job-1', status: 'queued' }) };
      },
      get(opts) {
        getCalls.push(opts.path);
        const status = statuses.shift() || 'done';
        return { statusCode: 200, data: JSON.stringify({ id: 'job-1', status, report: { unlocked: false, risks: [] } }) };
      }
    };
    const statusUpdates = [];
    let result = null;
    await withFakeServer(handler, async () => {
      result = await api.createJob(
        [{ path: '/tmp/a.pdf' }, { path: '/tmp/b.pdf' }],
        null,
        {
          pollIntervalMs: 1,
          appendBackoffBaseMs: 10,
          appendTimeoutMs: 1000,
          sleep: ms => { sleeps.push(ms); return Promise.resolve(); },
          onStatus: j => statusUpdates.push(j.status)
        }
      );
    });
    assert.strictEqual(result.job_id, 'job-1');
    assert.strictEqual(result.status, 'done');
    assert.strictEqual(result.job.status, 'done');
    assert.strictEqual(uploadCalls.length, 3);
    assert.deepStrictEqual(uploadCalls[0].formData, {});
    assert.strictEqual(uploadCalls[1].formData.job_id, 'job-1');
    assert.strictEqual(uploadCalls[2].formData.job_id, 'job-1');
    assert.strictEqual(appendAttempts, 2);
    // 539 前先等上一次处理完成，409 后再次轮询
    assert.ok(getCalls.length >= 4);
    // 轮询间隔 1ms 的 sleep 若干，重试退避为 10ms
    assert.deepStrictEqual(sleeps.filter(ms => ms !== 1), [10]);
    assert.ok(statusUpdates.includes('parsing'));
    assert.strictEqual(statusUpdates[statusUpdates.length - 1], 'done');
  });

  await asyncTest('追加持续 409 时按指数退避重试并在上限后抛错', async () => {
    const uploadCalls = [];
    const sleeps = [];
    const handler = {
      upload(opts) {
        uploadCalls.push(opts);
        if (!opts.formData || !opts.formData.job_id) {
          return { statusCode: 202, data: JSON.stringify({ job_id: 'job-2', status: 'queued' }) };
        }
        return { statusCode: 409, data: JSON.stringify({ detail: '任务状态已变化，请刷新后重试' }) };
      },
      get() {
        return { statusCode: 200, data: JSON.stringify({ id: 'job-2', status: 'done' }) };
      }
    };
    let caught = null;
    await withFakeServer(handler, async () => {
      try {
        await api.createJob(
          [{ path: '/tmp/a.pdf' }, { path: '/tmp/b.pdf' }],
          null,
          {
            pollIntervalMs: 1,
            appendBackoffBaseMs: 10,
            appendBackoffMaxMs: 100,
            appendMaxAttempts: 3,
            appendTimeoutMs: 1000,
            sleep: ms => { sleeps.push(ms); return Promise.resolve(); }
          }
        );
      } catch (err) {
        caught = err;
      }
    });
    assert.ok(caught);
    assert.strictEqual(caught.statusCode, 409);
    assert.strictEqual(caught.jobId, 'job-2');
    assert.strictEqual(caught.message, '任务状态已变化，请刷新后重试');
    // 1 次首个文件 + 3 次追加尝试
    assert.strictEqual(uploadCalls.length, 4);
    assert.deepStrictEqual(sleeps, [10, 20]);
  });

  await asyncTest('全部文件合并后任务 failed 时返回 failed 信息', async () => {
    const handler = {
      upload() {
        return { statusCode: 202, data: JSON.stringify({ job_id: 'job-3', status: 'queued' }) };
      },
      get() {
        return { statusCode: 200, data: JSON.stringify({ id: 'job-3', status: 'failed', error: '处理失败，请稍后重试' }) };
      }
    };
    let result = null;
    await withFakeServer(handler, async () => {
      result = await api.createJob([{ path: '/tmp/a.pdf' }], null, { pollIntervalMs: 1, appendTimeoutMs: 1000 });
    });
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.error, '处理失败，请稍后重试');
  });

  await asyncTest('P0-2/P0-4：不硬编码客服微信、配置可覆盖、生产默认关闭 dev 登录且空配置隐藏入口', async () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.resolve(__dirname, '..');
    const cfgSource = fs.readFileSync(path.join(root, 'config.js'), 'utf8');
    assert.doesNotMatch(cfgSource, /contract_guard_kf/);
    assert.match(cfgSource, /customerWechat:\s*''/);
    assert.match(cfgSource, /allowDevLoginFallback:\s*false/);
    assert.match(cfgSource, /require\('\.\/config\.override\.js'\)/);
    assert.match(cfgSource, /apiBase:\s*'http:\/\/localhost:8000'/);
    const cfg = require('../config.js');
    assert.strictEqual(cfg.customerWechat, '');
    assert.strictEqual(cfg.allowDevLoginFallback, false);
    const example = fs.readFileSync(path.join(root, 'config.override.example.js'), 'utf8');
    assert.match(example, /https:\/\/api\.example\.com/);
    assert.match(example, /占位/);
    const redeemWxml = fs.readFileSync(path.join(root, 'pages/redeem/redeem.wxml'), 'utf8');
    const reportWxml = fs.readFileSync(path.join(root, 'pages/report/report.wxml'), 'utf8');
    const privacyWxml = fs.readFileSync(path.join(root, 'pages/privacy/privacy.wxml'), 'utf8');
    assert.match(redeemWxml, /wx:if="\{\{customerWechat\}\}"/);
    assert.match(reportWxml, /wx:if="\{\{customerWechat\}\}"/);
    assert.match(privacyWxml, /wx:if="\{\{customerWechat\}\}"/);
    assert.match(privacyWxml, /运营主体：硅基小馆/);
    assert.match(privacyWxml, /联系方式：904475094@qq\.com/);
    assert.match(privacyWxml, /虚拟数字服务/);
    assert.match(privacyWxml, /不支持退款/);
    assert.match(privacyWxml, /未能交付/);
    assert.doesNotMatch(privacyWxml, /\[待 owner 填写/);
    assert.match(privacyWxml, /第三方大语言模型/);
    assert.match(privacyWxml, /opencode-go \/ DeepSeek 模型服务/);
    assert.match(privacyWxml, /不发送支付账户信息、收款码、登录 token、浏览记录/);
    assert.match(privacyWxml, /TLS 终止与传输转发/);
    assert.match(privacyWxml, /Tailscale/);
    assert.match(privacyWxml, /14 天后轮转清理/);
    assert.match(privacyWxml, /每日加密异地备份/);
    assert.match(privacyWxml, /尚未启用自动异地备份/);
    assert.match(cfg.purchaseNote, /硅基小馆/);
    assert.match(cfg.purchaseNote, /904475094@qq\.com/);
    assert.match(cfg.purchaseNote, /仅已解锁的完整报告数字内容不支持退款/);
    assert.match(cfg.purchaseNote, /因我方原因未能交付解锁权益/);
    // 兑换/解锁操作前前置购买须知与退款限定
    assert.ok(redeemWxml.indexOf('{{purchaseNote}}') < redeemWxml.indexOf('id="') || redeemWxml.indexOf('{{purchaseNote}}') < redeemWxml.indexOf('placeholder="请输入兑换码（必填）"'), 'redeem.wxml 购买须知应在兑换输入之前');
    assert.ok(reportWxml.indexOf('{{purchaseNote}}') < reportWxml.indexOf('showRedeemPanel'), 'report.wxml 购买须知应在解锁按钮之前');
    assert.match(example, /仅已解锁的完整报告数字内容不支持退款/);
    const redeemJs = fs.readFileSync(path.join(root, 'pages/redeem/redeem.js'), 'utf8');
    assert.match(redeemJs, /if \(!config\.customerWechat\)/);
    const reportJs = fs.readFileSync(path.join(root, 'pages/report/report.js'), 'utf8');
    assert.match(reportJs, /if \(!config\.customerWechat\)/);
    assert.ok(fs.existsSync(path.join(root, 'config.override.example.js')));
  });

  console.log(`\n测试完成：通过 ${passed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})();
