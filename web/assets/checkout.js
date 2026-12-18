// 收银台逻辑：展示收款码，校验兑换码解锁完整报告，并记录 pay 埋点。
import { initSession, isMock, cfg } from './session.js';
import { mountChrome, showError } from './ui.js';
import { redeemJob } from './api.js';
import { track, trackWebOpenOnce } from './analytics.js';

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

// 读取 job_id（兼容 id 参数）
const params = new URLSearchParams(location.search);
const jobId = params.get('job_id') || params.get('id') || '';

// 收款码地址来自 config.js，加载失败时给出文字提示。
const qrUrl = cfg().PAYMENT_QR_URL || '/assets/payment-qr.svg';
paymentQr.src = qrUrl;
paymentQr.addEventListener('error', () => {
  paymentQr.hidden = true;
  paymentHint.textContent = '收款码图片加载失败，请联系服务提供方获取收款方式与兑换码。';
});

if (isMock()) mockHint.hidden = false;

if (jobId) {
  jobIdText.textContent = jobId;
  const reportUrl = `/report/${encodeURIComponent(jobId)}`;
  backToReport.href = reportUrl;
  reportLink.href = reportUrl;

  // 提交兑换码并解锁
  async function submitRedeem() {
    const code = redeemInput.value.trim();
    showError(redeemError, '');
    if (!code) {
      showError(redeemError, '请输入兑换码');
      return;
    }
    redeemBtn.disabled = true;
    redeemBtn.textContent = '解锁中…';
    try {
      await redeemJob(jobId, code);
      track('pay', { job_id: jobId, mock: isMock() });
      redeemSuccess.hidden = false;
      redeemInput.disabled = true;
      redeemBtn.textContent = '已解锁';
      // 稍作停留后自动跳转报告页，用户也可以点击链接
      setTimeout(() => {
        const target = new URL(reportUrl, location.origin);
        if (target.origin === location.origin && target.pathname.startsWith('/report/')) {
          location.assign(target.pathname);
        }
      }, 1200);
    } catch (err) {
      showError(redeemError, err.message || '解锁失败，请检查兑换码');
      redeemBtn.disabled = false;
      redeemBtn.textContent = '立即解锁';
    }
  }

  redeemBtn.addEventListener('click', submitRedeem);
  redeemInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitRedeem();
  });
} else {
  // 无任务 ID 时引导回上传页
  jobIdText.textContent = '未指定';
  checkoutBody.hidden = true;
  noJobBox.hidden = false;
}
