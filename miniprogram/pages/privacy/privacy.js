/* global wx, Page */
// 隐私政策页：说明收集范围、用途、删除方式、免责声明
const config = require('../../config.js');
const tracker = require('../../utils/tracker.js');

Page({
  data: {
    customerWechat: config.customerWechat,
    updatedAt: '2026-12-24'
  },

  onLoad(options) {
    tracker.capturePage(options);
    tracker.track('page_view', { page: 'privacy' });
  },

  copyContact() {
    if (!config.customerWechat) {
      wx.showToast({ title: '请联系服务提供方', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: config.customerWechat,
      success: () => wx.showToast({ title: '客服微信已复制', icon: 'none' })
    });
  }
});
