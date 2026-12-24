// 小程序全局配置（只改这里即可切换环境；生产域名/客服微信建议在部署期用 config.override.js 注入）
module.exports = {
  // 后端 API 地址：本地开发默认 http://localhost:8000
  // 真机/正式版必须是微信后台配置过的 HTTPS 合法域名；部署时在 config.override.js 中覆盖为生产域名
  apiBase: 'http://localhost:8000',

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
  purchaseNote: '本服务为虚拟数字服务，仅已解锁的完整报告数字内容不支持退款；购买前请确认需求。本服务由硅基小馆运营；如因我方原因未能交付解锁权益，请通过 904475094@qq.com 联系处理。',

  // 匿名事件上报地址（统一 M2 协议 POST JSON）：默认 `${apiBase}/api/v1/events`
  trackUrl: 'http://localhost:8000/api/v1/events',

  // 可选：隐私政策外链；留空则跳转小程序内 pages/privacy/privacy
  privacyUrl: '',

  // 开发兜底：wx.login 失败时（如游客 appid）用本地生成的 code 调后端 dev 登录。
  // 默认关闭；仅本地开发需要时在 config.override.js 中显式设为 true（后端还需 DEV_AUTH_ENABLED=true）。
  allowDevLoginFallback: false
};

// 部署期覆盖配置（不入库）：miniprogram/config.override.js 可覆盖任意字段，例如 apiBase / customerWechat。
let overrides = {};
try {
  overrides = require('./config.override.js') || {};
} catch (err) {
  overrides = {};
}

module.exports = Object.assign({}, module.exports, overrides);
