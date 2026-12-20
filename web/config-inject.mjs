// 运行时配置注入：真实收款码只由部署环境变量 PAYMENT_QR_URL 提供，仓库内不含真实收款码。
// 未配置或值不合法时保持空串，由前端回退到占位图 /assets/payment-qr.svg。
const SAFE_PAYMENT_QR_URL = /^(?:https?:\/\/[^\s'"]+|\/(?!\/)[^\s'"]*)$/i;

export function normalizePaymentQrUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || raw.length > 2048) return '';
  return SAFE_PAYMENT_QR_URL.test(raw) ? raw : '';
}

export function renderConfigScript(source, env = process.env) {
  const url = normalizePaymentQrUrl(env && env.PAYMENT_QR_URL);
  const inject = `\n// 部署期运行时注入（环境变量 PAYMENT_QR_URL）；未配置时回退占位图。\nif (typeof window !== 'undefined' && window.CG_CONFIG) {\n  window.CG_CONFIG.PAYMENT_QR_URL = ${JSON.stringify(url)};\n}\n`;
  return `${source}${inject}`;
}
