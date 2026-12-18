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
  await chrome.storage.local.set({ cg_token: token, cg_user_id: userId || '' });
}

export async function clearAuth() {
  await chrome.storage.local.remove(['cg_token', 'cg_user_id']);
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
