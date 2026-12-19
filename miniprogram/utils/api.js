// 业务 API 封装：所有页面只通过这里访问后端（或 Mock）
const config = require('../config.js');
const http = require('./http.js');
const auth = require('./auth.js');
const env = require('./env.js');
const mock = require('./mock.js');

const SETTLED_STATUSES = { done: true, failed: true };

// 带鉴权的 JSON 请求：401 时自动重新登录并重试一次
async function authedRequest(path, method, data) {
  await auth.ensureLogin();
  let res = await http.request({ path, method, data, token: auth.getToken() });
  if (res && res.statusCode === 401) {
    await auth.ensureLogin(true);
    res = await http.request({ path, method, data, token: auth.getToken() });
  }
  return http.assertOk(res, '请求失败，请稍后重试');
}

// 默认延时函数（可被单测 options.sleep 替换）
function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 归一化追加上传/等待任务完成的配置
function buildWaitOptions(options) {
  const o = options || {};
  return {
    pollIntervalMs: o.pollIntervalMs || config.appendPollIntervalMs || 500,
    timeoutMs: o.appendTimeoutMs || config.pollTimeoutMs || 120000,
    maxAttempts: o.appendMaxAttempts || config.appendMaxAttempts || 6,
    backoffBaseMs: o.appendBackoffBaseMs == null ? (config.appendBackoffBaseMs || 1000) : o.appendBackoffBaseMs,
    backoffMaxMs: o.appendBackoffMaxMs || config.appendBackoffMaxMs || 8000,
    now: o.now || (() => Date.now()),
    sleep: o.sleep || defaultSleep,
    onStatus: typeof o.onStatus === 'function' ? o.onStatus : null,
    onAppendConflict: typeof o.onAppendConflict === 'function' ? o.onAppendConflict : null,
    // 仅集成测试用于强制触发追加 409（生产路径默认每次追加前先等上一轮处理完成）
    skipPreAppendWait: Boolean(o._skipPreAppendWait),
    preAppendDelayMs: o._preAppendDelayMs || 0
  };
}

// 上报任务状态给页面（忽略 UI 回调异常）
function notifyStatus(ctx, job) {
  if (!ctx.onStatus) return;
  try {
    ctx.onStatus(job);
  } catch {
    // 忽略页面回调异常
  }
}

// 轮询 GET /api/v1/jobs/{id} 直到 done/failed；用于：
// 1) 追加文件前等待上一次处理结束；2) 追加遇 409 后等待重试；3) 全部文件合并后等最终 done
async function waitForSettled(jobId, ctx) {
  const startedAt = ctx.now();
  for (;;) {
    const job = await authedRequest(`/api/v1/jobs/${encodeURIComponent(jobId)}`, 'GET');
    notifyStatus(ctx, job);
    if (job && SETTLED_STATUSES[job.status]) return job;
    if (ctx.now() - startedAt > ctx.timeoutMs) {
      const err = new Error('等待任务处理超时，可稍后在报告页刷新');
      err.code = 'POLL_TIMEOUT';
      err.jobId = jobId;
      throw err;
    }
    await ctx.sleep(ctx.pollIntervalMs);
  }
}

// 上传单个文件；token 过期（401）时重新登录并重试一次
async function uploadFile(file, formData, onProgress) {
  await auth.ensureLogin();
  const opts = {
    path: '/api/v1/jobs',
    filePath: file.path,
    name: 'file',
    formData,
    token: auth.getToken(),
    onProgress
  };
  let res = await http.upload(opts);
  if (res && res.statusCode === 401) {
    await auth.ensureLogin(true);
    opts.token = auth.getToken();
    res = await http.upload(opts);
  }
  return res;
}

// 提取 409 响应里的后端提示文案
function conflictMessage(res) {
  const body = http.parseBody(res);
  const detail = body && (body.detail || body.message || body.error || body.msg);
  if (!detail) return '任务处理中，追加文件失败，请稍后重试';
  return typeof detail === 'string' ? detail : JSON.stringify(detail);
}

// 上传文件列表创建审查任务：
// 第 1 个文件 POST /api/v1/jobs（返回 job_id）；
// 后续文件复用同一端点并带 formData.job_id，按后端「逐张追加」协议串行合并。
// 后端在 parsing/reviewing 阶段会对追加返回 409，因此：
// - 每次追加前先等待上一轮处理结束（done/failed）；
// - 追加请求遇到 409 时轮询任务直到 done/failed，再按指数退避重试；
// - 全部文件追加完成后，等待最终任务 done（若 failed 返回失败信息）。
// options（可选）：{ onStatus(job), pollIntervalMs, appendTimeoutMs, appendMaxAttempts,
//   appendBackoffBaseMs, appendBackoffMaxMs, sleep, now }
async function createJob(files, onProgress, options) {
  if (!Array.isArray(files) || !files.length) throw new Error('请先选择要审查的文件');
  await auth.ensureLogin();
  if (env.isMock()) {
    // Mock 模式模拟一下上传进度
    if (typeof onProgress === 'function') onProgress({ index: 0, total: files.length, percent: 100 });
    return mock.createJob(files);
  }
  const ctx = buildWaitOptions(options);
  let jobId = '';
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    // 追加前先等上一轮处理结束，避免在 parsing/reviewing 期间被后端 409 拒绝
    if (i > 0 && jobId) {
      if (ctx.skipPreAppendWait) {
        // 测试钩子：稍等片刻让后端进入 parsing/reviewing，再验证 409 重试路径
        if (ctx.preAppendDelayMs > 0) await ctx.sleep(ctx.preAppendDelayMs);
      } else {
        await waitForSettled(jobId, ctx);
      }
    }
    const progressCb = p => {
      if (typeof onProgress === 'function') {
        onProgress({ index: i, total: files.length, percent: (p && p.progress) || 0 });
      }
    };
    let attempt = 0;
    for (;;) {
      attempt += 1;
      const formData = jobId ? { job_id: jobId } : {};
      const res = await uploadFile(file, formData, progressCb);
      // 追加请求遇 409（任务处理中 / 状态已变化）：等任务结束并退避后重试
      if (jobId && res && res.statusCode === 409) {
        if (attempt >= ctx.maxAttempts) {
          const err = new Error(conflictMessage(res));
          err.statusCode = 409;
          err.body = http.parseBody(res);
          err.jobId = jobId;
          throw err;
        }
        if (ctx.onAppendConflict) {
          try {
            ctx.onAppendConflict({ attempt, statusCode: 409 });
          } catch {
            // 忽略回调异常
          }
        }
        await waitForSettled(jobId, ctx);
        const delay = Math.min(ctx.backoffMaxMs, ctx.backoffBaseMs * Math.pow(2, attempt - 1));
        await ctx.sleep(delay);
        continue;
      }
      const data = http.assertOk(res, '上传失败，请稍后重试');
      if (data && data.job_id) {
        jobId = data.job_id;
      } else if (!jobId) {
        throw new Error('上传响应缺少 job_id');
      }
      break;
    }
  }
  // 全部文件合并完成：等待最终处理结束再返回（避免报告页/上传页读到中间态）
  const finalJob = await waitForSettled(jobId, ctx);
  if (finalJob.status === 'failed') {
    return { job_id: jobId, status: 'failed', error: finalJob.error || '审查失败，请重新上传或稍后重试', job: finalJob };
  }
  return { job_id: jobId, status: finalJob.status, job: finalJob };
}

// 查询任务状态/报告
async function getJob(jobId) {
  if (!jobId) throw new Error('缺少任务编号');
  if (env.isMock()) return mock.getJob(jobId);
  return authedRequest(`/api/v1/jobs/${encodeURIComponent(jobId)}`, 'GET');
}

// 兑换码解锁报告
async function redeemJob(jobId, code) {
  const trimmed = String(code || '').trim();
  if (!jobId) throw new Error('缺少任务编号');
  if (!trimmed) throw new Error('请输入兑换码');
  if (env.isMock()) return mock.redeemJob(jobId, trimmed);
  return authedRequest(`/api/v1/jobs/${encodeURIComponent(jobId)}/redeem`, 'POST', { code: trimmed });
}

// 删除任务与报告
async function deleteJob(jobId) {
  if (!jobId) throw new Error('缺少任务编号');
  if (env.isMock()) return mock.deleteJob(jobId);
  return authedRequest(`/api/v1/jobs/${encodeURIComponent(jobId)}`, 'DELETE');
}

// 可选健康检查
async function health() {
  if (env.isMock()) return { ok: true, mock: true };
  const res = await http.request({ path: '/api/v1/health', method: 'GET' });
  return http.assertOk(res, '服务暂不可用');
}

module.exports = {
  createJob,
  getJob,
  redeemJob,
  deleteJob,
  health,
  // 供页面读取当前是否 Mock
  isMock: env.isMock,
  config,
  // 仅测试使用
  _waitForSettled: waitForSettled,
  _buildWaitOptions: buildWaitOptions
};
