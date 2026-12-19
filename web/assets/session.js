// 会话与配置管理：token / API 地址 / Mock 开关 / UTM / 本地任务与历史记录均最小化保存在 localStorage。
const LS = {
  token: 'cg_token',
  userId: 'cg_user_id',
  apiBase: 'cg_api_base',
  mock: 'cg_mock_mode',
  mockState: 'cg_mock_v1',
  utm: 'cg_utm',
  clientId: 'cg_client_id',
  events: 'cg_events',
  // 新增：当前任务、历史报告索引与最近报告快照（刷新/切页后恢复状态）
  currentJob: 'cg_current_job',
  history: 'cg_history',
  jobCache: 'cg_job_cache',
};

export function cfg() {
  return window.CG_CONFIG || {};
}

function safeGet(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function safeSet(key, val) {
  try { localStorage.setItem(key, val); } catch { /* 忽略隐私模式存储失败 */ }
}

export function getClientId() {
  let id = safeGet(LS.clientId);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : `c_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
    safeSet(LS.clientId, id);
  }
  return id;
}

export function getApiBase() {
  const base = safeGet(LS.apiBase) || cfg().API_BASE || 'http://localhost:8000';
  return base.replace(/\/+$/, '');
}

export function setApiBase(base) {
  if (base) safeSet(LS.apiBase, String(base).replace(/\/+$/, ''));
}

export function isMock() {
  const v = safeGet(LS.mock);
  if (v === '1') return true;
  if (v === '0') return false;
  return Boolean(cfg().MOCK_DEFAULT);
}

export function setMockMode(on) {
  safeSet(LS.mock, on ? '1' : '0');
}

export function getToken() {
  return safeGet(LS.token);
}

export function getUserId() {
  return safeGet(LS.userId);
}

// 保存登录凭证：token 仍存原有 cg_token，保持与扩展/历史版本兼容。
export function setToken(token, userId = '') {
  if (token) {
    const prev = getToken();
    safeSet(LS.token, token);
    if (userId) {
      safeSet(LS.userId, userId);
    } else if (prev && prev !== token) {
      // token 变化但未提供 user_id 时清除旧用户标识，避免历史记录归属错乱
      try { localStorage.removeItem(LS.userId); } catch { /* ignore */ }
    }
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(LS.token);
    localStorage.removeItem(LS.userId);
  } catch { /* ignore */ }
}

export function getUtm() {
  try {
    const raw = localStorage.getItem(LS.utm);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// 页面启动时调用：接收扩展通过 URL fragment 传来的 token/api/mock，以及 UTM 参数。
export function initSession() {
  const search = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));

  // 记录 UTM（仅首次或最新一次带 UTM 的访问）
  const utm = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
    const v = search.get(key) || hash.get(key);
    if (v) utm[key] = v.slice(0, 120);
  }
  if (Object.keys(utm).length) safeSet(LS.utm, JSON.stringify(utm));

  // 扩展跳转收银台时通过 fragment 传递（不会发送到服务端日志）
  const incomingToken = hash.get('token');
  const incomingUser = hash.get('user_id');
  if (incomingToken) {
    if (incomingUser) setToken(incomingToken, incomingUser);
    else setToken(incomingToken);
  }
  const incomingApi = hash.get('api');
  if (incomingApi) setApiBase(incomingApi);
  if (hash.get('mock') === '1' || search.get('mock') === '1') safeSet(LS.mock, '1');

  // 清理地址栏中的敏感 token 与临时开关，保留业务 query（如 checkout 的 job_id）
  if (incomingToken || incomingApi || hash.has('mock')) {
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch { /* ignore */ }
  }
}

export { LS };
