// Web API 客户端：封装 FastAPI 契约 v1 调用与内置 Mock 开关。
import { getApiBase, getToken, getJobToken, setJobToken, clearJobToken, isMock } from './session.js';
import { mockHandle } from './mock.js';

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function jobHeaders(jobId) {
  const jobToken = getJobToken(jobId);
  return jobToken ? { 'X-Job-Token': jobToken } : {};
}

async function request(path, options = {}) {
  // 演示模式：全部走浏览器本地 Mock，不请求后端。
  if (isMock()) {
    try {
      return await mockHandle(path, options);
    } catch (err) {
      throw new ApiError(err.message || 'Mock 请求失败', err.status || 0);
    }
  }

  const base = getApiBase();
  const token = getToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 90000);
  let resp;
  try {
    resp = await fetch(base + path, {
      method: options.method || 'GET',
      headers,
      body: options.body,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') throw new ApiError('请求超时，请稍后重试', 0);
    throw new ApiError(`无法连接后端（${base}），可点击右上角“演示模式”离线体验`, 0);
  }
  clearTimeout(timer);

  let data = null;
  const text = await resp.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = { detail: text }; }
  }
  if (!resp.ok) {
    const detail = (data && (data.detail || data.message || data.error)) || `请求失败（${resp.status}）`;
    const msg = typeof detail === 'string' ? detail : JSON.stringify(detail);
    throw new ApiError(msg, resp.status);
  }
  return data;
}

// 生成一次性配对码（供扩展粘贴换取 token）。
export async function createPairCode() {
  return request('/api/v1/auth/pair-code', { method: 'POST' });
}

// 上传 PDF / 图片（multipart 字段名固定为 file）。
export async function createJobFromFile(file) {
  const form = new FormData();
  form.append('file', file, file.name || 'contract');
  const res = await request('/api/v1/jobs', { method: 'POST', body: form, timeoutMs: 120000 });
  const jobId = res && (res.job_id || res.id);
  if (jobId && res.access_token) setJobToken(jobId, res.access_token);
  return res;
}

export async function getJob(jobId, options = {}) {
  // 允许调用方传入更短的超时（如历史列表后台校验）；匿名任务通过 X-Job-Token 鉴权
  return request(`/api/v1/jobs/${encodeURIComponent(jobId)}`, {
    headers: jobHeaders(jobId),
    timeoutMs: options.timeoutMs,
  });
}

export async function redeemJob(jobId, code) {
  return request(`/api/v1/jobs/${encodeURIComponent(jobId)}/redeem`, {
    method: 'POST',
    headers: jobHeaders(jobId),
    body: JSON.stringify({ code }),
  });
}

export async function deleteJob(jobId, options = {}) {
  const res = await request(`/api/v1/jobs/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
    headers: jobHeaders(jobId),
    timeoutMs: options.timeoutMs,
  });
  clearJobToken(jobId);
  return res;
}

export async function health() {
  return request('/api/v1/health');
}
