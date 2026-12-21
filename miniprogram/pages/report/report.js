/* global wx, Page */
// 报告页：展示 summary + 风险清单（未解锁仅 1 条完整内容，其余锁定）、兑换码解锁、删除
const config = require('../../config.js');
const api = require('../../utils/api.js');
const tracker = require('../../utils/tracker.js');
const poll = require('../../utils/poll.js');
const reportUtil = require('../../utils/report.js');
const storage = require('../../utils/storage.js');

const STATUS_TEXT = {
  queued: '排队中，请稍候…',
  parsing: '正在解析合同内容…',
  reviewing: 'AI 正在逐条审查风险…',
  done: '审查完成'
};

const PENDING_CODE_KEY = 'cg_pending_redeem_code';

Page({
  data: {
    jobId: '',
    loading: true,
    status: '',
    statusText: '',
    error: '',
    finished: false,
    unlocked: false,
    summary: { total_risks: 0, high: 0, medium: 0, low: 0 },
    risks: [],
    placeholders: [],
    lockCount: 0,
    hiddenMoreCount: 0,
    showRedeem: false,
    code: '',
    redeeming: false,
    customerWechat: config.customerWechat,
    purchaseNote: config.purchaseNote,
    useMock: false
  },

  onLoad(options) {
    tracker.capturePage(options);
    const jobId = (options && (options.id || options.job_id)) || '';
    // 从兑换码页带过来的待用兑换码：预填并展开解锁区
    const pendingCode = storage.get(PENDING_CODE_KEY, '');
    const initData = {
      jobId,
      useMock: api.isMock(),
      code: pendingCode ? String(pendingCode) : '',
      showRedeem: Boolean(pendingCode)
    };
    this.setData(initData);
    tracker.track('visit', { page: 'report' });
    if (!jobId) {
      this.setData({ loading: false, error: '缺少报告编号，请返回首页重新上传' });
      return;
    }
    this.loadJob();
  },

  onUnload() {
    this.stopPolling();
  },

  stopPolling() {
    if (this.poller) {
      this.poller.stop();
      this.poller = null;
    }
  },

  // 拉取任务/报告
  async loadJob() {
    const jobId = this.data.jobId;
    if (!jobId) return;
    this.stopPolling();
    this.setData({ loading: true, error: '' });
    try {
      const job = await api.getJob(jobId);
      this.handleJob(job);
    } catch (err) {
      this.setData({ loading: false, error: (err && err.message) || '获取报告失败，请稍后重试' });
      tracker.trackError('report', 'load_fail');
    }
  },

  // 根据任务状态决定渲染报告 / 继续轮询 / 展示失败
  handleJob(job) {
    const status = (job && job.status) || 'queued';
    if (status === 'done') {
      this._trackId = (job && job.track_id) || (job && job.report && job.report.track_id) || '';
      this.setData({ loading: false, status, statusText: STATUS_TEXT.done });
      this.applyReport(job.report);
      return;
    }
    if (status === 'failed') {
      this.setData({
        loading: false,
        status,
        error: (job && job.error) || '审查失败，请重新上传'
      });
      return;
    }
    this.setData({ loading: false, status, statusText: STATUS_TEXT[status] || '处理中…' });
    this.startPolling();
  },

  // 轮询直到完成/失败/超时
  startPolling() {
    const jobId = this.data.jobId;
    this.stopPolling();
    const poller = poll.pollJob(api.getJob, jobId, {
      interval: config.pollIntervalMs,
      timeout: config.pollTimeoutMs,
      onUpdate: j => {
        const status = (j && j.status) || 'queued';
        this.setData({ status, statusText: STATUS_TEXT[status] || '处理中…' });
      }
    });
    this.poller = poller;
    poller.promise.then(job => {
      this.poller = null;
      if (job.status === 'done') {
        this._trackId = (job && job.track_id) || (job && job.report && job.report.track_id) || '';
        this.setData({ loading: false, status: 'done', statusText: STATUS_TEXT.done });
        this.applyReport(job.report);
      } else {
        this.setData({
          loading: false,
          status: 'failed',
          error: (job && job.error) || '审查失败，请重新上传'
        });
      }
    }).catch(err => {
      this.poller = null;
      this.setData({
        loading: false,
        error: (err && err.code === 'POLL_TIMEOUT')
          ? '任务仍在处理中，请点击刷新重试'
          : ((err && err.message) || '查询报告失败，请检查网络')
      });
    });
  },

  // 将后端 report 转换为视图数据
  applyReport(report) {
    const view = reportUtil.buildReportView(report);
    const risks = view.visible.map(reportUtil.decorateRisk);
    const placeholders = reportUtil.buildLockPlaceholders(view.lockedCount, 3);
    const prevUnlocked = this.data.unlocked;
    this.setData({
      loading: false,
      error: '',
      finished: true,
      unlocked: view.unlocked,
      summary: view.summary,
      risks,
      placeholders,
      lockCount: view.lockedCount,
      hiddenMoreCount: Math.max(view.lockedCount - placeholders.length, 0),
      // 解锁后自动收起兑换区
      showRedeem: view.unlocked ? false : this.data.showRedeem
    });
    const trackId = this._trackId || '';
    tracker.track(view.unlocked ? 'report_view' : 'paywall_view', {
      track_id: trackId,
      result: view.unlocked ? 'ok' : 'skipped',
    });
    if (!view.unlocked) {
      tracker.track('paywall_view', { track_id: trackId });
    }
    if (!prevUnlocked && view.unlocked) {
      // unlock 由服务端权威写入，客户端不再上报。
    }
  },

  // 刷新报告
  refreshReport() {
    this.loadJob();
  },

  // 展开兑换码输入区
  showRedeemPanel() {
    this.setData({ showRedeem: true });
    tracker.track('checkout_start', { channel: 'miniprogram-redeem' });
  },

  // 收起兑换码输入区
  hideRedeemPanel() {
    this.setData({ showRedeem: false });
  },

  onCodeInput(e) {
    this.setData({ code: e.detail.value });
  },

  // 提交兑换码解锁
  async submitRedeem() {
    if (this.data.redeeming) return;
    const code = String(this.data.code || '').trim();
    if (!code) {
      wx.showToast({ title: '请输入兑换码', icon: 'none' });
      return;
    }
    const jobId = this.data.jobId;
    tracker.track('checkout_start', { channel: 'miniprogram-redeem' });
    this.setData({ redeeming: true });
    try {
      await api.redeemJob(jobId, code);
      storage.remove(PENDING_CODE_KEY);
      this.setData({ redeeming: false, code: '', showRedeem: false });
      wx.showToast({ title: '解锁成功', icon: 'success' });
      // 重新拉取报告获取全部风险
      await this.loadJob();
    } catch (err) {
      this.setData({ redeeming: false });
      wx.showToast({ title: (err && err.message) || '兑换失败，请核对兑换码', icon: 'none' });
    }
  },

  // 展示并复制客服/收款码说明（不接入微信支付）
  showContact() {
    if (!config.customerWechat) {
      wx.showModal({
        title: '获取兑换码',
        content: config.purchaseNote,
        showCancel: false,
        confirmText: '知道了'
      });
      return;
    }
    wx.showModal({
      title: '获取兑换码',
      content: `${config.purchaseNote}\n\n客服微信：${config.customerWechat}`,
      confirmText: '复制客服微信',
      cancelText: '关闭',
      success: res => {
        if (res.confirm) this.copyContact();
      }
    });
  },

  copyContact() {
    if (!config.customerWechat) {
      wx.showToast({ title: '请联系服务提供方', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: config.customerWechat,
      success: () => {
        tracker.track('copy_contact', { job_id: this.data.jobId });
        wx.showToast({ title: '客服微信已复制', icon: 'none' });
      }
    });
  },

  // 一键删除任务与报告
  deleteReport() {
    const jobId = this.data.jobId;
    if (!jobId) return;
    wx.showModal({
      title: '删除这份报告？',
      content: '删除后将清除本次上传的文件与审查结果，无法恢复。',
      confirmText: '删除',
      confirmColor: '#c0392b',
      cancelText: '取消',
      success: async res => {
        if (!res.confirm) return;
        wx.showLoading({ title: '删除中…', mask: true });
        try {
          await api.deleteJob(jobId);
          storage.remove('cg_pending_redeem_code');
          wx.hideLoading();
          tracker.track('report_deleted', { job_id: jobId });
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => {
            wx.reLaunch({ url: '/pages/index/index' });
          }, 400);
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: (err && err.message) || '删除失败，请重试', icon: 'none' });
        }
      }
    });
  },

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' });
  }
});
