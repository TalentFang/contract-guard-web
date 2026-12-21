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
  // 匿名统计标识：本地随机生成，180 天轮换；不含用户 id/设备指纹
  anonId: 'cg_anon_id_v1',
  // 新增：当前任务、历史报告索引与最近报告快照（刷新/切页后恢复状态）
  currentJob: 'cg_current_job',
  history: 'cg_history',
  jobCache: 'cg_job_cache',
};

// 本地存储可用性标记：任何写入失败（隐私模式/配额已满）都置为不可用，供页面提示用户。
let storageWriteOk = true;

export function reportStorageWrite(ok) {
  storageWriteOk = Boolean(ok);
}

export function isLocalStorageAvailable() {
  return storageWriteOk;
}

// 页面启动时探测 localStorage 是否可写（避免隐私模式下静默丢失状态）。
export function probeLocalStorage() {
  const probeKey = '__cg_storage_probe__';
  try {
    localStorage.setItem(probeKey, '1');
    const ok = localStorage.getItem(probeKey) === '1';
    if (ok) localStorage.removeItem(probeKey);
    reportStorageWrite(ok);
    return ok;
  } catch {
    reportStorageWrite(false);
    return false;
  }
}

export function cfg() {
  return window.CG_CONFIG || {};
}

function safeGet(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function safeSet(key, val) {
  try {
    localStorage.setItem(key, val);
    reportStorageWrite(true);
  } catch {
    reportStorageWrite(false);
  }
}

export function getClientId() {
  let id = safeGet(LS.clientId);
  if (!id) {
    id = (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
      ? globalThis.crypto.randomUUID()
      : `c_${randomHex(16)}`;
    safeSet(LS.clientId, id);
  }
  return id;
}

function isLocalHostname(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

// 仅本地开发页允许 localStorage/URL 覆盖 API 地址与 Mock 开关，防止生产环境 token 被外发到任意地址。
function isLocalPage() {
  const info = currentLocationInfo();
  return Boolean(info && isLocalHostname(info.hostname));
}

// 当前页面的协议/主机信息（浏览器 location 或测试 shim 的最小兼容）。
function currentLocationInfo() {
  if (typeof location === 'undefined' || !location) return null;
  try {
    const origin = (location.origin || (location.href ? new URL(location.href).origin : '')).replace(/\/+$/, '');
    if (!origin) return null;
    const parsed = new URL(origin);
    return {
      protocol: location.protocol || parsed.protocol,
      hostname: location.hostname || parsed.hostname,
      origin,
    };
  } catch {
    return null;
  }
}

export function getApiBase() {
  const stored = isLocalPage() ? safeGet(LS.apiBase) : '';
  const configured = (stored || cfg().API_BASE || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  // 生产部署默认同源（反代 /api）；本地开发自动回退到同主机的 8000 端口，保留本地默认体验。
  const info = currentLocationInfo();
  if (info) {
    if (isLocalHostname(info.hostname)) {
      const host = info.hostname === '::1' || info.hostname === '[::1]' ? '127.0.0.1' : info.hostname;
      return `${info.protocol}//${host}:8000`;
    }
    return info.origin;
  }
  return 'http://localhost:8000';
}

export function setApiBase(base) {
  if (!isLocalPage()) return;
  if (base) safeSet(LS.apiBase, String(base).replace(/\/+$/, ''));
}

export function clearApiBase() {
  try { localStorage.removeItem(LS.apiBase); } catch { reportStorageWrite(false); }
}

export function isMock() {
  if (!isLocalPage()) return false;
  const v = safeGet(LS.mock);
  if (v === '1') return true;
  if (v === '0') return false;
  return Boolean(cfg().MOCK_DEFAULT);
}

export function setMockMode(on) {
  if (!isLocalPage()) return;
  safeSet(LS.mock, on ? '1' : '0');
}

export function getToken() {
  return safeGet(LS.token);
}

export function getUserId() {
  return safeGet(LS.userId);
}

// 清理与登录身份绑定的本地缓存（报告快照/当前任务），避免切换账号后旧账号已解锁全文闪现。
function clearIdentityScopedCache() {
  try {
    localStorage.removeItem(LS.jobCache);
    localStorage.removeItem(LS.currentJob);
  } catch {
    reportStorageWrite(false);
  }
}

// 保存登录凭证：token 仍存原有 cg_token，保持与扩展/历史版本兼容。
export function setToken(token, userId = '') {
  if (!token) return;
  const prevToken = getToken();
  const prevUser = getUserId();
  safeSet(LS.token, token);
  if (userId) {
    safeSet(LS.userId, String(userId));
  } else if (prevToken && prevToken !== token) {
    // token 变化但未提供 user_id 时清除旧用户标识，避免历史记录归属错乱
    try { localStorage.removeItem(LS.userId); } catch { /* ignore */ }
  }
  const nextToken = getToken();
  const nextUser = getUserId();
  // 切换 token 或用户（含首次登录）时清理旧身份的报告快照与当前任务
  if ((prevToken && prevToken !== nextToken) || (prevUser && prevUser !== nextUser)) {
    clearIdentityScopedCache();
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(LS.token);
    localStorage.removeItem(LS.userId);
  } catch {
    reportStorageWrite(false);
  }
  // 登出时同步清理报告快照与当前任务，历史索引按 owner 保留但不会对匿名/新账号展示
  clearIdentityScopedCache();
}

// 匿名统计标识：128bit 随机，本地保存 180 天后轮换；不依赖用户 id、IP、设备指纹。
export const ANON_ROTATE_DAYS = 180;
const ANON_ROTATE_MS = ANON_ROTATE_DAYS * 24 * 60 * 60 * 1000;
const ANON_RE = /^anon_[0-9a-f]{32}$/;
const SESSION_RE = /^sess_[0-9a-f]{24}$/;

export function randomHex(byteLen) {
  // 只使用密码学安全随机源（CSPRNG）；不可用时 fail-closed 抛错，不退化到 Math.random。
  try {
    const c = (typeof globalThis !== 'undefined' && globalThis.crypto
      && typeof globalThis.crypto.getRandomValues === 'function') ? globalThis.crypto : null;
    if (c) {
      const buf = new Uint8Array(byteLen);
      c.getRandomValues(buf);
      return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (e) { /* fall through to fail closed */ }
  throw new Error('安全随机源不可用，拒绝生成匿名标识/事件 ID');
}

export function getAnonId(now = Date.now()) {
  try {
    const raw = safeGet(LS.anonId);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        parsed && ANON_RE.test(parsed.id)
        && Number.isFinite(parsed.rotatedAt)
        && now >= parsed.rotatedAt
        && now - parsed.rotatedAt < ANON_ROTATE_MS
      ) {
        return parsed.id;
      }
    }
  } catch { /* 无效/损坏则重新生成 */ }
  const id = `anon_${randomHex(16)}`;
  safeSet(LS.anonId, JSON.stringify({ id, rotatedAt: now }));
  return id;
}

// 页面会话级随机 id：仅存 sessionStorage，关闭标签页即失效（用于会话内去重/漏斗分析）。
let memorySessionId = '';
export function getSessionId() {
  try {
    const existing = sessionStorage.getItem('cg_session_id');
    if (existing && SESSION_RE.test(existing)) return existing;
    const id = `sess_${randomHex(12)}`;
    sessionStorage.setItem('cg_session_id', id);
    return id;
  } catch {
    if (!memorySessionId) memorySessionId = `sess_${randomHex(12)}`;
    return memorySessionId;
  }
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
  const local = isLocalPage();
  if (!local) {
    // 生产环境不允许旧缓存/URL 覆盖 API 地址或开启 Mock，避免 token 被发送到第三方。
    clearApiBase();
    try { localStorage.removeItem(LS.mock); } catch { /* ignore */ }
  }
  const incomingApi = local ? hash.get('api') : '';
  if (incomingApi) setApiBase(incomingApi);
  if (local && (hash.get('mock') === '1' || search.get('mock') === '1')) safeSet(LS.mock, '1');

  // 清理地址栏中的敏感 token 与临时开关，保留业务 query（如 checkout 的 job_id）
  if (incomingToken || hash.has('api') || hash.has('mock') || search.has('api') || search.has('mock')) {
    try {
      const q = new URLSearchParams(location.search);
      q.delete('api');
      q.delete('mock');
      const qs = q.toString();
      history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : ''));
    } catch { /* ignore */ }
  }
}

export { LS };
