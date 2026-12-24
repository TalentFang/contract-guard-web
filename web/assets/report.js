// 报告页逻辑：恢复缓存/轮询任务状态、渲染完整/锁定报告、打印与删除记录。
import { initSession, probeLocalStorage, cfg } from './session.js';
import { mountChrome, el, showError, showStorageWarning, buildRiskCard, buildLockedCard } from './ui.js';
import { getJob } from './api.js';
import { track, trackError, trackWebOpenOnce } from './analytics.js';
import * as store from './store.js';
import { applyJob, deleteJobAndLocal, errorKind, messageFor } from './restore.js';

probeLocalStorage();
initSession();
mountChrome('upload');
trackWebOpenOnce();

const statusCard = document.getElementById('statusCard');
const statusSpinner = document.getElementById('statusSpinner');
const statusText = document.getElementById('statusText');
const reportError = document.getElementById('reportError');
const retryBtn = document.getElementById('retryBtn');
const reLoginLink = document.getElementById('reLoginLink');
const cacheBanner = document.getElementById('cacheBanner');
const reportPanel = document.getElementById('reportPanel');
const summaryRow = document.getElementById('summaryRow');
const lockedBanner = document.getElementById('lockedBanner');
const lockedTotal = document.getElementById('lockedTotal');
const unlockBanner = document.getElementById('unlockBanner');
const checkoutLink = document.getElementById('checkoutLink');
const riskList = document.getElementById('riskList');
const noRisks = document.getElementById('noRisks');
const reportJobId = document.getElementById('reportJobId');
const printBtn = document.getElementById('printBtn');
const deleteJobBtn = document.getElementById('deleteJobBtn');
const storageWarning = document.getElementById('storageWarning');
const launchPrice = document.getElementById('launchPrice');
if (launchPrice) {
  launchPrice.textContent = String(cfg().LAUNCH_PRICE_CNY || '9.9');
}

// 从 /report/{id} 解析任务 ID。
let jobId = '';
const m = location.pathname.match(/^\/report\/([^/]+)\/?$/);
if (m) {
  try { jobId = decodeURIComponent(m[1]); } catch { jobId = m[1]; }
}

// 无路径 ID 时尝试恢复上次查看的任务（刷新/返回场景）。
if (!jobId) {
  const current = store.getCurrentJob();
  if (current && current.id && /^[A-Za-z0-9_-]{1,80}$/.test(current.id)) {
    jobId = current.id;
    try { history.replaceState(null, '', `/report/${encodeURIComponent(jobId)}`); } catch { /* ignore */ }
  }
}

let timer = null;
let startedAt = Date.now();
let consecutiveErrors = 0;
let settled = false;
let reportTracked = false;
let paywallTracked = false;
let cachedShown = false;
let deleting = false;
let failureKind = '';

// 组装摘要数字单元格（与 styles.css 中 .summary-item 对应）。
function summaryCell(label, value, cls = '') {
  const cell = el('div', `summary-item${cls ? ` ${cls}` : ''}`);
  cell.append(el('strong', null, String(value)), el('span', null, label));
  return cell;
}

// 风险等级分组顺序（高 → 中 → 低）的展示。
function appendGroupedRisks(risks) {
  const groups = [
    ['high', '高风险'],
    ['medium', '中风险'],
    ['low', '低风险'],
  ];
  const known = new Set(groups.map(([k]) => k));
  const extra = risks.filter((r) => !known.has(r.level));
  for (const [level, label] of groups) {
    const list = risks.filter((r) => (r.level || 'low') === level);
    if (!list.length) continue;
    riskList.appendChild(el('div', `risk-group-title level-${level}`, `${label}（${list.length}）`));
    for (const risk of list) riskList.appendChild(buildRiskCard(risk));
  }
  for (const risk of extra) riskList.appendChild(buildRiskCard(risk));
}

// 渲染报告主体：未解锁仅显示 1 条高风险 + 总风险数 + 其余锁定占位。
function renderReport(report) {
  const unlocked = Boolean(report && report.unlocked);
  const summary = (report && report.summary) || {};
  const risks = Array.isArray(report && report.risks) ? report.risks : [];
  const total = Number(summary.total_risks ?? risks.length) || 0;

  // 摘要区
  summaryRow.textContent = '';
  if (unlocked) {
    summaryRow.append(
      summaryCell('总风险数', total),
      summaryCell('高风险', summary.high || 0, 'high'),
      summaryCell('中风险', summary.medium || 0, 'medium'),
      summaryCell('低风险', summary.low || 0, 'low'),
    );
  } else {
    summaryRow.append(
      summaryCell('总风险数', total),
      summaryCell('解锁状态', '未解锁', 'locked'),
    );
  }

  // 解锁提示与收银台链接
  lockedBanner.hidden = unlocked;
  unlockBanner.hidden = !unlocked;
  checkoutLink.href = `/checkout?job_id=${encodeURIComponent(jobId)}`;

  // 风险列表：按高/中/低分层展示；未解锁仅展示 1 条完整 + 锁定占位
  riskList.textContent = '';
  if (total === 0) {
    noRisks.hidden = false;
  } else {
    noRisks.hidden = true;
    if (unlocked) {
      appendGroupedRisks(risks);
    } else {
      const firstFull = risks.find((r) => !r.locked && (r.quote || r.reason || r.fix || r.title));
      if (firstFull) riskList.appendChild(buildRiskCard(firstFull));
      const lockedCount = Math.max(0, total - (firstFull ? 1 : 0));
      lockedTotal.textContent = String(lockedCount);
      for (let i = 0; i < lockedCount; i++) riskList.appendChild(buildLockedCard());
    }
  }

  reportPanel.hidden = false;
  printBtn.hidden = false;
  deleteJobBtn.hidden = false;
  const trackId = (report && report.track_id) || (store.getCurrentJob() || {}).track_id
    || (store.getJobSnapshot(jobId) || {}).track_id || '';
  if (!reportTracked) {
    reportTracked = true;
    track('report', { track_id: trackId, unlocked });
  }
  if (!unlocked && !paywallTracked) {
    paywallTracked = true;
    track('paywall', { track_id: trackId });
  }
}

// 展示不可继续的状态（404 / 鉴权失败 / 失败 / 超时）。
function showFailure(message, canRetry = false, kind = 'error') {
  settled = true;
  failureKind = kind;
  trackError('report', String(kind || 'error').slice(0, 60));
  clearTimeout(timer);
  statusSpinner.hidden = true;
  statusCard.hidden = false;
  statusText.textContent = message;
  statusCard.classList.add('error-box');
  showError(reportError, message);
  retryBtn.hidden = !canRetry;
  // 404/失败态不允许打印旧报告；登录失效时仍保留重新登录入口
  if (printBtn) printBtn.hidden = true;
  if (reLoginLink) reLoginLink.hidden = kind !== 'unauthorized';
  // 404 与登录失效(401/403)均允许仅移除本地记录，不要求服务器删除成功
  if (kind === 'not_found' || kind === 'unauthorized') {
    deleteJobBtn.textContent = '移除本地记录';
    deleteJobBtn.hidden = false;
  } else {
    deleteJobBtn.textContent = '删除本次记录';
  }
  reportPanel.hidden = true;
  if (cacheBanner) cacheBanner.hidden = true;
}

// 有本地快照时先展示缓存，避免刷新/切换页面时长时间空白。
function renderCachedIfAny() {
  const snap = store.getJobSnapshot(jobId);
  if (!snap || !snap.report) return false;
  cachedShown = true;
  renderReport(snap.report);
  showStorageWarning(storageWarning);
  if (cacheBanner) {
    cacheBanner.hidden = false;
    cacheBanner.textContent = '当前显示本地缓存结果，正在向服务器同步最新状态…';
  }
  return true;
}

// 处理单次轮询结果；返回 true 表示已结束（成功）。
function handleJob(job) {
  if (!job) return false;
  const status = job.status;
  if (status === 'done') {
    settled = true;
    failureKind = '';
    clearTimeout(timer);
    statusSpinner.hidden = true;
    statusCard.hidden = true;
    statusCard.classList.remove('error-box');
    retryBtn.hidden = true;
    showError(reportError, '');
    if (cacheBanner) cacheBanner.hidden = true;
    if (reLoginLink) reLoginLink.hidden = true;
    applyJob({ ...job, id: job.id || jobId }, { setCurrent: true });
    showStorageWarning(storageWarning);
    renderReport(job.report || {});
    return true;
  }
  if (status === 'failed') {
    applyJob({ ...job, id: job.id || jobId }, { setCurrent: true });
    showFailure(job.error ? `审查失败：${job.error}` : '审查失败，请稍后重试', true, 'failed');
    return false;
  }
  // 其他状态继续等待，并同步本地历史状态
  applyJob({ ...job, id: job.id || jobId }, { setCurrent: true });
  showStorageWarning(storageWarning);
  const labels = {
    queued: '任务已排队，等待解析…',
    parsing: '正在解析合同文本…',
    reviewing: '正在识别风险条款…',
  };
  if (!cachedShown || reportPanel.hidden) {
    statusCard.hidden = false;
    statusSpinner.hidden = false;
    statusText.textContent = labels[status] || '正在处理中…';
  }
  if (cacheBanner && !cacheBanner.hidden) {
    cacheBanner.textContent = '当前显示本地缓存结果，任务仍在处理中，正在同步最新状态…';
  }
  return false;
}

// 轮询任务状态，最长 180 秒。
async function poll() {
  if (settled) return;
  const elapsed = Date.now() - startedAt;
  if (elapsed > 180000) {
    showFailure('处理超时，请稍后重试或重新上传。', true, 'timeout');
    return;
  }
  try {
    const job = await getJob(jobId, { timeoutMs: 15000 });
    consecutiveErrors = 0;
    if (handleJob(job)) return;
  } catch (err) {
    consecutiveErrors++;
    const kind = errorKind(err);
    if (kind === 'not_found') {
      store.markHistoryStatus(jobId, 'expired');
      // 任务已不存在/过期，立即清理本地报告快照，避免继续回显旧内容
      store.removeJobCache(jobId);
      showStorageWarning(storageWarning);
      showFailure(messageFor(kind, err), false, 'not_found');
      return;
    }
    if (kind === 'unauthorized') {
      showFailure(messageFor(kind, err), true, 'unauthorized');
      return;
    }
    // 5xx 与网络错误一样：连续错误达到 4 次才放弃，避免偶发抖动直接中断轮询
    if (consecutiveErrors >= 4) {
      // 有本地缓存时保留报告展示并给出网络提示；无缓存则显示失败态
      if (cachedShown && !reportPanel.hidden) {
        settled = true;
        clearTimeout(timer);
        statusCard.hidden = true;
        showError(reportError, `${messageFor(kind, err)}（当前显示本地缓存结果，可能不是最新）`);
        retryBtn.hidden = false;
        if (cacheBanner) {
          cacheBanner.hidden = false;
          cacheBanner.textContent = '网络异常：当前显示本地缓存结果，可能不是最新；请检查网络后点击“重试”。';
        }
      } else {
        showFailure(messageFor(kind, err), true, kind);
      }
      return;
    }
  }
  timer = setTimeout(poll, 1200);
}

showStorageWarning(storageWarning);

// 点击“重试”重新开始轮询。
retryBtn.addEventListener('click', () => {
  startedAt = Date.now();
  consecutiveErrors = 0;
  settled = false;
  showError(reportError, '');
  retryBtn.hidden = true;
  if (reLoginLink) reLoginLink.hidden = true;
  statusCard.hidden = false;
  statusSpinner.hidden = false;
  statusCard.classList.remove('error-box');
  statusText.textContent = cachedShown ? '正在重新同步最新审查结果…' : '正在重新加载审查结果…';
  poll();
});

printBtn.addEventListener('click', () => window.print());

// 删除本次任务（或移除已失效本地记录）并返回上传页。
deleteJobBtn.addEventListener('click', async () => {
  if (!jobId || deleting) return;
  const localOnly = failureKind === 'not_found' || failureKind === 'unauthorized'
    || deleteJobBtn.textContent === '移除本地记录';
  const confirmText = localOnly
    ? '确定仅移除本地保存的记录吗？服务器上的任务不会被删除。'
    : '确定删除本次审查记录吗？删除后无法恢复。';
  if (!window.confirm(confirmText)) return;
  deleting = true;
  deleteJobBtn.disabled = true;
  const originalText = deleteJobBtn.textContent;
  deleteJobBtn.textContent = localOnly ? '移除中…' : '删除中…';
  try {
    // 404/登录失效时直接仅移除本地记录（确认后 store.removeJobLocal），避免无效 DELETE 再次失败
    const res = localOnly
      ? await deleteJobAndLocal(jobId, { localOnly: true })
      : await deleteJobAndLocal(jobId);
    if (!res.ok) {
      showError(reportError, res.message || '删除失败，请重试');
      deleteJobBtn.textContent = originalText;
      deleteJobBtn.disabled = false;
      deleting = false;
      return;
    }
    // 固定站内路径跳转
    const target = new URL('/upload', location.origin);
    if (target.origin === location.origin) location.assign(target.pathname);
  } catch (err) {
    showError(reportError, err.message || '删除失败，请重试');
    deleteJobBtn.textContent = originalText;
    deleteJobBtn.disabled = false;
    deleting = false;
  }
});

if (jobId) {
  reportJobId.textContent = `任务编号：${jobId}`;
  deleteJobBtn.hidden = false;
  renderCachedIfAny();
  poll();
} else {
  showFailure('缺少报告 ID，请先上传合同。', false, 'not_found');
}
