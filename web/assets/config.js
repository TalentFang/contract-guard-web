// 网页端运行配置（可直接修改此文件；也可通过 URL ?mock=1 或 localStorage 覆盖）。
window.CG_CONFIG = {
  // 后端 FastAPI 基地址（API.md 默认）
  API_BASE: 'http://localhost:8000',
  // 收银台展示的收款码图片（请替换为真实收款码；当前为占位图）
  PAYMENT_QR_URL: '/assets/payment-qr.svg',
  // 可选：埋点上报地址（POST JSON）。API.md 未定义埋点接口，默认留空仅控制台/本地记录。
  ANALYTICS_ENDPOINT: '',
  // 是否默认开启离线演示 Mock
  MOCK_DEFAULT: false,
};
