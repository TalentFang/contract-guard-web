/* eslint-disable no-console */
// 真实异步服务器集成验证脚本（不依赖微信开发者工具）：
// 用 fetch 模拟 wx.request / wx.uploadFile / wx.login，驱动 miniprogram/utils/api.js
// 对真实运行的 FastAPI(uviroin) 做多文件 createJob → 轮询 → 追加 → done → 删除。
//
// 用法：
//   API_BASE=http://127.0.0.1:8137 node miniprogram/tests/real_server.js /tmp/a.pdf /tmp/b.pdf [...]
// 需后端开启 DEV_AUTH_ENABLED=true（wx.login dev 回落）与 WORKER_INLINE=true。
const fs = require('fs');
const path = require('path');

const apiBase = process.env.API_BASE || 'http://127.0.0.1:8000';
const files = process.argv.slice(2);
if (!files.length) {
  console.error('请传入至少 1 个 PDF/图片文件路径');
  process.exit(2);
}

// 在 require 小程序模块前注入 wx 全局对象（存储/登录/请求/上传）
const storageMap = new Map();
let uploadCallCount = 0;
global.wx = {
  getStorageSync(key) { return storageMap.has(key) ? storageMap.get(key) : ''; },
  setStorageSync(key, value) { storageMap.set(key, value); },
  removeStorageSync(key) { storageMap.delete(key); },
  login({ success, fail }) {
    // 每次运行用独立 code 换取独立 dev 用户，避免触发单用户配额
    const code = process.env.WX_CODE || `itest_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
    setImmediate(() => success({ code }));
    if (!success && fail) fail(new Error('no success callback'));
  },
  request(opts) {
    const headers = Object.assign({}, opts.header || {});
    const init = { method: opts.method || 'GET', headers };
    if (opts.data != null && init.method !== 'GET' && init.method !== 'HEAD') {
      init.body = JSON.stringify(opts.data);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    fetch(opts.url, init)
      .then(async res => {
        const text = await res.text();
        if (opts.success) opts.success({ statusCode: res.status, data: text, header: {} });
      })
      .catch(err => { if (opts.fail) opts.fail({ errMsg: err && err.message }); });
  },
  uploadFile(opts) {
    uploadCallCount += 1;
    const fileBuf = fs.readFileSync(opts.filePath);
    const form = new FormData();
    for (const k of Object.keys(opts.formData || {})) {
      form.append(k, String(opts.formData[k]));
    }
    form.append(opts.name || 'file', new Blob([fileBuf]), path.basename(opts.filePath));
    let listener = null;
    const task = { onProgressUpdate(cb) { listener = cb; } };
    const headers = Object.assign({}, opts.header || {});
    fetch(opts.url, { method: 'POST', headers, body: form })
      .then(async res => {
        if (listener) listener({ progress: 100 });
        const text = await res.text();
        if (opts.success) opts.success({ statusCode: res.status, data: text, header: {} });
      })
      .catch(err => { if (opts.fail) opts.fail({ errMsg: err && err.message }); });
    return task;
  }
};

// 指向目标服务器并关闭 Mock
const config = require('../config.js');
config.apiBase = apiBase;
config.useMock = false;
const env = require('../utils/env.js');
env.setMock(false);
const api = require('../utils/api.js');

// 跑一轮 createJob 并校验 done + 清理
async function runScenario(label, extraOptions, requireConflict) {
  const started = Date.now();
  const statuses = [];
  const conflicts = [];
  const result = await api.createJob(
    files.map(f => ({ path: f, name: path.basename(f) })),
    null,
    Object.assign({
      pollIntervalMs: 100,
      appendBackoffBaseMs: 100,
      onStatus: j => {
        if (j && j.status && statuses[statuses.length - 1] !== j.status) statuses.push(j.status);
      },
      onAppendConflict: info => conflicts.push(info)
    }, extraOptions || {})
  );
  console.log(JSON.stringify({
    scenario: label,
    apiBase,
    files: files.map(f => path.basename(f)),
    resultStatus: result.status,
    jobId: result.job_id,
    statuses,
    conflicts,
    uploadCalls: uploadCallCount,
    elapsedMs: Date.now() - started,
    risks: result.job && result.job.report && result.job.report.risks && result.job.report.risks.length
  }, null, 2));
  if (result.status !== 'done') {
    throw new Error(`createJob 未返回 done：${JSON.stringify({ status: result.status, error: result.error })}`);
  }
  if (requireConflict && !conflicts.length) {
    throw new Error('未触发真实后端 409，无法验证追加冲突重试路径');
  }
  // 再查一次并清理测试任务
  const job = await api.getJob(result.job_id);
  console.log(`[${label}] GET job status=${job.status} risks=${job.report && job.report.risks ? job.report.risks.length : 0}`);
  await api.deleteJob(result.job_id);
  console.log(`[${label}] DELETE ok`);
}

(async () => {
  // 场景 A：正式路径（每次追加前等上一轮处理完成）
  await runScenario('wait-before-append', {}, false);
  // 场景 B：跳过追加前等待，强制撞上 parsing/reviewing 的 409，验证自动轮询+退避重试
  await runScenario('force-409-retry', { _skipPreAppendWait: true, _preAppendDelayMs: 40 }, true);
  process.exit(0);
})().catch(err => {
  console.error('FAILED:', err && (err.stack || err.message));
  process.exit(1);
});
