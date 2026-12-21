// 最小化埋点：默认仅控制台 + localStorage（最多 200 条），不包含合同原文与个人信息。
// 如需上报后端，可在 config.js 配置 ANALYTICS_ENDPOINT（POST JSON）。
import { LS, cfg, getUtm, getClientId, getToken } from './session.js';

export function track(event, props = {}) {
  const payload = {
    name: event,
    event,
    source: 'web',
    ts: new Date().toISOString(),
    client_id: getClientId(),
    path: location.pathname,
    utm: getUtm(),
    ...props,
  };
  // 控制台打点，便于验收
  console.info('[analytics]', payload);
  try {
    const raw = localStorage.getItem(LS.events);
    const list = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) {
      list.push(payload);
      localStorage.setItem(LS.events, JSON.stringify(list.slice(-200)));
    }
  } catch { /* 忽略本地存储失败 */ }

  const endpoint = cfg().ANALYTICS_ENDPOINT;
  if (endpoint) {
    // 可选后端打点：不阻塞主流程
    try {
      const headers = { 'Content-Type': 'application/json' };
      // 登录用户需带 Bearer，/api/v1/events 带 job_id 时会校验任务归属；匿名任务保持无头可用
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(() => {});
    } catch { /* ignore */ }
  }
  return payload;
}

// 每次浏览器会话只记录一次 web_open，避免刷新刷量。
export function trackWebOpenOnce() {
  try {
    if (sessionStorage.getItem('cg_web_open_logged') === '1') return;
    sessionStorage.setItem('cg_web_open_logged', '1');
  } catch { /* ignore */ }
  track('web_open');
}
