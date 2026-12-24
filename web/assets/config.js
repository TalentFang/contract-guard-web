// 网页端运行配置（本地默认；生产部署通过运行时注入 / 构建覆盖，保留本地开发默认）。
// 部署方可在本脚本之前预置 window.CG_CONFIG（例如服务端渲染或 <script> 注入），此处按字段合并保留。
(function () {
  var defaults = {
    // 后端 FastAPI 基地址：留空表示同源（生产由 Caddy/Nginx 把 /api 反代到后端）；
    // 本地静态开发（http://localhost:5173）由 session.js 自动回退到 http://localhost:8000
    API_BASE: '',
    // 收银台收款码图片 URL：仓库不保存真实收款码；部署期由服务端按环境变量注入，
    // 留空时 checkout.js 回退到占位图 /assets/payment-qr.svg
    PAYMENT_QR_URL: '',
    // 可选：埋点上报地址（POST JSON）。默认留空仅控制台/本地记录。
    ANALYTICS_ENDPOINT: '',
    // 收银台/解锁入口展示的首发价（人民币元，留作可配置展示口径；不参与扣款计算）
    // 合法格式为最多 4 位整数 + 最多 2 位小数，正数；09.9/9.90 等在配置层规范化为 9.9，非法值回退 9.9
    LAUNCH_PRICE_CNY: '9.9',
    // 是否默认开启离线演示 Mock
    MOCK_DEFAULT: false,
  };
  function normalizeLaunchPriceCny(value) {
    var raw = String(value == null ? '' : value).trim();
    if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(raw)) return '9.9';
    var num = Number(raw);
    if (!isFinite(num) || num <= 0) return '9.9';
    return String(num);
  }
  var injected = (typeof window !== 'undefined' && window.CG_CONFIG) || {};
  var merged = Object.assign(defaults, injected);
  merged.LAUNCH_PRICE_CNY = normalizeLaunchPriceCny(merged.LAUNCH_PRICE_CNY);
  window.CG_CONFIG = merged;
})();
