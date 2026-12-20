// 网页端运行配置（可直接修改此文件；也可通过 URL ?mock=1 或 localStorage 覆盖）。
window.CG_CONFIG = {
  // 后端 FastAPI 基地址（API.md 默认）
  API_BASE: 'http://localhost:8000',
  // 收银台收款码图片：仓库内默认为空，由 server.mjs 在部署期从环境变量 PAYMENT_QR_URL 注入；
  // 未配置时前端自动回退占位图 /assets/payment-qr.svg（不可扫码支付）。真实收款码不得提交到仓库。
  PAYMENT_QR_URL: '',
  // 可选：埋点上报地址（POST JSON）。API.md 未定义埋点接口，默认留空仅控制台/本地记录。
  ANALYTICS_ENDPOINT: '',
  // 是否默认开启离线演示 Mock
  MOCK_DEFAULT: false,
};
