/* global chrome */
// 扩展配置读写：API 地址、Web 地址、Mock 开关与登录态均保存在 chrome.storage.local。
export const DEFAULTS = {
  apiBase: 'http://localhost:8000',
  webBase: 'http://localhost:5173',
  mockMode: false,
};

export async function getSettings() {
  const stored = await chrome.storage.local.get([
    'cg_api_base',
    'cg_web_base',
    'cg_mock_mode',
  ]);
  return {
    apiBase: (stored.cg_api_base || DEFAULTS.apiBase).replace(/\/+$/, ''),
    webBase: (stored.cg_web_base || DEFAULTS.webBase).replace(/\/+$/, ''),
    mockMode: Boolean(stored.cg_mock_mode),
  };
}

export async function saveSettings(patch) {
  const data = {};
  if (patch.apiBase !== undefined) data.cg_api_base = patch.apiBase.trim().replace(/\/+$/, '');
  if (patch.webBase !== undefined) data.cg_web_base = patch.webBase.trim().replace(/\/+$/, '');
  if (patch.mockMode !== undefined) data.cg_mock_mode = Boolean(patch.mockMode);
  await chrome.storage.local.set(data);
}

export async function getAuth() {
  const stored = await chrome.storage.local.get(['cg_token', 'cg_user_id']);
  return { token: stored.cg_token || '', userId: stored.cg_user_id || '' };
}

export async function setAuth(token, userId) {
  const prev = await chrome.storage.local.get(['cg_token', 'cg_user_id']);
  const changed = (prev.cg_token && prev.cg_token !== token) || (prev.cg_user_id && userId && prev.cg_user_id !== String(userId));
  await chrome.storage.local.set({ cg_token: token, cg_user_id: userId || '' });
  if (changed) await chrome.storage.local.remove(['cg_job_tokens']);
}

export async function clearAuth() {
  await chrome.storage.local.remove(['cg_token', 'cg_user_id', 'cg_job_tokens']);
}

// 匿名任务只读令牌：jobId -> access_token（用于 X-Job-Token，跨阅读页/侧边栏共享）
export async function getJobTokens() {
  const stored = await chrome.storage.local.get(['cg_job_tokens']);
  const map = stored.cg_job_tokens;
  return map && typeof map === 'object' ? map : {};
}

export async function setJobToken(jobId, token) {
  if (!jobId || !token) return;
  const map = await getJobTokens();
  map[String(jobId)] = String(token);
  await chrome.storage.local.set({ cg_job_tokens: map });
}

export async function getJobToken(jobId) {
  if (!jobId) return '';
  const map = await getJobTokens();
  return map[String(jobId)] ? String(map[String(jobId)]) : '';
}

export async function clearJobToken(jobId) {
  if (!jobId) return;
  const map = await getJobTokens();
  if (Object.prototype.hasOwnProperty.call(map, String(jobId))) {
    delete map[String(jobId)];
    await chrome.storage.local.set({ cg_job_tokens: map });
  }
}

// 当前任务 / 文档状态（阅读页与侧边栏共享）。
export async function getCurrentJobId() {
  const stored = await chrome.storage.local.get(['cg_current_job']);
  return stored.cg_current_job || '';
}

export async function setCurrentJobId(jobId) {
  if (jobId) await chrome.storage.local.set({ cg_current_job: jobId });
  else await chrome.storage.local.remove(['cg_current_job']);
}

export async function getCurrentDoc() {
  const stored = await chrome.storage.local.get(['cg_current_doc']);
  return stored.cg_current_doc || null;
}

export async function setCurrentDoc(doc) {
  if (doc) await chrome.storage.local.set({ cg_current_doc: doc });
  else await chrome.storage.local.remove(['cg_current_doc']);
}
