// 报告页逻辑：轮询任务状态、渲染完整/锁定报告、打印与删除记录。
import { initSession } from './session.js';
import { mountChrome, el, showError, buildRiskCard, buildLockedCard } from './ui.js';
import { getJob, deleteJob } from './api.js';
import { track, trackWebOpenOnce } from './analytics.js';

initSession();
mountChrome('upload');
trackWebOpenOnce();

const statusCard = document.getElementById('statusCard');
const statusSpinner = document.getElementById('statusSpinner');
const statusText = document.getElementById('statusText');
const reportError = document.getElementById('reportError');
const retryBtn = document.getElementById('retryBtn');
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

// 从 /report/{id} 解析任务 ID。
let jobId = '';
const m = location.pathname.match(/^\/report\/([^/]+)\/?$/);
if (m) {
  try { jobId = decodeURIComponent(m[1]); } catch { jobId = m[1]; }
}

let timer = null;
let startedAt = Date.now();
let consecutiveErrors = 0;
let settled = false;
let reportTracked = false;
let paywallTracked = false;

// 展示不可继续的状态（缺 ID / 404 / 失败 / 超时）。
function showFailure(message, canRetry = false) {
  settled = true;
  clearTimeout(timer);
  statusSpinner.hidden = true;
  statusText.textContent = message;
  statusCard.classList.add('error-box');
  showError(reportError, message);
  retryBtn.hidden = !canRetry;
  reportPanel.hidden = true;
}

// 组装摘要数字单元格。
function summaryCell(label, value) {
  const cell = el('div', 'summary-item');
  cell.append(el('strong', null, String(value)), el('span', null, label));
  return cell;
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
      summaryCell('高风险', summary.high || 0),
      summaryCell('中风险', summary.medium || 0),
      summaryCell('低风险', summary.low || 0),
    );
  } else {
    summaryRow.append(
      summaryCell('总风险数', total),
      summaryCell('解锁状态', '未解锁'),
    );
  }

  // 解锁提示与收银台链接
  lockedBanner.hidden = unlocked;
  unlockBanner.hidden = !unlocked;
  checkoutLink.href = `/checkout?job_id=${encodeURIComponent(jobId)}`;

  // 风险列表
  riskList.textContent = '';
  if (total === 0) {
    noRisks.hidden = false;
  } else {
    noRisks.hidden = true;
    if (unlocked) {
      for (const risk of risks) riskList.appendChild(buildRiskCard(risk));
    } else {
      // 只展示第一条完整高风险（后端可能同时下发锁定条目占位）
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
  if (!reportTracked) {
    reportTracked = true;
    track('report', { job_id: jobId, unlocked });
  }
  if (!unlocked && !paywallTracked) {
    paywallTracked = true;
    track('paywall', { job_id: jobId });
  }
}

// 处理单次轮询结果；返回 true 表示已结束（成功）。
function handleJob(job) {
  if (!job) return false;
  const status = job.status;
  if (status === 'done') {
    settled = true;
    clearTimeout(timer);
    statusSpinner.hidden = true;
    statusCard.hidden = true;
    statusCard.classList.remove('error-box');
    showError(reportError, '');
    renderReport(job.report || {});
    return true;
  }
  if (status === 'failed') {
    showFailure(job.error ? `审查失败：${job.error}` : '审查失败，请稍后重试', true);
    return false;
  }
  // 其他状态继续等待
  const labels = {
    queued: '任务已排队，等待解析…',
    parsing: '正在解析合同文本…',
    reviewing: '正在识别风险条款…',
  };
  statusSpinner.hidden = false;
  statusCard.classList.remove('error-box');
  statusText.textContent = labels[status] || '正在处理中…';
  return false;
}

// 轮询任务状态，最长 180 秒。
async function poll() {
  if (settled) return;
  const elapsed = Date.now() - startedAt;
  if (elapsed > 180000) {
    showFailure('处理超时，请稍后重试或重新上传。', true);
    return;
  }
  try {
    const job = await getJob(jobId);
    consecutiveErrors = 0;
    if (handleJob(job)) return;
  } catch (err) {
    consecutiveErrors++;
    // 404 或连续多次失败时停止；网络抖动允许重试几次
    if (err.status === 404 || consecutiveErrors >= 4) {
      showFailure(err.message || '加载失败，请重试', err.status !== 404);
      return;
    }
  }
  timer = setTimeout(poll, 1200);
}

// 点击“重试”重新开始轮询。
retryBtn.addEventListener('click', () => {
  startedAt = Date.now();
  consecutiveErrors = 0;
  settled = false;
  showError(reportError, '');
  retryBtn.hidden = true;
  statusCard.hidden = false;
  statusSpinner.hidden = false;
  statusText.textContent = '正在重新加载审查结果…';
  poll();
});

printBtn.addEventListener('click', () => window.print());

// 删除本次任务并返回上传页。
deleteJobBtn.addEventListener('click', async () => {
  if (!jobId) return;
  if (!window.confirm('确定删除本次审查记录吗？删除后无法恢复。')) return;
  deleteJobBtn.disabled = true;
  try {
    await deleteJob(jobId);
    // 固定站内路径跳转
    const target = new URL('/upload', location.origin);
    if (target.origin === location.origin) location.assign(target.pathname);
  } catch (err) {
    deleteJobBtn.disabled = false;
    showError(reportError, err.message || '删除失败，请重试');
  }
});

if (jobId) {
  reportJobId.textContent = `任务编号：${jobId}`;
  deleteJobBtn.hidden = false;
  poll();
} else {
  showFailure('缺少报告 ID，请先上传合同。', false);
}
