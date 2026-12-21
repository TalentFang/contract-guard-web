/* global chrome */
// 扩展匿名埋点：统一 M2 协议 POST /api/v1/events。
// 仅发送白名单事件与受限 props；不发送原始 job_id/user_id/token/合同文本/文件名/联系人信息，不带 Authorization。
import { getSettings } from './config.js';

const MAX_EVENTS = 50;
const ANON_KEY = 'cg_anon_id_v1';
const SESSION_KEY = 'cg_session_id';
const VISIT_KEY = 'cg_visit_logged';
const UTM_KEY = 'cg_utm';
const ANON_ROTATE_MS = 180 * 86400000;
const ANON_RE = /^anon_[0-9a-f]{32}$/;
const SESSION_RE = /^sess_[0-9a-f]{24}$/;

// 旧事件名 → 统一协议白名单事件。
export const EVENT_MAP = {
  install: 'visit',
  pair: 'visit',
  web_open: 'visit',
  app_launch: 'visit',
  page_view: 'visit',
  upload: 'upload_start',
  upload_submit: 'upload_start',
  files_picked: 'upload_start',
  report: 'report_view',
  report_open: 'report_view',
  report_view_unlocked: 'report_view',
  report_view_locked: 'paywall_view',
  paywall: 'paywall_view',
  paywall_view: 'paywall_view',
  pay: 'checkout_start',
  checkout: 'checkout_start',
  checkout_start: 'checkout_start',
  error: 'error',
};
export const ALLOWED_EVENTS = new Set([
  'visit',
  'upload_start',
  'report_view',
  'paywall_view',
  'checkout_start',
  'error',
]);
const ALLOWED_PROPS = new Set([
  'scenario', 'file_type', 'size_kb', 'mock', 'channel', 'result',
  'error_code', 'step', 'variant', 'page', 'scene', 'from',
]);
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'];
const MAX_PROP_STR = 120;

function randomHex(byteLen) {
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

function storageArea(name) {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage[name]) {
      return chrome.storage[name];
    }
  } catch { /* ignore */ }
  return null;
}

async function areaGet(name, keys) {
  const area = storageArea(name);
  if (!area) return {};
  try { return (await area.get(keys)) || {}; } catch { return {}; }
}

async function areaSet(name, data) {
  const area = storageArea(name);
  if (!area) return;
  try { await area.set(data); } catch { /* ignore */ }
}

// 匿名标识：本地随机 128bit，180 天轮换（扩展本地存储）。
export async function getAnonId(now = Date.now()) {
  const stored = await areaGet('local', [ANON_KEY]);
  const raw = stored[ANON_KEY];
  let parsed = null;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch { parsed = null; }
  if (
    parsed && ANON_RE.test(parsed.id)
    && Number.isFinite(parsed.rotatedAt)
    && now >= parsed.rotatedAt
    && now - parsed.rotatedAt < ANON_ROTATE_MS
  ) {
    return parsed.id;
  }
  const id = `anon_${randomHex(16)}`;
  await areaSet('local', { [ANON_KEY]: JSON.stringify({ id, rotatedAt: now }) });
  return id;
}

// 会话级随机 id：优先 chrome.storage.session，关闭浏览器/重启后失效。
export async function getSessionId() {
  const stored = await areaGet('session', [SESSION_KEY]);
  const existing = stored[SESSION_KEY];
  if (typeof existing === 'string' && SESSION_RE.test(existing)) return existing;
  const id = `sess_${randomHex(12)}`;
  await areaSet('session', { [SESSION_KEY]: id });
  return id;
}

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

async function collectUtm() {
  const out = {};
  try {
    const stored = await areaGet('local', [UTM_KEY]);
    let parsed = stored[UTM_KEY];
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch { parsed = null; }
    }
    if (parsed && typeof parsed === 'object') {
      for (const key of UTM_KEYS) {
        if (typeof parsed[key] === 'string' && parsed[key]) out[key] = parsed[key].slice(0, MAX_PROP_STR);
      }
    }
  } catch { /* ignore */ }
  try {
    if (typeof location !== 'undefined' && location.search) {
      const params = new URLSearchParams(location.search);
      for (const key of UTM_KEYS) {
        const v = params.get(key);
        if (v && !out[key]) out[key] = v.slice(0, MAX_PROP_STR);
      }
    }
  } catch { /* ignore */ }
  return out;
}

async function buildPayload(name, props = {}) {
  const canonical = EVENT_MAP[name] || name;
  if (!ALLOWED_EVENTS.has(canonical)) return null;
  const cleanProps = sanitizeProps(props);
  if (canonical === 'error' && !cleanProps.step) cleanProps.step = 'unknown';
  const trackId = typeof props?.track_id === 'string' && /^[0-9a-f]{32}$/.test(props.track_id)
    ? props.track_id
    : '';
  const utm = await collectUtm();
  const payload = {
    name: canonical,
    event_id: randomHex(12),
    anon_id: await getAnonId(),
    session_id: await getSessionId(),
    source: 'extension',
    occurred_at: new Date().toISOString(),
    ...utm,
    props: cleanProps,
  };
  if (trackId) payload.track_id = trackId;

  // 本地仅保留最近 50 条调试记录（不含敏感字段）。
  try {
    const stored = await areaGet('local', ['cg_events']);
    const list = Array.isArray(stored.cg_events) ? stored.cg_events : [];
    list.push(payload);
    await areaSet('local', { cg_events: list.slice(-MAX_EVENTS) });
  } catch (err) {
    console.warn('[analytics] save failed', err);
  }

  return payload;
}

async function sendPayload(payload, { wait = false, timeoutMs = 1500 } = {}) {
  try {
    const settings = await getSettings();
    const endpoint = settings.apiBase ? `${settings.apiBase}/api/v1/events` : '';
    if (!endpoint || typeof fetch !== 'function') return;
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    };
    if (!wait) {
      fetch(endpoint, init).catch(() => {});
      return;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    try {
      await Promise.race([
        fetch(endpoint, { ...init, signal: controller ? controller.signal : undefined }).catch(() => {}),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            if (controller) controller.abort();
            resolve();
          }, timeoutMs);
        }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  } catch { /* 埋点失败不影响主流程 */ }
}

export async function track(name, props = {}) {
  let payload = null;
  try { payload = await buildPayload(name, props); } catch { return null; }
  if (!payload) return null;
  console.info('[analytics]', payload);
  await sendPayload(payload, { wait: false });
  return payload;
}

// 需要保证服务端 created_at 顺序（upload_start 先于上传产生的 upload_success）时使用：
// 等待上报完成或短超时（默认 1.5s）后 resolve（失败静默不阻塞主流程）。
export async function trackAsync(name, props = {}, { timeoutMs = 1500 } = {}) {
  let payload = null;
  try { payload = await buildPayload(name, props); } catch { return null; }
  if (!payload) return null;
  console.info('[analytics]', payload);
  await sendPayload(payload, { wait: true, timeoutMs });
  return payload;
}

export function trackError(step, errorCode, extra = {}) {
  return track('error', { step, error_code: errorCode, ...extra });
}

// 每个浏览器会话只记一次 visit。
export async function trackVisitOnce() {
  const stored = await areaGet('session', [VISIT_KEY]);
  if (stored[VISIT_KEY] === '1') return null;
  await areaSet('session', { [VISIT_KEY]: '1' });
  return track('visit');
}
