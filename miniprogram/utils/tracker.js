/* global wx */
// 来源参数（scene / UTM）采集与最小化埋点：默认 console，可在 config.trackUrl 上报
const config = require('../config.js');
const storage = require('./storage.js');

const SOURCE_KEY = 'cg_source';
const TRACKED_KEYS = ['scene', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'from', 'channel', 'inviter'];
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

// 上报埋点：始终打印 console；配置 trackUrl 时静默 POST
function track(event, props) {
  const payload = Object.assign(
    { event, ts: Date.now() },
    getSource(),
    props || {}
  );
  console.log('[track]', event, payload);
  if (config.trackUrl && typeof wx !== 'undefined' && wx.request) {
    wx.request({
      url: config.trackUrl,
      method: 'POST',
      data: payload,
      header: { 'Content-Type': 'application/json' },
      timeout: 5000,
      complete() { /* 埋点失败不影响主流程 */ }
    });
  }
  return payload;
}

module.exports = {
  SOURCE_KEY,
  TRACKED_KEYS,
  safeDecode,
  parseSceneQuery,
  extractSource,
  getSource,
  capture,
  captureLaunch,
  capturePage,
  track
};
