// 小程序全局配置（只改这里即可切换环境；生产环境请通过 config.override.js 或构建环境注入真实 API 地址）
function detectEnvVersion() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
      const info = wx.getAccountInfoSync();
      const version = info && info.miniProgram && info.miniProgram.envVersion;
      if (version) return version;
    }
  } catch (err) {
    // 忽略：非微信环境（如本地单测）回退 develop
  }
  if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'production') {
    return 'release';
  }
  return 'develop';
}

const ENV_VERSION = detectEnvVersion();
const IS_PRODUCTION = ENV_VERSION === 'release' || ENV_VERSION === 'trial';

module.exports = {
  // 当前运行环境版本：develop / trial / release
  envVersion: ENV_VERSION,

  // 后端 API 地址：开发/体验版默认本地地址，生产（release/trial）默认非 localhost 的 HTTPS 占位地址；
  // 真机/正式版必须通过 config.override.js 或构建注入配置为微信后台配置过的 HTTPS 合法域名。
  apiBase: IS_PRODUCTION ? 'https://api.example.com' : 'http://localhost:8000',

  // 无后端演示开关：true 时使用本地 Mock 数据（登录/上传/轮询/报告/解锁/删除全部离线可用）
  // 首页底部也提供临时切换按钮，无需改代码
  useMock: false,

  // 请求超时（毫秒）
  requestTimeoutMs: 20000,

  // 轮询任务状态的间隔与最长等待时间（毫秒）
  pollIntervalMs: 1500,
  pollTimeoutMs: 120000,

  // 多文件追加上传：任务处理中（409）时的轮询间隔、重试次数与退避（毫秒）
  appendPollIntervalMs: 500,
  appendMaxAttempts: 6,
  appendBackoffBaseMs: 1000,
  appendBackoffMaxMs: 8000,

  // 单次最多选择的文件数、单个文件最大体积（MB）
  maxFiles: 9,
  maxFileMb: 20,

  // 引导信息：客服微信号与购买说明（不接入微信支付）。
  // 默认留空，不在仓库硬编码真实客服微信；部署时在 miniprogram/config.override.js（不入库，参考 config.override.example.js）中填写。
  customerWechat: '',
  purchaseNote: '如需获取兑换码或帮助，请联系服务提供方。',

  // 可选：事件埋点上报地址（POST JSON）。留空则只打印到 console
  trackUrl: '',

  // 可选：隐私政策外链；留空则跳转小程序内 pages/privacy/privacy
  privacyUrl: '',

  // 开发兜底：wx.login 失败时（如游客 appid）用本地生成的 code 调后端 dev 登录；
  // 生产环境（release/trial）默认关闭，避免生产回退到 dev 登录
  allowDevLoginFallback: !IS_PRODUCTION
};

// 部署期覆盖配置（不入库）：miniprogram/config.override.js 可覆盖任意字段，例如 customerWechat / apiBase。
let overrides = {};
try {
  overrides = require('./config.override.js') || {};
} catch (err) {
  overrides = {};
}

module.exports = Object.assign({}, module.exports, overrides);
