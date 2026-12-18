/* global wx */
// 登录态：wx.login → POST /api/v1/auth/wx-login 换 token 并持久化
const config = require('../config.js');
const storage = require('./storage.js');
const env = require('./env.js');
const http = require('./http.js');
const mock = require('./mock.js');

const TOKEN_KEY = 'cg_token';
const USER_KEY = 'cg_user_id';

let loginPromise = null;

function getToken() {
  return storage.get(TOKEN_KEY, '');
}

function getUserId() {
  return storage.get(USER_KEY, '');
}

function saveSession(session) {
  if (!session || !session.token) throw new Error('登录响应缺少 token');
  storage.set(TOKEN_KEY, session.token);
  if (session.user_id) storage.set(USER_KEY, session.user_id);
  return session;
}

function clear() {
  storage.remove(TOKEN_KEY);
  storage.remove(USER_KEY);
}

// 调用 wx.login 获取一次性 code
function wxLoginCode() {
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || !wx.login) {
      reject(new Error('当前环境不支持 wx.login'));
      return;
    }
    wx.login({
      success(res) {
        if (res && res.code) resolve(res.code);
        else reject(new Error('微信登录失败：未获取到 code'));
      },
      fail(err) {
        reject(new Error(`微信登录失败：${(err && err.errMsg) || '请检查小程序 appid'}`));
      }
    });
  });
}

// 执行登录：Mock 直接返回；真实环境 wx.login + 后端换 token
async function doLogin() {
  if (env.isMock()) {
    return saveSession(mock.mockLogin());
  }
  let code = '';
  try {
    code = await wxLoginCode();
  } catch (err) {
    // 开发/游客 appid 下 wx.login 可能失败；后端 dev 模式接受任意非空 code
    if (config.allowDevLoginFallback) {
      console.warn('[auth] wx.login 失败，使用 dev code 兜底：', err.message);
      code = `dev_${Date.now()}`;
    } else {
      throw err;
    }
  }
  const res = await http.request({
    path: '/api/v1/auth/wx-login',
    method: 'POST',
    data: { code }
  });
  const data = http.assertOk(res, '登录失败，请稍后重试');
  return saveSession(data);
}

// 确保有 token：有则直接返回，无则登录（并发调用复用同一个 Promise）
function ensureLogin(force) {
  if (!force) {
    const token = getToken();
    if (token) return Promise.resolve({ token, user_id: getUserId() });
  }
  if (loginPromise) return loginPromise;
  loginPromise = doLogin().then(
    session => {
      loginPromise = null;
      return session;
    },
    err => {
      loginPromise = null;
      throw err;
    }
  );
  return loginPromise;
}

module.exports = {
  TOKEN_KEY,
  USER_KEY,
  getToken,
  getUserId,
  ensureLogin,
  clear,
  // 仅测试使用
  _resetForTest() { loginPromise = null; }
};
