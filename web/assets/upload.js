// 上传页逻辑：选择/拖拽合同文件并创建审查任务；同时提供扩展配对码生成。
import { initSession, setToken } from './session.js';
import { mountChrome, showError } from './ui.js';
import { createJobFromFile, createPairCode } from './api.js';
import { track, trackWebOpenOnce } from './analytics.js';

initSession();
mountChrome('upload');
trackWebOpenOnce();

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const fileName = document.getElementById('fileName');
const submitBtn = document.getElementById('submitBtn');
const uploadStatus = document.getElementById('uploadStatus');
const uploadError = document.getElementById('uploadError');

let selectedFile = null;
let submitting = false;
let pairTimer = null;

// 校验文件类型：仅接受 PDF 与常见图片格式。
function isAcceptedFile(file) {
  if (!file) return false;
  if (file.type === 'application/pdf') return true;
  if (file.type && file.type.startsWith('image/')) return true;
  return /\.(pdf|jpe?g|png|webp|bmp)$/i.test(file.name || '');
}

// 更新已选文件展示与提交按钮状态。
function setFile(file) {
  showError(uploadError, '');
  if (!file) {
    selectedFile = null;
    fileName.hidden = true;
    submitBtn.disabled = true;
    return;
  }
  if (!isAcceptedFile(file)) {
    showError(uploadError, '仅支持 PDF 或图片文件（JPG / PNG / WEBP）。');
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    showError(uploadError, '文件超过 50MB，请拆分或压缩后重试。');
    return;
  }
  selectedFile = file;
  const sizeKb = Math.max(1, Math.round(file.size / 1024));
  fileName.textContent = `已选择：${file.name}（${sizeKb} KB）`;
  fileName.hidden = false;
  submitBtn.disabled = false;
}

// 点击/键盘打开系统文件选择框。
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener('change', () => setFile(fileInput.files && fileInput.files[0]));

// 拖拽选中文件。
['dragenter', 'dragover'].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
});
['dragleave', 'drop'].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
  });
});
dropzone.addEventListener('drop', (e) => {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) setFile(file);
});

// 提交上传：成功后跳转报告页（带 job id）。
submitBtn.addEventListener('click', async () => {
  if (submitting || !selectedFile) return;
  submitting = true;
  submitBtn.disabled = true;
  showError(uploadError, '');
  uploadStatus.textContent = '正在上传并提交审查…';
  try {
    const res = await createJobFromFile(selectedFile);
    const jobId = res && (res.job_id || res.id);
    if (!jobId) throw new Error('后端未返回任务 ID');
    track('upload', {
      job_id: jobId,
      file_type: selectedFile.type || 'unknown',
      size_kb: Math.round(selectedFile.size / 1024),
    });
    uploadStatus.textContent = '上传成功，正在打开报告…';
    // 仅允许站内报告路径，避免开放重定向
    const target = new URL(`/report/${encodeURIComponent(jobId)}`, location.origin);
    if (target.origin !== location.origin || !target.pathname.startsWith('/report/')) {
      throw new Error('任务跳转地址非法');
    }
    location.assign(target.pathname);
  } catch (err) {
    showError(uploadError, err.message || '上传失败，请重试');
    uploadStatus.textContent = '';
    submitting = false;
    submitBtn.disabled = false;
  }
});

// 生成扩展配对码并显示倒计时。
document.getElementById('pairBtn').addEventListener('click', async () => {
  const btn = document.getElementById('pairBtn');
  const pairError = document.getElementById('pairError');
  const pairResult = document.getElementById('pairResult');
  const pairCodeEl = document.getElementById('pairCode');
  const pairExpiry = document.getElementById('pairExpiry');
  showError(pairError, '');
  btn.disabled = true;
  try {
    const res = await createPairCode();
    if (!res || !res.code) throw new Error('后端未返回配对码');
    if (!res.token) throw new Error('后端未返回登录凭证 token，请确认后端已按 API.md 更新');
    // 配对码接口同时返回 Web 端 token/user_id，保存后后续上传/报告/解锁/删除请求都会带 Bearer token。
    setToken(res.token, res.user_id || '');
    clearInterval(pairTimer);
    pairCodeEl.textContent = res.code;
    pairResult.hidden = false;

    // 展示有效期并每秒刷新剩余时间。
    const expiresAt = res.expires_at ? new Date(res.expires_at).getTime() : Date.now() + 5 * 60 * 1000;
    const tick = () => {
      const left = Math.floor((expiresAt - Date.now()) / 1000);
      if (!Number.isFinite(left)) { pairExpiry.textContent = '请尽快在扩展中输入配对码。'; return; }
      if (left <= 0) {
        pairExpiry.textContent = '配对码已过期，请重新生成。';
        clearInterval(pairTimer);
        return;
      }
      const m = String(Math.floor(left / 60)).padStart(2, '0');
      const s = String(left % 60).padStart(2, '0');
      pairExpiry.textContent = `配对码有效期剩余 ${m}:${s}`;
    };
    tick();
    pairTimer = setInterval(tick, 1000);
  } catch (err) {
    showError(pairError, err.message || '生成配对码失败，请检查后端或开启演示模式');
  } finally {
    btn.disabled = false;
  }
});
