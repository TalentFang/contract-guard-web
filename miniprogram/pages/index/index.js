/* global wx, Page */
// 首页：用途说明、免费额度、免责声明、上传/兑换码/隐私政策入口
const config = require('../../config.js');
const tracker = require('../../utils/tracker.js');
const env = require('../../utils/env.js');
const auth = require('../../utils/auth.js');

Page({
  data: {
    useMock: false,
    customerWechat: config.customerWechat,
    apiBase: config.apiBase
  },

  onLoad(options) {
    tracker.capturePage(options);
    tracker.track('page_view', { page: 'index' });
    this.setData({ useMock: env.isMock() });
  },

  onShow() {
    // 从其他页返回时同步 Mock 开关状态
    this.setData({ useMock: env.isMock() });
  },

  // 进入上传页
  goUpload() {
    tracker.track('upload_click', { from: 'index' });
    wx.navigateTo({ url: '/pages/upload/upload' });
  },

  // 进入兑换码入口
  goRedeem() {
    tracker.track('redeem_entry_click', { from: 'index' });
    wx.navigateTo({ url: '/pages/redeem/redeem' });
  },

  // 隐私政策页（内置页面；外部链接需配置 web-view 业务域名，MVP 不依赖）
  goPrivacy() {
    tracker.track('privacy_click', { from: 'index' });
    wx.navigateTo({ url: '/pages/privacy/privacy' });
  },

  // 演示模式切换：无需改代码即可验证 Mock 流程
  toggleMock() {
    const next = !env.isMock();
    wx.showModal({
      title: next ? '开启演示模式' : '连接真实后端',
      content: next
        ? '将使用本地 Mock 数据（登录/上传/报告/解锁/删除均可离线演示），不会请求后端。'
        : `将请求后端接口：${config.apiBase}（真机需 HTTPS 合法域名）。`,
      confirmText: '确定切换',
      success: res => {
        if (!res.confirm) return;
        env.setMock(next);
        auth.clear();
        tracker.track('mock_toggle', { enabled: next });
        wx.reLaunch({ url: '/pages/index/index' });
      }
    });
  },

  onShareAppMessage() {
    return {
      title: '上传合同，先看有哪些坑（AI 辅助参考）',
      path: '/pages/index/index'
    };
  }
});
