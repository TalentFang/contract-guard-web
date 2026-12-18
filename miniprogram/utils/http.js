/* global wx */
// 底层 HTTP 封装：只负责 wx.request / wx.uploadFile 与统一错误解析
const config = require('../config.js');

function getBaseUrl() {
  return String(config.apiBase || '').replace(/\/+$/, '');
}

// 把 wx.request 返回的 data（可能是字符串）解析为对象
function parseBody(res) {
  if (!res) return null;
  let data = res.data;
  if (typeof data === 'string') {
    try {
      data = data ? JSON.parse(data) : {};
    } catch (e) {
      // 非 JSON 响应原样返回，避免解析报错
      return { raw: data };
    }
  }
  return data;
}

// 统一校验 2xx，失败抛出带 statusCode/body 的 Error
function assertOk(res, fallbackMessage) {
  const status = res && typeof res.statusCode === 'number' ? res.statusCode : 0;
  const body = parseBody(res);
  if (status >= 200 && status < 300) return body || {};
  let message = fallbackMessage || `请求失败（HTTP ${status}）`;
  if (body) {
    const detail = body.detail || body.message || body.error || body.msg;
    if (detail) message = typeof detail === 'string' ? detail : JSON.stringify(detail);
  }
  const err = new Error(message);
  err.statusCode = status;
  err.body = body;
  throw err;
}

function wrapNetworkError(err, fallback) {
  const msg = (err && (err.errMsg || err.message)) || '';
  const error = new Error(fallback + (msg ? `：${msg}` : ''));
  error.isNetworkError = true;
  return error;
}

// 发 JSON 请求；opts: {path, method, data, token, header, timeout}
function request(opts) {
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || !wx.request) {
      reject(new Error('当前环境不支持 wx.request'));
      return;
    }
    const header = Object.assign({ 'Content-Type': 'application/json' }, opts.header || {});
    if (opts.token) header.Authorization = `Bearer ${opts.token}`;
    wx.request({
      url: getBaseUrl() + opts.path,
      method: opts.method || 'GET',
      data: opts.data,
      header,
      timeout: opts.timeout || config.requestTimeoutMs || 20000,
      success(res) { resolve(res); },
      fail(err) { reject(wrapNetworkError(err, '网络异常，请检查网络或 API 地址')); }
    });
  });
}

// 上传单个文件；opts: {path, filePath, name, formData, token, onProgress}
function upload(opts) {
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || !wx.uploadFile) {
      reject(new Error('当前环境不支持 wx.uploadFile'));
      return;
    }
    const header = {};
    if (opts.token) header.Authorization = `Bearer ${opts.token}`;
    const task = wx.uploadFile({
      url: getBaseUrl() + opts.path,
      filePath: opts.filePath,
      name: opts.name || 'file',
      formData: opts.formData || {},
      header,
      timeout: opts.timeout || Math.max(config.requestTimeoutMs || 20000, 60000),
      success(res) { resolve(res); },
      fail(err) { reject(wrapNetworkError(err, '上传失败，请重试')); }
    });
    // 上传进度回调（百分比）
    if (task && typeof task.onProgressUpdate === 'function' && typeof opts.onProgress === 'function') {
      task.onProgressUpdate(p => {
        try { opts.onProgress(p); } catch (e) { /* 忽略进度回调异常 */ }
      });
    }
  });
}

module.exports = { getBaseUrl, parseBody, assertOk, request, upload };
