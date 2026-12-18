// 业务 API 封装：所有页面只通过这里访问后端（或 Mock）
const config = require('../config.js');
const http = require('./http.js');
const auth = require('./auth.js');
const env = require('./env.js');
const mock = require('./mock.js');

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

// 上传文件列表创建审查任务：
// 第 1 个文件 POST /api/v1/jobs（返回 job_id）；
// 后续文件复用同一端点并带 formData.job_id（需后端支持合并，见 README 说明）
async function createJob(files, onProgress) {
  if (!Array.isArray(files) || !files.length) throw new Error('请先选择要审查的文件');
  await auth.ensureLogin();
  if (env.isMock()) {
    // Mock 模式模拟一下上传进度
    if (typeof onProgress === 'function') onProgress({ index: 0, total: files.length, percent: 100 });
    return mock.createJob(files);
  }
  let jobId = '';
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const formData = jobId ? { job_id: jobId } : {};
    let res = await http.upload({
      path: '/api/v1/jobs',
      filePath: file.path,
      name: 'file',
      formData,
      token: auth.getToken(),
      onProgress: p => {
        if (typeof onProgress === 'function') {
          onProgress({ index: i, total: files.length, percent: (p && p.progress) || 0 });
        }
      }
    });
    // token 过期时重新登录并重试当前文件
    if (res && res.statusCode === 401) {
      await auth.ensureLogin(true);
      res = await http.upload({
        path: '/api/v1/jobs',
        filePath: file.path,
        name: 'file',
        formData,
        token: auth.getToken()
      });
    }
    const data = http.assertOk(res, '上传失败，请稍后重试');
    if (data && data.job_id) {
      jobId = data.job_id;
    } else if (i === 0) {
      throw new Error('上传响应缺少 job_id');
    }
  }
  return { job_id: jobId, status: 'queued' };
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
  config
};
