/* global wx, App */
// 小程序入口：采集来源参数 + 静默登录
const tracker = require('./utils/tracker.js');
const auth = require('./utils/auth.js');

App({
  onLaunch(options) {
    // 1. 记录 scene / UTM 等来源参数，供全程埋点携带
    tracker.captureLaunch(options || {});
    tracker.track('app_launch', {});
    // 2. 静默登录换取 token；失败不阻塞页面，后续请求会自动重试
    auth.ensureLogin().catch(err => {
      console.warn('[app] 登录失败:', err && err.message);
    });
  },
  globalData: {}
});
