// 匿名埋点：仅发送白名单事件与受限 props；不发送原始 job_id、user_id、合同文本、IP、文件名或联系人信息。
// anon_id 本地随机生成并 180 天轮换；每次页面会话生成独立 session_id。
import { LS, cfg, getApiBase, getUtm, getAnonId, getSessionId } from './session.js';

// 旧事件名到 M2 统一协议的映射（仅允许白名单事件）。
const EVENT_MAP = {
  web_open: 'visit',
  upload: 'upload_start',
  report: 'report_view',
  paywall: 'paywall_view',
  pay: 'checkout_start',
  error: 'error',
};
const ALLOWED_EVENTS = new Set([
  'visit',
  'upload_start',
  'report_view',
  'paywall_view',
  'checkout_start',
  'error',
]);
// props 白名单：仅允许产品维度，明确排除 job_id/user_id/token/filename/quote/content 等。
const ALLOWED_PROPS = new Set([
  'scenario',
  'file_type',
  'size_kb',
  'mock',
  'channel',
  'result',
  'error_code',
  'step',
  'variant',
  'page',
  'scene',
  'from',
]);
const MAX_PROP_STR = 120;

// 生成事件幂等 id（服务端用于短时间窗去重）。
function eventId() {
  try {
    const bytes = new Uint8Array(12);
    (globalThis.crypto || crypto).getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

// 仅发送 referrer 的源站，避免泄露来源页路径/查询串。
function referrerOrigin() {
  try {
    if (typeof document === 'undefined' || !document.referrer) return '';
    return new URL(document.referrer).origin.slice(0, 200);
  } catch {
    return '';
  }
}

// 合并本地已记录 UTM 与当前页 URL 中的 UTM（仅允许三个标准键，截断长度）。
function collectUtm() {
  const fromUrl = {};
  try {
    const search = new URLSearchParams(location.search || '');
    const hash = new URLSearchParams((location.hash || '').replace(/^#/, ''));
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
      const v = search.get(key) || hash.get(key);
      if (v) fromUrl[key] = v.slice(0, MAX_PROP_STR);
    }
  } catch { /* ignore */ }
  const stored = getUtm();
  const utm = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
    const v = stored && stored[key] ? String(stored[key]).slice(0, MAX_PROP_STR) : fromUrl[key];
    if (v) utm[key] = v;
  }
  return utm;
}

// 过滤 props：仅保留白名单字段与标量值，丢弃 job_id/user_id/长文本/嵌套对象。
export function sanitizeProps(props = {}) {
  const out = {};
  if (!props || typeof props !== 'object') return out;
  for (const key of Object.keys(props)) {
    if (!ALLOWED_PROPS.has(key)) continue;
    const val = props[key];
    if (typeof val === 'boolean') out[key] = val;
    else if (typeof val === 'number' && Number.isFinite(val)) out[key] = val;
    else if (typeof val === 'string') out[key] = val.slice(0, MAX_PROP_STR);
  }
  return out;
}

function buildPayload(event, props = {}) {
  const name = EVENT_MAP[event] || event;
  if (!ALLOWED_EVENTS.has(name)) return null;
  const cleanProps = sanitizeProps(props);
  // track_id 为随机 128bit 非机密任务关联键（非原始 job_id），仅白名单格式透传
  const trackId = typeof props?.track_id === 'string' && /^[0-9a-f]{32}$/.test(props.track_id)
    ? props.track_id
    : '';
  // 错误事件必须带可聚合的 step/error_code，避免前端出现空事件
  if (name === 'error' && !cleanProps.step) cleanProps.step = 'unknown';

  const utm = collectUtm();
  const payload = {
    name,
    event_id: eventId(),
    anon_id: getAnonId(),
    session_id: getSessionId(),
    page_path: String((typeof location !== 'undefined' && location.pathname) || '').slice(0, 200),
    referrer: referrerOrigin(),
    occurred_at: new Date().toISOString(),
    // 统一协议：UTM 为顶层字段（服务端 extract_utm 读取顶层；不再发送嵌套 utm 对象）
    ...utm,
    props: cleanProps,
  };
  if (trackId) payload.track_id = trackId;

  // 本地仅保留最近 50 条调试记录（不含敏感字段）
  try {
    const raw = localStorage.getItem(LS.events);
    const list = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) {
      list.push(payload);
      localStorage.setItem(LS.events, JSON.stringify(list.slice(-50)));
    }
  } catch { /* 忽略本地存储失败 */ }
  return payload;
}

function eventsEndpoint() {
  return cfg().ANALYTICS_ENDPOINT || `${getApiBase()}/api/v1/events`;
}

export function track(event, props = {}) {
  const payload = buildPayload(event, props);
  if (!payload) return null;
  const endpoint = eventsEndpoint();
  if (endpoint) {
    // 匿名上报：不带 Authorization，带 track_id 的任务归属由服务端通过关联字段校验
    try {
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(() => {});
    } catch { /* ignore */ }
  }
  return payload;
}

// 需要保证服务端 created_at 顺序（如 upload_start 必须先于建任务产生的 upload_success）时使用：
// 等待上报完成（带短超时），失败静默不影响主流程。
export async function trackAsync(event, props = {}, { timeoutMs = 1500 } = {}) {
  const payload = buildPayload(event, props);
  if (!payload) return null;
  const endpoint = eventsEndpoint();
  if (!endpoint) return payload;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : undefined,
    });
  } catch { /* 埋点失败不影响主流程 */ }
  finally {
    if (timer) clearTimeout(timer);
  }
  return payload;
}

// 前端错误事件：仅上报步骤与错误码，不包含错误原文/堆栈（可能含任务 ID）。
export function trackError(step, errorCode, extra = {}) {
  return track('error', { step, error_code: errorCode, ...extra });
}

// 每次浏览器会话只记录一次 visit，避免刷新刷量。
export function trackWebOpenOnce() {
  try {
    if (sessionStorage.getItem('cg_web_open_logged') === '1') return;
    sessionStorage.setItem('cg_web_open_logged', '1');
  } catch { /* ignore */ }
  track('visit');
}
