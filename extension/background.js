/* global chrome */
// 后台 Service Worker：初始化侧边栏入口、记录最小化安装埋点。
import { track } from './lib/analytics.js';

// 点击工具栏图标时直接打开 sidePanel。
async function setupPanelBehavior() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn('[bg] setPanelBehavior failed', err);
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await setupPanelBehavior();
  if (details.reason === 'install') {
    // 最小化埋点：安装事件（仅控制台 + 本地存储，不上传合同内容）。
    await track('install');
    // 安装后打开阅读页，便于用户直接选择合同文件。
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL('reader.html?first=1') });
    } catch (err) {
      console.warn('[bg] open reader failed', err);
    }
  }
});

chrome.runtime.onStartup.addListener(() => {
  setupPanelBehavior();
});

setupPanelBehavior();
