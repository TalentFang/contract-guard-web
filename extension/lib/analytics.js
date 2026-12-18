/* global chrome */
// 最小化埋点：事件只打印到控制台并保存在本地（最多 100 条），不采集合同原文。
const MAX_EVENTS = 100;

export async function track(name, props = {}) {
  const event = {
    event: name,
    source: 'extension',
    ts: new Date().toISOString(),
    ...props,
  };
  // 控制台打点，便于调试与验收。
  console.info('[analytics]', event);
  try {
    const stored = await chrome.storage.local.get(['cg_events']);
    const list = Array.isArray(stored.cg_events) ? stored.cg_events : [];
    list.push(event);
    await chrome.storage.local.set({ cg_events: list.slice(-MAX_EVENTS) });
  } catch (err) {
    // 存储失败不影响主流程。
    console.warn('[analytics] save failed', err);
  }
  return event;
}
