// 收银台逻辑：展示收款码、读取任务状态、校验兑换码解锁完整报告，并记录 pay 埋点。
import { initSession, isMock, cfg, probeLocalStorage } from './session.js';
import { mountChrome, showError, showStorageWarning } from './ui.js';
import { redeemJob } from './api.js';
import { track, trackError, trackWebOpenOnce } from './analytics.js';
import * as store from './store.js';
import { fetchAndApplyJob, errorKind } from './restore.js';

probeLocalStorage();
initSession();
mountChrome('upload');
trackWebOpenOnce();

const jobIdText = document.getElementById('jobIdText');
const backToReport = document.getElementById('backToReport');
const noJobBox = document.getElementById('noJobBox');
const checkoutBody = document.getElementById('checkoutBody');
const paymentQr = document.getElementById('paymentQr');
const paymentHint = document.getElementById('paymentHint');
const redeemInput = document.getElementById('redeemInput');
const redeemBtn = document.getElementById('redeemBtn');
const redeemError = document.getElementById('redeemError');
const redeemSuccess = document.getElementById('redeemSuccess');
const reportLink = document.getElementById('reportLink');
const mockHint = document.getElementById('mockHint');
const checkoutStatus = document.getElementById('checkoutStatus');
const checkoutError = document.getElementById('checkoutError');
const alreadyUnlocked = document.getElementById('alreadyUnlocked');
const checkoutRetryBtn = document.getElementById('checkoutRetryBtn');
const alreadyReportLink = document.getElementById('alreadyReportLink');
const storageWarning = document.getElementById('storageWarning');
const launchPrice = document.getElementById('launchPrice');

// 读取 job_id（兼容 id 参数）
const params = new URLSearchParams(location.search);
const jobId = params.get('job_id') || params.get('id') || '';

// 首发价来自运行时配置（默认 9.9），仅用于展示；实际支付仍走个人收款码 + 人工发放兑换码。
if (launchPrice) {
  launchPrice.textContent = String(cfg().LAUNCH_PRICE_CNY || '9.9');
}

// 收款码地址来自 config.js，加载失败时给出文字提示（保持真实收款码配置不变）。
const qrUrl = cfg().PAYMENT_QR_URL || '/assets/payment-qr.svg';
paymentQr.src = qrUrl;
paymentQr.addEventListener('error', () => {
  paymentQr.hidden = true;
  paymentHint.textContent = '收款码图片加载失败，请联系服务提供方获取收款方式与兑换码。';
});

if (isMock()) mockHint.hidden = false;

let redeeming = false;
let checking = false;

// 标记为已解锁：禁用重复兑换并展示直达报告入口。
function showUnlocked() {
  if (alreadyUnlocked) alreadyUnlocked.hidden = false;
  redeemSuccess.hidden = false;
  redeemInput.disabled = true;
  redeemBtn.disabled = true;
  redeemBtn.textContent = '已解锁';
}

// 加载任务信息：校验任务是否存在/是否已解锁，并展示处理中状态。
async function loadJobStatus() {
  if (!jobId || checking) return;
  checking = true;
  if (checkoutRetryBtn) checkoutRetryBtn.hidden = true;
  showError(checkoutError, '');
  if (checkoutStatus) {
    checkoutStatus.hidden = false;
    checkoutStatus.textContent = '正在加载任务信息…';
  }
  const res = await fetchAndApplyJob(jobId, { timeoutMs: 15000 });
  checking = false;
  showStorageWarning(storageWarning);
  if (checkoutStatus) checkoutStatus.hidden = true;
  if (res.ok) {
    // 成功后复位兑换表单与错误提示，保证 404/401 后重试成功时表单重新可见
    if (checkoutBody) checkoutBody.hidden = false;
    if (checkoutRetryBtn) checkoutRetryBtn.hidden = true;
    if (checkoutStatus) checkoutStatus.hidden = true;
    showError(checkoutError, '');
    const job = res.job || {};
    const done = job.status === 'done';
    const unlocked = done && Boolean(job.report && job.report.unlocked);
    if (done && job.report) {
      // 已解锁过的任务直接提示，避免重复输入兑换码
      if (unlocked) {
        showUnlocked();
      } else {
        redeemSuccess.hidden = true;
      }
    } else if (!done) {
      if (checkoutStatus) {
        checkoutStatus.hidden = false;
        checkoutStatus.textContent = '任务仍在处理中，可先完成解锁；处理完成后返回报告页即可查看。';
      }
    }
    return;
  }
  // 降级处理：404/失效任务隐藏兑换表单；鉴权失败给出重新登录提示；断网保留表单可重试
  if (res.kind === 'not_found' || res.kind === 'unauthorized') {
    if (checkoutBody) checkoutBody.hidden = true;
    showError(checkoutError, res.message);
    if (res.kind === 'not_found' && jobId) {
      // 清理失效的本地记录，避免历史列表反复报错
      store.removeJobLocal(jobId);
    }
  } else {
    showError(checkoutError, `${res.message}；仍可尝试输入兑换码，或稍后重试。`);
  }
  if (checkoutRetryBtn) checkoutRetryBtn.hidden = false;
}

if (jobId) {
  jobIdText.textContent = jobId;
  const reportUrl = `/report/${encodeURIComponent(jobId)}`;
  backToReport.href = reportUrl;
  reportLink.href = reportUrl;
  if (alreadyReportLink) alreadyReportLink.href = reportUrl;

  // 提交兑换码并解锁（防重复点击）
  async function submitRedeem() {
    if (redeeming) return;
    const code = redeemInput.value.trim();
    showError(redeemError, '');
    if (!code) {
      showError(redeemError, '请输入兑换码');
      return;
    }
    redeeming = true;
    redeemBtn.disabled = true;
    redeemInput.disabled = true;
    redeemBtn.textContent = '解锁中…';
    try {
      await redeemJob(jobId, code);
      track('pay', {
        track_id: (store.getHistory().find((it) => it.id === String(jobId)) || {}).track_id || '',
        mock: isMock(),
      });
      // 解锁成功后同步本地状态，避免回到报告页先看到锁定的旧缓存
      const existing = store.getHistory().find((it) => it.id === String(jobId)) || null;
      store.upsertHistory({ ...(existing || {}), id: jobId, unlocked: true });
      store.removeJobCache(jobId);
      showStorageWarning(storageWarning);
      showUnlocked();
      redeemSuccess.hidden = false;
      // 稍作停留后自动跳转报告页，用户也可以点击链接
      setTimeout(() => {
        const target = new URL(reportUrl, location.origin);
        if (target.origin === location.origin && target.pathname.startsWith('/report/')) {
          location.assign(target.pathname);
        }
      }, 1200);
    } catch (err) {
      trackError('checkout', `redeem_${errorKind(err)}`);
      showError(redeemError, err.message || '解锁失败，请检查兑换码');
      const kind = errorKind(err);
      if (kind === 'not_found' || kind === 'unauthorized') {
        showError(redeemError, `${err.message || '解锁失败'}${kind === 'not_found' ? '（任务可能已过期或被删除）' : '（请返回上传页重新生成配对码登录）'}`);
      }
      redeeming = false;
      redeemInput.disabled = false;
      redeemBtn.disabled = false;
      redeemBtn.textContent = '立即解锁';
    }
  }

  redeemBtn.addEventListener('click', submitRedeem);
  redeemInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitRedeem();
  });
  if (checkoutRetryBtn) checkoutRetryBtn.addEventListener('click', loadJobStatus);

  showStorageWarning(storageWarning);
  // 页面加载时校验任务状态与解锁态
  loadJobStatus();
} else {
  // 无任务 ID 时引导回上传页
  jobIdText.textContent = '未指定';
  checkoutBody.hidden = true;
  noJobBox.hidden = false;
  showStorageWarning(storageWarning);
}
