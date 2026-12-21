// 上传页逻辑：选择/拖拽合同文件并创建审查任务；配对码生成；历史报告列表与恢复入口。
import { initSession, setToken, getToken, getUserId, isMock, probeLocalStorage } from './session.js';
import { mountChrome, showError, showStorageWarning, el } from './ui.js';
import { createJobFromFile, createPairCode } from './api.js';
import { track, trackAsync, trackError, trackWebOpenOnce } from './analytics.js';
import * as store from './store.js';
import { deleteJobAndLocal, syncHistory, statusInfo } from './restore.js';

probeLocalStorage();
initSession();
mountChrome('upload');
trackWebOpenOnce();

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const fileName = document.getElementById('fileName');
const submitBtn = document.getElementById('submitBtn');
const uploadStatus = document.getElementById('uploadStatus');
const uploadError = document.getElementById('uploadError');

const resumeCard = document.getElementById('resumeCard');
const resumeLink = document.getElementById('resumeLink');
const resumeText = document.getElementById('resumeText');
const historyList = document.getElementById('historyList');
const historyEmpty = document.getElementById('historyEmpty');
const historyNotice = document.getElementById('historyNotice');
const historyError = document.getElementById('historyError');
const historyRefreshBtn = document.getElementById('historyRefreshBtn');
const storageWarning = document.getElementById('storageWarning');

let selectedFile = null;
let submitting = false;
let pairTimer = null;
let syncingHistory = false;
let deletingId = '';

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
    selectedFile = null;
    fileName.hidden = true;
    submitBtn.disabled = true;
    showError(uploadError, '仅支持 PDF 或图片文件（JPG / PNG / WEBP）。');
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    selectedFile = null;
    fileName.hidden = true;
    submitBtn.disabled = true;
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

// 提交上传：成功后持久化当前任务与历史记录并跳转报告页。
submitBtn.addEventListener('click', async () => {
  if (submitting || !selectedFile) return;
  submitting = true;
  submitBtn.disabled = true;
  const originalLabel = submitBtn.textContent;
  submitBtn.textContent = '上传中…';
  showError(uploadError, '');
  uploadStatus.textContent = '正在上传并提交审查…';
  try {
    const file = selectedFile;
    // 先上报并等待 upload_start 完成，再发起创建任务请求：
    // 服务端以 created_at 作为漏斗权威时间，保证 upload_start 先于 upload_success；
    // 上报失败/超时静默不阻塞上传。
    await trackAsync('upload_start', {
      file_type: file.type || 'unknown',
      size_kb: Math.round(file.size / 1024),
    });
    const res = await createJobFromFile(file);
    const jobId = res && (res.job_id || res.id);
    if (!jobId) throw new Error('后端未返回任务 ID');
    const now = Date.now();
    const record = {
      id: String(jobId),
      track_id: typeof res.track_id === 'string' ? res.track_id : '',
      filename: file.name || '',
      status: 'queued',
      owner: getUserId(),
      mock: isMock(),
      createdAt: now,
      updatedAt: now,
    };
    // 先落本地再跳转，避免跳转/刷新过程中丢失任务
    store.upsertHistory(record);
    store.setCurrentJob(record);
    showStorageWarning(storageWarning);
    uploadStatus.textContent = '上传成功，正在打开报告…';
    submitBtn.textContent = '正在打开报告…';
    // 仅允许站内报告路径，避免开放重定向
    const target = new URL(`/report/${encodeURIComponent(jobId)}`, location.origin);
    if (target.origin !== location.origin || !target.pathname.startsWith('/report/')) {
      throw new Error('任务跳转地址非法');
    }
    location.assign(target.pathname);
  } catch (err) {
    trackError('upload', err && err.status ? `http_${err.status}` : 'upload_failed');
    showError(uploadError, err.message || '上传失败，请重试');
    uploadStatus.textContent = '';
    submitBtn.textContent = originalLabel;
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
  if (btn.disabled) return;
  showError(pairError, '');
  btn.disabled = true;
  const prevLabel = btn.textContent;
  btn.textContent = '生成中…';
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
      const mm = String(Math.floor(left / 60)).padStart(2, '0');
      const ss = String(left % 60).padStart(2, '0');
      pairExpiry.textContent = `配对码有效期剩余 ${mm}:${ss}`;
    };
    tick();
    pairTimer = setInterval(tick, 1000);
  } catch (err) {
    showError(pairError, err.message || '生成配对码失败，请检查后端或开启演示模式');
  } finally {
    btn.textContent = prevLabel;
    btn.disabled = false;
  }
});

// 时间格式化：历史列表展示。
function formatTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 展示“上次查看的任务”恢复入口。
function renderResume() {
  if (!resumeCard) return;
  const cur = store.getCurrentJob();
  if (!cur || !cur.id) {
    resumeCard.hidden = true;
    return;
  }
  const title = cur.filename || store.getHistory().find((it) => it.id === cur.id)?.filename || '上次审查的合同';
  resumeLink.href = `/report/${encodeURIComponent(cur.id)}`;
  resumeText.textContent = `继续查看：${title}`;
  resumeCard.hidden = false;
}

// 渲染历史报告列表（时间、文件名/标题、状态、风险数、解锁态、删除按钮）。
function renderHistory() {
  if (!historyList) return;
  const items = store.getHistory();
  historyList.textContent = '';
  if (!items.length) {
    historyEmpty.hidden = false;
    return;
  }
  historyEmpty.hidden = true;
  for (const item of items) {
    const info = statusInfo(item);
    const row = el('article', `history-item status-${info.cls}`);
    const main = el('a', 'history-main');
    main.href = `/report/${encodeURIComponent(item.id)}`;
    const title = el('div', 'history-title', item.filename || item.title || '未命名合同');
    const meta = el('div', 'history-meta');
    const timeText = formatTime(item.createdAt || item.updatedAt);
    const parts = [];
    if (timeText) parts.push(timeText);
    if (item.status === 'done' || item.status === 'expired') parts.push(`风险 ${Number(item.total_risks) || 0} 条`);
    parts.push(info.label);
    if (item.mock) parts.push('演示');
    meta.textContent = parts.join(' · ');
    main.append(title, meta);
    if (item.status === 'done' && !item.unlocked) {
      main.appendChild(el('span', 'history-badge locked', '未解锁'));
    } else if (item.status === 'done' && item.unlocked) {
      main.appendChild(el('span', 'history-badge unlocked', '已解锁'));
    }
    const delBtn = el('button', 'btn small danger history-del', deletingId === item.id ? '删除中…' : '删除');
    delBtn.type = 'button';
    delBtn.dataset.deleteId = item.id;
    delBtn.setAttribute('aria-label', `删除 ${title.textContent} 的记录`);
    delBtn.disabled = deletingId === item.id;
    row.append(main, delBtn);
    historyList.appendChild(row);
  }
}

// 设置历史区提示信息。
function setHistoryNotice(text) {
  if (!historyNotice) return;
  historyNotice.textContent = text || '';
  historyNotice.hidden = !text;
}

// 向后端校验/刷新本地历史记录，处理登录失效、断网与失效记录降级。
async function refreshHistory({ silent = false } = {}) {
  if (syncingHistory) return;
  const items = store.getHistory();
  if (!items.length) {
    setHistoryNotice(!getToken() && !isMock() ? '未登录：仅展示本机匿名历史记录；请先生成扩展配对码登录后再查看你的历史报告。' : '');
    renderHistory();
    return;
  }
  // 未登录且非演示模式：只展示本地匿名记录，不向后端校验他人/需登录的任务
  if (!getToken() && !isMock()) {
    renderHistory();
    setHistoryNotice('未登录：仅展示本机匿名历史记录；请先生成扩展配对码登录后再同步服务器状态。');
    return;
  }
  syncingHistory = true;
  if (historyRefreshBtn) {
    historyRefreshBtn.disabled = true;
    historyRefreshBtn.textContent = '刷新中…';
  }
  if (!silent) setHistoryNotice('正在校验历史报告状态…');
  showError(historyError, '');
  try {
    const res = await syncHistory();
    renderHistory();
    if (res.authExpired) {
      setHistoryNotice('登录状态已失效：请先在上方“扩展配对码”重新生成配对码完成登录，再刷新历史记录。');
    } else if (res.networkError) {
      setHistoryNotice('无法连接后端，当前展示的是本地保存的历史记录。');
    } else if (res.notFoundCount > 0) {
      setHistoryNotice('部分历史记录已失效或已被删除，可点击删除清理本地记录。');
    } else if (isMock()) {
      setHistoryNotice('演示模式：历史记录来自本地演示数据。');
    } else if (getToken() || items.some((it) => it.mock)) {
      setHistoryNotice('历史记录已同步。');
    } else {
      setHistoryNotice('未登录状态下仅展示本地历史记录。');
    }
  } catch {
    renderHistory();
    setHistoryNotice('无法同步历史记录，当前展示的是本地保存的历史记录。');
  } finally {
    syncingHistory = false;
    if (historyRefreshBtn) {
      historyRefreshBtn.disabled = false;
      historyRefreshBtn.textContent = '刷新';
    }
  }
}

// 事件委托：删除本地/后端历史记录（点击删除按钮时阻止跳转）。
if (historyList) {
  historyList.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-delete-id]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const id = btn.dataset.deleteId;
    if (!id || deletingId) return;
    const item = store.getHistory().find((it) => it.id === id);
    const label = item?.filename || item?.title || '该记录';
    if (!window.confirm(`确定删除“${label}”的审查记录吗？将同时从服务器和本地移除，删除后无法恢复。`)) return;
    deletingId = id;
    showError(historyError, '');
    renderHistory();
    try {
      const res = await deleteJobAndLocal(id);
      if (!res.ok) {
        if (res.canRemoveLocal && window.confirm('登录状态已失效，无法从服务器删除该任务。是否仅移除本地保存的记录？')) {
          await deleteJobAndLocal(id, { localOnly: true });
          renderResume();
          setHistoryNotice('登录状态已失效，已仅移除本地记录。');
        } else {
          showError(historyError, res.message || '删除失败，请重试');
        }
      } else {
        renderResume();
        setHistoryNotice(res.alreadyGone ? '该记录已失效，已从本地移除。' : '已删除该审查记录。');
      }
    } catch (err) {
      showError(historyError, err.message || '删除失败，请重试');
    } finally {
      deletingId = '';
      renderHistory();
    }
  });
}

if (historyRefreshBtn) {
  historyRefreshBtn.addEventListener('click', () => refreshHistory({ silent: false }));
}

// 页面初始化：渲染恢复入口与本地历史，并在已有记录时后台校验刷新。
renderResume();
renderHistory();
showStorageWarning(storageWarning);
if (store.getHistory().length) refreshHistory({ silent: true });
else if (!getToken() && !isMock()) setHistoryNotice('未登录：仅展示本机匿名历史记录；请先生成扩展配对码登录后再查看你的历史报告。');
