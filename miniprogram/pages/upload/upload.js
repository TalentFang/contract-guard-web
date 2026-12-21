/* global wx, Page */
// 上传页：选择 PDF/图片 → 隐私确认 → 上传 → 轮询解析/审查状态 → 跳转报告
const config = require('../../config.js');
const api = require('../../utils/api.js');
const tracker = require('../../utils/tracker.js');
const poll = require('../../utils/poll.js');

const STATUS_TEXT = {
  queued: '排队中，请稍候…',
  parsing: '正在解析合同内容…',
  reviewing: 'AI 正在逐条审查风险…',
  done: '审查完成，正在打开报告…',
  failed: '审查失败'
};

const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'bmp'];
const ALLOWED_EXTS = ['pdf'].concat(IMAGE_EXTS);

function getExt(name) {
  const text = String(name || '');
  const idx = text.lastIndexOf('.');
  return idx === -1 ? '' : text.slice(idx + 1).toLowerCase();
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

Page({
  data: {
    files: [],
    privacyAck: false,
    uploading: false,
    uploadProgress: 0,
    uploadIndex: 0,
    submitting: false,
    status: '',
    statusText: '',
    error: '',
    canRetryReport: false,
    showRetry: false,
    maxFiles: config.maxFiles,
    maxFileMb: config.maxFileMb
  },

  onLoad(options) {
    tracker.capturePage(options);
    tracker.track('page_view', { page: 'upload' });
  },

  onUnload() {
    if (this.poller) {
      this.poller.stop();
      this.poller = null;
    }
  },

  // 选择聊天记录中的文件（PDF/图片），不申请相册全量权限
  chooseFile() {
    const remain = config.maxFiles - this.data.files.length;
    if (remain <= 0) {
      wx.showToast({ title: `最多选择 ${config.maxFiles} 个文件`, icon: 'none' });
      return;
    }
    wx.chooseMessageFile({
      count: remain,
      type: 'file',
      extension: ALLOWED_EXTS,
      success: res => {
        const picked = (res.tempFiles || []).map(f => ({
          path: f.path,
          name: f.name || '未命名文件',
          size: f.size || 0,
          sizeText: formatSize(f.size),
          type: getExt(f.name) === 'pdf' ? 'pdf' : 'image'
        }));
        this.appendFiles(picked);
      },
      fail: err => {
        if (err && /cancel/i.test(err.errMsg || '')) return;
        wx.showToast({ title: '选择文件失败', icon: 'none' });
      }
    });
  },

  // 从相册/相机选择图片（用户主动触发，仅本次选中图片）
  chooseImage() {
    const remain = config.maxFiles - this.data.files.length;
    if (remain <= 0) {
      wx.showToast({ title: `最多选择 ${config.maxFiles} 张图片`, icon: 'none' });
      return;
    }
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: res => {
        const tempFiles = res.tempFiles || [];
        const picked = tempFiles.map((f, i) => {
          const name = (f.tempFilePath || '').split('/').pop() || `图片_${i + 1}.jpg`;
          return {
            path: f.tempFilePath,
            name,
            size: f.size || 0,
            sizeText: formatSize(f.size),
            type: 'image'
          };
        });
        this.appendFiles(picked);
      },
      fail: err => {
        if (err && /cancel/i.test(err.errMsg || '')) return;
        wx.showToast({ title: '选择图片失败', icon: 'none' });
      }
    });
  },

  // 追加并校验文件（扩展名、大小、去重）
  appendFiles(picked) {
    const existing = this.data.files.slice();
    const paths = {};
    for (const f of existing) paths[f.path] = true;
    let tooLarge = 0;
    let unsupported = 0;
    let added = 0;
    for (const f of picked) {
      if (existing.length >= config.maxFiles) break;
      const ext = getExt(f.name) || (f.type === 'pdf' ? 'pdf' : 'jpg');
      if (ALLOWED_EXTS.indexOf(ext) === -1) {
        unsupported += 1;
        continue;
      }
      if (f.size && f.size > config.maxFileMb * 1024 * 1024) {
        tooLarge += 1;
        continue;
      }
      if (paths[f.path]) continue;
      paths[f.path] = true;
      existing.push(f);
      added += 1;
    }
    this.setData({ files: existing, error: '' });
    if (tooLarge > 0) wx.showToast({ title: `${tooLarge} 个文件超过 ${config.maxFileMb}MB 已忽略`, icon: 'none' });
    else if (unsupported > 0) wx.showToast({ title: '仅支持 PDF 和图片', icon: 'none' });
    else if (added > 0) tracker.track('files_picked', { count: added, total: existing.length });
  },

  // 移除单个文件
  removeFile(e) {
    const index = Number(e.currentTarget.dataset.index);
    const files = this.data.files.slice();
    files.splice(index, 1);
    this.setData({ files });
  },

  // 预览图片
  previewFile(e) {
    const index = Number(e.currentTarget.dataset.index);
    const file = this.data.files[index];
    if (!file) return;
    if (file.type === 'image') {
      wx.previewImage({ current: file.path, urls: this.data.files.filter(f => f.type === 'image').map(f => f.path) });
    } else {
      wx.showToast({ title: file.name, icon: 'none' });
    }
  },

  // 勾选「我已遮挡敏感信息」
  togglePrivacyAck() {
    this.setData({ privacyAck: !this.data.privacyAck });
  },

  // 上传前隐私确认弹窗
  confirmPrivacy() {
    return new Promise(resolve => {
      if (this.data.privacyAck) {
        resolve(true);
        return;
      }
      wx.showModal({
        title: '上传前请确认',
        content: '请确保已用涂黑/裁剪方式遮挡证件号、手机号、门牌号、签名等敏感信息。继续即表示你已确认。',
        confirmText: '已遮挡，继续',
        cancelText: '去处理',
        success: res => {
          if (res.confirm) {
            this.setData({ privacyAck: true });
            resolve(true);
          } else {
            resolve(false);
          }
        },
        fail: () => resolve(false)
      });
    });
  },

  // 开始上传 + 轮询
  async startUpload() {
    if (this.data.submitting) return;
    if (!this.data.files.length) {
      wx.showToast({ title: '请先选择 PDF 或图片', icon: 'none' });
      return;
    }
    const ok = await this.confirmPrivacy();
    if (!ok) return;

    // 先等待 upload_start 上报完成（或短超时），保证服务端 created_at 早于 upload_success
    await tracker.trackAsync('upload_start', { channel: 'miniprogram', file_type: 'pdf', mock: api.isMock() });
    this.setData({
      submitting: true,
      uploading: true,
      uploadProgress: 0,
      uploadIndex: 0,
      status: '',
      statusText: '',
      error: '',
      showRetry: false,
      canRetryReport: false
    });

    let job;
    try {
      // createJob 内部会串行追加文件、遇 409 自动等任务结束并重试，最终等任务 done/failed 后返回；
      // onStatus 用于把中间状态（排队/解析/审查）实时回显到上传页
      job = await api.createJob(this.data.files, p => {
        // 按文件数折算总进度
        const total = p.total || 1;
        const percent = Math.min(100, Math.round(((p.index + (p.percent || 0) / 100) / total) * 100));
        this.setData({ uploadProgress: percent, uploadIndex: p.index + 1 });
      }, {
        onStatus: j => {
          const status = (j && j.status) || '';
          if (!status) return;
          this.setData({ status, statusText: STATUS_TEXT[status] || '处理中…' });
        }
      });
    } catch (err) {
      const message = (err && err.message) || '上传失败，请重试';
      const pendingJobId = err && err.jobId;
      this.setData({
        submitting: false,
        uploading: false,
        error: message,
        pendingJobId: pendingJobId || '',
        canRetryReport: Boolean(pendingJobId),
        showRetry: Boolean(pendingJobId)
      });
      tracker.trackError('upload', 'upload_fail', { mock: api.isMock() });
      return;
    }

    this.setData({
      uploading: false,
      uploadProgress: 100,
      status: job.status || 'queued',
      statusText: STATUS_TEXT[job.status || 'queued'] || '处理中…'
    });
    // 多文件创建返回时任务已结束：done 直接进报告页，failed 展示失败原因
    if (job.status === 'done') {
      this.setData({ submitting: false, status: 'done', statusText: STATUS_TEXT.done });
      tracker.track('report_view', { track_id: job.track_id || '', from: 'upload' });
      wx.redirectTo({ url: `/pages/report/report?id=${encodeURIComponent(job.job_id)}` });
      return;
    }
    if (job.status === 'failed') {
      const message = job.error || '审查失败，请重新上传或稍后重试';
      this.setData({
        submitting: false,
        status: 'failed',
        statusText: STATUS_TEXT.failed,
        error: message,
        showRetry: false
      });
      return;
    }
    // Mock 等仍处于 queued 的情况继续走轮询
    this.startPolling(job.job_id);
  },

  // 轮询任务状态，完成后跳报告页
  startPolling(jobId) {
    if (this.poller) this.poller.stop();
    this.setData({ statusText: STATUS_TEXT[this.data.status] || '处理中…', showRetry: false, error: '' });
    const poller = poll.pollJob(api.getJob, jobId, {
      interval: config.pollIntervalMs,
      timeout: config.pollTimeoutMs,
      onUpdate: j => {
        const status = (j && j.status) || 'queued';
        this.setData({
          status,
          statusText: STATUS_TEXT[status] || '处理中…'
        });
      }
    });
    this.poller = poller;
    poller.promise.then(job => {
      this.poller = null;
      if (job.status === 'done') {
        this.setData({ submitting: false, status: 'done', statusText: STATUS_TEXT.done });
        tracker.track('report_view', { track_id: '', from: 'upload' });
        wx.redirectTo({ url: `/pages/report/report?id=${encodeURIComponent(jobId)}` });
      } else {
        const message = (job && job.error) || '审查失败，请重新上传或稍后重试';
        this.setData({ submitting: false, status: 'failed', statusText: STATUS_TEXT.failed, error: message, showRetry: true });
      }
    }).catch(err => {
      this.poller = null;
      if (err && err.code === 'POLL_TIMEOUT') {
        // 超时不丢任务：允许直接进报告页继续查看
        this.setData({
          submitting: false,
          statusText: '任务仍在处理中，可稍后在报告页刷新',
          error: err.message,
          canRetryReport: true,
          pendingJobId: jobId
        });
      } else {
        this.setData({
          submitting: false,
          error: (err && err.message) || '查询任务状态失败，请检查网络',
          showRetry: Boolean(jobId),
          pendingJobId: jobId
        });
      }
      tracker.trackError('report', 'poll_fail');
    });
  },

  // 失败后重试轮询
  retryPoll() {
    const jobId = this.data.pendingJobId;
    if (!jobId) return;
    this.setData({ error: '', showRetry: false, canRetryReport: false, submitting: true });
    this.startPolling(jobId);
  },

  // 超时后直接去看报告页（报告页会继续轮询）
  openReport() {
    const jobId = this.data.pendingJobId;
    if (!jobId) return;
    wx.redirectTo({ url: `/pages/report/report?id=${encodeURIComponent(jobId)}` });
  },

  // 重新开始
  resetAll() {
    if (this.poller) {
      this.poller.stop();
      this.poller = null;
    }
    this.setData({
      files: [],
      privacyAck: false,
      uploading: false,
      uploadProgress: 0,
      submitting: false,
      status: '',
      statusText: '',
      error: '',
      showRetry: false,
      canRetryReport: false
    });
  }
});
