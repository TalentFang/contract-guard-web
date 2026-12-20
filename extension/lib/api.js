// 扩展 API 客户端：统一封装真实 FastAPI 调用与本地 Mock 开关。
import { getSettings, getAuth, getJobToken, setJobToken, clearJobToken } from './config.js';
import { mockHandle } from './mock.js';

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request(path, options = {}) {
  const settings = await getSettings();
  // Mock 开关：不发起真实网络请求。
  if (settings.mockMode) {
    try {
      return await mockHandle(path, options);
    } catch (err) {
      throw new ApiError(err.message || 'Mock 请求失败', err.status || 0);
    }
  }

  const { token } = await getAuth();
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.jobId) {
    const jobToken = await getJobToken(options.jobId);
    if (jobToken) headers['X-Job-Token'] = jobToken;
  }
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 60000);
  let resp;
  try {
    resp = await fetch(settings.apiBase + path, {
      method: options.method || 'GET',
      headers,
      body: options.body,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') throw new ApiError('请求超时，请检查网络或后端服务', 0);
    throw new ApiError(`无法连接后端（${settings.apiBase}），可在设置中开启 Mock 演示`, 0);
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

// 配对码换取设备 token。
export async function pair(code) {
  return request('/api/v1/auth/pair', { method: 'POST', body: JSON.stringify({ code }) });
}

// 扩展主路径：提交 pdf.js 本地提取的文本载荷。
export async function createJobFromText(payload) {
  const form = new FormData();
  form.append('text_payload', JSON.stringify(payload));
  const res = await request('/api/v1/jobs', { method: 'POST', body: form, timeoutMs: 90000 });
  const jobId = res && (res.job_id || res.id);
  if (jobId && res.access_token) await setJobToken(jobId, res.access_token);
  return res;
}

export async function getJob(jobId) {
  return request(`/api/v1/jobs/${encodeURIComponent(jobId)}`, { jobId });
}

export async function redeemJob(jobId, code) {
  return request(`/api/v1/jobs/${encodeURIComponent(jobId)}/redeem`, {
    method: 'POST',
    jobId,
    body: JSON.stringify({ code }),
  });
}

export async function deleteJob(jobId) {
  const res = await request(`/api/v1/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE', jobId });
  await clearJobToken(jobId);
  return res;
}

export async function health() {
  return request('/api/v1/health');
}
