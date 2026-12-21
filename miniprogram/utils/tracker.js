/* global wx */
// 来源参数（scene / UTM）采集与匿名埋点：统一 M2 协议 POST /api/v1/events。
// 仅发送白名单事件与受限 props；不发送原始 job_id/user_id/token/合同文本/文件名。
// anon_id 本地随机 128bit 并 180 天轮换；session_id 会话级随机；每次请求带 X-CG-Client: miniprogram，无 Authorization。
const config = require('../config.js');
const storage = require('./storage.js');

const SOURCE_KEY = 'cg_source';
const TRACKED_KEYS = ['scene', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'from', 'channel', 'inviter'];
const ANON_KEY = 'cg_anon_id_v1';
const SESSION_KEY = 'cg_session_id';
const VISIT_KEY = 'cg_visit_logged';
const EVENTS_KEY = 'cg_events';
const ANON_ROTATE_MS = 180 * 86400000;
const ANON_RE = /^anon_[0-9a-f]{32}$/;
const SESSION_RE = /^sess_[0-9a-f]{24}$/;
const MAX_EVENTS = 50;
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'];
const MAX_PROP_STR = 120;

// 旧事件名 → 统一协议白名单事件。
const EVENT_MAP = {
  app_launch: 'visit',
  page_view: 'visit',
  redeem_entry_click: 'visit',
  upload_submit: 'upload_start',
  files_picked: 'upload_start',
  upload: 'upload_start',
  upload_start: 'upload_start',
  report_open: 'report_view',
  report_view_unlocked: 'report_view',
  report_view_locked: 'paywall_view',
  paywall_view: 'paywall_view',
  paywall_click: 'paywall_view',
  redeem_click: 'checkout_start',
  redeem_submit: 'checkout_start',
  pay: 'checkout_start',
  checkout_start: 'checkout_start',
  error: 'error',
};
const ALLOWED_EVENTS = new Set([
  'visit', 'upload_start', 'report_view', 'paywall_view', 'checkout_start', 'error',
]);
const ALLOWED_PROPS = new Set([
  'scenario', 'file_type', 'size_kb', 'mock', 'channel', 'result',
  'error_code', 'step', 'variant', 'page', 'scene', 'from',
]);

// 微信小程序 scene 形如 "1047" 或 URL 编码的 query（如 "utm_source%3Dx"）
function safeDecode(value) {
  if (typeof value !== 'string') return value === undefined || value === null ? '' : String(value);
  try {
    return decodeURIComponent(value);
  } catch (e) {
    return value;
  }
}

// 解析 "a=1&b=2" 形式的 scene 为对象
function parseSceneQuery(scene) {
  const text = safeDecode(scene);
  const out = {};
  if (!text || text.indexOf('=') === -1) return out;
  text.split('&').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx <= 0) return;
    const key = safeDecode(pair.slice(0, idx)).trim();
    const val = safeDecode(pair.slice(idx + 1)).trim();
    if (key && val) out[key] = val;
  });
  return out;
}

// 从 options/query 中提取来源字段（纯函数，便于测试）
function extractSource(options) {
  const query = (options && (options.query || options)) || {};
  const source = {};
  TRACKED_KEYS.forEach(key => {
    if (query[key] !== undefined && query[key] !== null && String(query[key]).trim() !== '') {
      source[key] = String(safeDecode(query[key])).trim();
    }
  });
  // scene 编码了完整 query 时展开其中的 utm/from 等参数
  if (source.scene) {
    const parsed = parseSceneQuery(source.scene);
    Object.keys(parsed).forEach(key => {
      if (TRACKED_KEYS.indexOf(key) !== -1 && !source[key]) source[key] = parsed[key];
    });
  }
  return source;
}

function getSource() {
  const saved = storage.get(SOURCE_KEY, {});
  return saved && typeof saved === 'object' ? saved : {};
}

// 合并写入来源参数（已有值不被空值覆盖）
function capture(options) {
  const incoming = extractSource(options);
  if (!Object.keys(incoming).length) return getSource();
  const merged = Object.assign({}, getSource(), incoming);
  storage.set(SOURCE_KEY, merged);
  return merged;
}

function captureLaunch(options) {
  return capture(options && options.query ? options.query : options);
}

function capturePage(options) {
  return capture(options || {});
}

function bytesToHex(bytes) {
  return Array.from(bytes, function (b) { return (b & 255).toString(16).padStart(2, '0'); }).join('');
}

function randomHex(byteLen) {
  const need = byteLen * 2;
  // 优先使用密码学安全随机源（支持的环境）；不可用时退化为多熵源混合，避免单一 Math.random。
  try {
    const c = (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') ? crypto
      : (typeof wx !== 'undefined' && wx && wx.crypto && typeof wx.crypto.getRandomValues === 'function') ? wx.crypto
        : null;
    if (c) {
      const bytes = new Uint8Array(byteLen);
      c.getRandomValues(bytes);
      return bytesToHex(bytes);
    }
    if (typeof wx !== 'undefined' && typeof wx.getRandomValuesSync === 'function') {
      const raw = wx.getRandomValuesSync({ length: byteLen });
      if (raw) {
        const arr = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
        if (arr.length >= byteLen) return bytesToHex(arr.slice(0, byteLen));
      }
    }
  } catch (e) { /* fallback */ }
  let out = '';
  let seed = (Date.now() ^ Math.floor((typeof performance !== 'undefined' && performance.now ? performance.now() : 0) * 1000)) >>> 0;
  while (out.length < need) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const mixed = (Math.floor(Math.random() * 0x100000000) ^ seed) >>> 0;
    out += mixed.toString(16).padStart(8, '0');
  }
  return out.slice(0, need);
}

function getAnonId(now = Date.now()) {
  let parsed = storage.get(ANON_KEY, null);
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch (e) { parsed = null; }
  }
  if (
    parsed && ANON_RE.test(parsed.id)
    && typeof parsed.rotatedAt === 'number'
    && now >= parsed.rotatedAt
    && now - parsed.rotatedAt < ANON_ROTATE_MS
  ) {
    return parsed.id;
  }
  const id = `anon_${randomHex(16)}`;
  storage.set(ANON_KEY, JSON.stringify({ id, rotatedAt: now }));
  return id;
}

function getSessionId() {
  let existing = storage.get(SESSION_KEY, '');
  if (typeof existing !== 'string' || !SESSION_RE.test(existing)) {
    existing = `sess_${randomHex(12)}`;
    storage.set(SESSION_KEY, existing);
  }
  return existing;
}

function sanitizeProps(props) {
  const out = {};
  if (!props || typeof props !== 'object') return out;
  Object.keys(props).forEach(key => {
    if (!ALLOWED_PROPS.has(key)) return;
    const val = props[key];
    if (typeof val === 'boolean') out[key] = val;
    else if (typeof val === 'number' && Number.isFinite(val)) out[key] = val;
    else if (typeof val === 'string') out[key] = val.slice(0, MAX_PROP_STR);
  });
  return out;
}

function collectUtm() {
  const source = getSource();
  const out = {};
  UTM_KEYS.forEach(key => {
    if (typeof source[key] === 'string' && source[key]) out[key] = source[key].slice(0, MAX_PROP_STR);
  });
  return out;
}

function buildPayload(event, props) {
  const name = EVENT_MAP[event] || event;
  if (!ALLOWED_EVENTS.has(name)) return null;
  // visit 每会话只上报一次（App onLaunch / 首屏 page_view 去重）。
  if (name === 'visit') {
    if (storage.get(VISIT_KEY, false)) return null;
    storage.set(VISIT_KEY, true);
  }
  const cleanProps = sanitizeProps(props || {});
  if (name === 'error' && !cleanProps.step) cleanProps.step = 'unknown';
  const trackId = props && typeof props.track_id === 'string' && /^[0-9a-f]{32}$/.test(props.track_id)
    ? props.track_id
    : '';
  const payload = Object.assign(
    {
      name,
      event_id: randomHex(12),
      anon_id: getAnonId(),
      session_id: getSessionId(),
      occurred_at: new Date().toISOString(),
    },
    collectUtm(),
    { props: cleanProps }
  );
  if (trackId) payload.track_id = trackId;

  try {
    const list = storage.get(EVENTS_KEY, []);
    if (Array.isArray(list)) {
      list.push(payload);
      storage.set(EVENTS_KEY, list.slice(-MAX_EVENTS));
    }
  } catch (e) { /* ignore */ }
  return payload;
}

function eventsEndpoint() {
  return config.trackUrl || (config.apiBase ? `${config.apiBase.replace(/\/+$/, '')}/api/v1/events` : '');
}

// 上报埋点：本地调试记录 + 统一协议 POST（trackUrl 缺省为 `${apiBase}/api/v1/events`）。
function track(event, props) {
  const payload = buildPayload(event, props);
  if (!payload) return null;
  const endpoint = eventsEndpoint();
  if (endpoint && typeof wx !== 'undefined' && wx.request) {
    wx.request({
      url: endpoint,
      method: 'POST',
      data: payload,
      header: { 'Content-Type': 'application/json', 'X-CG-Client': 'miniprogram' },
      timeout: 5000,
      complete() { /* 埋点失败不影响主流程 */ }
    });
  }
  return payload;
}

// 需要服务端 created_at 顺序（upload_start 先于建任务产生的 upload_success）时使用；
// 等待请求完成或短超时后 resolve，失败静默。
function trackAsync(event, props, options) {
  const payload = buildPayload(event, props);
  if (!payload) return Promise.resolve(null);
  const endpoint = eventsEndpoint();
  if (!endpoint || typeof wx === 'undefined' || !wx.request) return Promise.resolve(payload);
  const timeoutMs = (options && options.timeoutMs) || 1500;
  return new Promise(function (resolve) {
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      resolve(payload);
    }
    const timer = setTimeout(finish, timeoutMs);
    try {
      wx.request({
        url: endpoint,
        method: 'POST',
        data: payload,
        header: { 'Content-Type': 'application/json', 'X-CG-Client': 'miniprogram' },
        timeout: 5000,
        complete() { clearTimeout(timer); finish(); }
      });
    } catch (e) {
      clearTimeout(timer);
      finish();
    }
  });
}

function trackError(step, errorCode, extra) {
  return track('error', Object.assign({ step, error_code: errorCode }, extra || {}));
}

module.exports = {
  SOURCE_KEY,
  TRACKED_KEYS,
  EVENT_MAP,
  ALLOWED_EVENTS,
  safeDecode,
  parseSceneQuery,
  extractSource,
  getSource,
  capture,
  captureLaunch,
  capturePage,
  getAnonId,
  getSessionId,
  sanitizeProps,
  randomHex,
  track,
  trackAsync,
  trackError,
};
