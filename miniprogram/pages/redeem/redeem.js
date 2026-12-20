/* global wx, Page */
// 兑换码入口页：有报告编号可直接兑换；没有则暂存兑换码并引导去上传
const config = require('../../config.js');
const api = require('../../utils/api.js');
const tracker = require('../../utils/tracker.js');
const storage = require('../../utils/storage.js');

const PENDING_CODE_KEY = 'cg_pending_redeem_code';

Page({
  data: {
    jobId: '',
    code: '',
    submitting: false,
    customerWechat: config.customerWechat,
    purchaseNote: config.purchaseNote
  },

  onLoad(options) {
    tracker.capturePage(options);
    tracker.track('page_view', { page: 'redeem' });
    this.setData({
      jobId: (options && (options.job_id || options.id)) || ''
    });
  },

  onJobIdInput(e) {
    this.setData({ jobId: e.detail.value });
  },

  onCodeInput(e) {
    this.setData({ code: e.detail.value });
  },

  // 复制客服微信
  copyContact() {
    if (!config.customerWechat) {
      wx.showToast({ title: '请联系服务提供方', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: config.customerWechat,
      success: () => {
        tracker.track('copy_contact', { page: 'redeem' });
        wx.showToast({ title: '客服微信已复制', icon: 'none' });
      }
    });
  },

  // 提交兑换：有 jobId 立即调用 redeem 接口，否则暂存兑换码引导上传
  async submit() {
    // 配置为空时隐藏客服入口，保留纯兑换码路径
    if (this.data.submitting) return;
    const code = String(this.data.code || '').trim();
    const jobId = String(this.data.jobId || '').trim();
    if (!code) {
      wx.showToast({ title: '请输入兑换码', icon: 'none' });
      return;
    }
    tracker.track('redeem_submit', { page: 'redeem', job_id: jobId });
    if (!jobId) {
      // 还没有报告：保存兑换码，上传完成进入报告页时自动预填
      storage.set(PENDING_CODE_KEY, code);
      wx.showModal({
        title: '兑换码已保存',
        content: '请先上传合同完成审查，进入报告页后会自动填入兑换码，点击「确认解锁」即可查看全部风险。',
        confirmText: '去上传',
        cancelText: '返回',
        success: res => {
          if (res.confirm) wx.navigateTo({ url: '/pages/upload/upload' });
        }
      });
      return;
    }
    this.setData({ submitting: true });
    try {
      await api.redeemJob(jobId, code);
      storage.remove(PENDING_CODE_KEY);
      tracker.track('redeem_success', { page: 'redeem', job_id: jobId });
      wx.showToast({ title: '解锁成功', icon: 'success' });
      setTimeout(() => {
        wx.redirectTo({ url: `/pages/report/report?id=${encodeURIComponent(jobId)}` });
      }, 400);
    } catch (err) {
      this.setData({ submitting: false });
      wx.showToast({ title: (err && err.message) || '兑换失败，请核对兑换码', icon: 'none' });
    }
  }
});
