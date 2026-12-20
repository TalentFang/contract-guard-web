/* global chrome */
// 侧边栏：配对登录、轮询任务、展示风险清单（免费 1 条 + 其余锁定）、跳页高亮、一键删除。
import {
  getSettings, saveSettings, getAuth, setAuth, clearAuth,
  getCurrentJobId, setCurrentJobId, getCurrentDoc, getJobToken,
} from './lib/config.js';
import {
  pair, createJobFromText, getJob, redeemJob, deleteJob,
} from './lib/api.js';
import { track } from './lib/analytics.js';

const els = {
  jobChip: document.getElementById('jobChip'),
  openReaderBtn: document.getElementById('openReaderBtn'),
  openReaderBtn2: document.getElementById('openReaderBtn2'),
  settingsToggle: document.getElementById('settingsToggle'),
  settingsPanel: document.getElementById('settingsPanel'),
  apiBaseInput: document.getElementById('apiBaseInput'),
  webBaseInput: document.getElementById('webBaseInput'),
  mockToggle: document.getElementById('mockToggle'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  settingsMsg: document.getElementById('settingsMsg'),
  authLoggedOut: document.getElementById('authLoggedOut'),
  authLoggedIn: document.getElementById('authLoggedIn'),
  pairCodeInput: document.getElementById('pairCodeInput'),
  pairBtn: document.getElementById('pairBtn'),
  pairError: document.getElementById('pairError'),
  openWebBtn: document.getElementById('openWebBtn'),
  logoutBtn: document.getElementById('logoutBtn'),
  emptyPanel: document.getElementById('emptyPanel'),
  submitDocBtn: document.getElementById('submitDocBtn'),
  jobPanel: document.getElementById('jobPanel'),
  jobFilename: document.getElementById('jobFilename'),
  jobIdText: document.getElementById('jobIdText'),
  refreshBtn: document.getElementById('refreshBtn'),
  deleteBtn: document.getElementById('deleteBtn'),
  statusCard: document.getElementById('statusCard'),
  statusText: document.getElementById('statusText'),
  statusError: document.getElementById('statusError'),
  retryBtn: document.getElementById('retryBtn'),
  reportPanel: document.getElementById('reportPanel'),
  summaryRow: document.getElementById('summaryRow'),
  lockedBanner: document.getElementById('lockedBanner'),
  lockedTotal: document.getElementById('lockedTotal'),
  openCheckoutBtn: document.getElementById('openCheckoutBtn'),
  inlineRedeemToggle: document.getElementById('inlineRedeemToggle'),
  inlineRedeemBox: document.getElementById('inlineRedeemBox'),
  redeemInput: document.getElementById('redeemInput'),
  redeemBtn: document.getElementById('redeemBtn'),
  redeemError: document.getElementById('redeemError'),
  mockRedeemHint: document.getElementById('mockRedeemHint'),
  unlockBanner: document.getElementById('unlockBanner'),
  riskList: document.getElementById('riskList'),
  noRisks: document.getElementById('noRisks'),
  toast: document.getElementById('toast'),
};

const state = {
  settings: { apiBase: 'http://localhost:8000', webBase: 'http://localhost:5173', mockMode: false },
  token: '',
  userId: '',
  doc: null,
  jobId: '',
  job: null,
  jobError: '',
  pollTimer: null,
  pollSeq: 0,
  tracked: new Set(),
  busy: false,
};

let toastTimer = null;
function showToast(msg, ms = 2400) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms);
}

// ---------- 设置与登录 ----------

function fillSettingsForm() {
  els.apiBaseInput.value = state.settings.apiBase;
  els.webBaseInput.value = state.settings.webBase;
  els.mockToggle.checked = state.settings.mockMode;
}

function renderAuth() {
  const loggedIn = Boolean(state.token);
  els.authLoggedOut.hidden = loggedIn;
  els.authLoggedIn.hidden = !loggedIn;
}

async function handlePair() {
  const code = els.pairCodeInput.value.trim();
  els.pairError.hidden = true;
  if (!code) {
    els.pairError.textContent = '请输入配对码';
    els.pairError.hidden = false;
    return;
  }
  els.pairBtn.disabled = true;
  try {
    const res = await pair(code);
    state.token = res.token || '';
    state.userId = res.user_id || '';
    await setAuth(state.token, state.userId);
    els.pairCodeInput.value = '';
    renderAuth();
    showToast('配对成功');
    await track('pair', { mock: state.settings.mockMode });
    // 若阅读页已提取文档但尚未提交，自动帮助提交一次
    if (!state.jobId && state.doc && Array.isArray(state.doc.blocks) && state.doc.blocks.length) {
      await submitCurrentDoc();
    } else if (state.jobId) {
      loadJob();
    }
  } catch (err) {
    els.pairError.textContent = err.message || '配对失败';
    els.pairError.hidden = false;
  } finally {
    els.pairBtn.disabled = false;
  }
}

async function handleLogout() {
  await clearAuth();
  state.token = '';
  state.userId = '';
  renderAuth();
  showToast('已退出配对');
}

// ---------- 任务轮询 ----------

function stopPoll() {
  state.pollSeq += 1;
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

async function loadJob() {
  stopPoll();
  const seq = state.pollSeq;
  if (!state.jobId) {
    state.job = null;
    state.jobError = '';
    renderMain();
    return;
  }
  renderMain();
  const started = Date.now();

  const tick = async () => {
    if (seq !== state.pollSeq) return;
    try {
      const data = await getJob(state.jobId);
      if (seq !== state.pollSeq) return;
      state.job = data;
      state.jobError = '';
      renderMain();
      if (data.status === 'done') {
        await trackReportEvents(data);
        return;
      }
      if (data.status === 'failed') return;
      if (Date.now() - started > 180000) {
        state.jobError = '解析超时，请稍后重试或重新提交';
        renderMain();
        return;
      }
      state.pollTimer = setTimeout(tick, 1200);
    } catch (err) {
      if (seq !== state.pollSeq) return;
      state.jobError = err.message || '加载任务失败';
      renderMain();
      // 404 不重试；其他错误有限重试
      if (err.status !== 404 && Date.now() - started < 180000) {
        state.pollTimer = setTimeout(tick, 2000);
      }
    }
  };
  tick();
}

async function trackReportEvents(job) {
  const report = job && job.report;
  if (!report) return;
  const doneKey = `report:${job.id}`;
  if (!state.tracked.has(doneKey)) {
    state.tracked.add(doneKey);
    await track('report', { job_id: job.id, mock: state.settings.mockMode });
  }
  const paywallKey = `paywall:${job.id}`;
  if (!report.unlocked && !state.tracked.has(paywallKey)) {
    state.tracked.add(paywallKey);
    await track('paywall', { job_id: job.id, mock: state.settings.mockMode });
  }
}

// ---------- 渲染 ----------

function renderMain() {
  const hasJob = Boolean(state.jobId);
  els.emptyPanel.hidden = hasJob;
  els.jobPanel.hidden = !hasJob;
  els.jobChip.hidden = !hasJob;
  if (hasJob) els.jobChip.textContent = state.jobId.slice(0, 12);

  // 空状态：有已提取文档时可手动提交
  const canSubmitDoc = Boolean(state.doc && Array.isArray(state.doc.blocks) && state.doc.blocks.length);
  els.submitDocBtn.hidden = !canSubmitDoc;
  els.submitDocBtn.disabled = state.busy;

  if (!hasJob) return;

  const filename = (state.doc && state.doc.filename) || '合同审查';
  els.jobFilename.textContent = filename;
  els.jobIdText.textContent = `任务 ${state.jobId}`;

  const job = state.job;
  const status = job ? job.status : '';
  const statusLabels = {
    queued: '排队中', parsing: '正在解析文档…', reviewing: '正在分析风险条款…',
    done: '分析完成', failed: '分析失败',
  };

  // 状态卡片
  if (state.jobError && !job) {
    els.statusCard.hidden = false;
    els.reportPanel.hidden = true;
    els.statusText.innerHTML = '';
    els.statusText.textContent = '加载失败';
    els.statusError.textContent = state.jobError;
    els.statusError.hidden = false;
    els.retryBtn.hidden = false;
    return;
  }
  els.statusError.hidden = true;
  els.retryBtn.hidden = true;

  if (!job || status === 'queued' || status === 'parsing' || status === 'reviewing') {
    els.statusCard.hidden = false;
    els.reportPanel.hidden = true;
    els.statusText.innerHTML = '';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    els.statusText.append(spinner, document.createTextNode(statusLabels[status] || '加载中…'));
    if (state.jobError) {
      els.statusError.textContent = state.jobError;
      els.statusError.hidden = false;
      els.retryBtn.hidden = false;
    }
    return;
  }

  if (status === 'failed') {
    els.statusCard.hidden = false;
    els.reportPanel.hidden = true;
    els.statusText.textContent = '分析失败';
    els.statusError.textContent = job.error || '后端处理失败，请稍后重试。';
    els.statusError.hidden = false;
    els.retryBtn.hidden = false;
    return;
  }

  // done：渲染报告
  els.statusCard.hidden = true;
  els.reportPanel.hidden = false;
  renderReport(job);
}

function renderReport(job) {
  const report = job.report || {};
  const summary = report.summary || { total_risks: 0, high: 0, medium: 0, low: 0 };
  const unlocked = Boolean(report.unlocked);
  const risks = Array.isArray(report.risks) ? report.risks : [];
  const total = Number(summary.total_risks) || risks.length;

  // 统计区：未解锁只展示总风险数（符合“1 条高风险 + 总风险数”）
  els.summaryRow.innerHTML = '';
  if (unlocked) {
    const cells = [
      { cls: '', num: total, lbl: '全部风险' },
      { cls: 'high', num: summary.high || 0, lbl: '高风险' },
      { cls: 'medium', num: summary.medium || 0, lbl: '中风险' },
      { cls: 'low', num: summary.low || 0, lbl: '低风险' },
    ];
    for (const c of cells) els.summaryRow.appendChild(makeSummaryCell(c.cls, c.num, c.lbl));
  } else {
    els.summaryRow.appendChild(makeSummaryCell('', total, '总风险数'));
    els.summaryRow.appendChild(makeSummaryCell('', unlocked ? '已解锁' : '未解锁', '解锁状态'));
    els.summaryRow.style.gridTemplateColumns = '1fr 1fr';
  }
  if (unlocked) els.summaryRow.style.gridTemplateColumns = 'repeat(4, 1fr)';

  els.lockedBanner.hidden = unlocked;
  els.unlockBanner.hidden = !unlocked;
  els.mockRedeemHint.hidden = !(state.settings.mockMode && !unlocked);
  if (!unlocked) {
    els.inlineRedeemBox.hidden = true;
    els.redeemError.hidden = true;
    els.mockRedeemHint.hidden = state.settings.mockMode ? false : true;
  }

  els.riskList.innerHTML = '';
  if (unlocked) {
    if (!risks.length) {
      els.noRisks.hidden = false;
      return;
    }
    els.noRisks.hidden = true;
    for (const risk of risks) els.riskList.appendChild(buildRiskCard(risk));
    return;
  }

  // 未解锁：只展示 1 条完整风险（优先未锁定的高风险），其余显示锁定占位
  els.noRisks.hidden = true;
  const openRisks = risks.filter((r) => r && r.locked !== true && (r.quote || r.reason || r.fix));
  const primary = openRisks.find((r) => r.level === 'high') || openRisks[0] || null;
  if (primary) {
    els.riskList.appendChild(buildRiskCard(primary));
  }
  const shown = primary ? 1 : 0;
  const lockedCount = Math.max(0, total - shown);
  els.lockedTotal.textContent = String(lockedCount);
  for (let i = 0; i < lockedCount; i++) els.riskList.appendChild(buildLockedCard());
  if (total === 0) {
    els.noRisks.hidden = false;
  }
}

function makeSummaryCell(cls, num, lbl) {
  const cell = document.createElement('div');
  cell.className = `summary-cell ${cls}`.trim();
  const n = document.createElement('span');
  n.className = 'num';
  n.textContent = String(num);
  const l = document.createElement('span');
  l.className = 'lbl';
  l.textContent = lbl;
  cell.append(n, l);
  return cell;
}

const LEVEL_LABELS = { high: '高风险', medium: '中风险', low: '低风险' };

function buildRiskCard(risk) {
  const level = ['high', 'medium', 'low'].includes(risk.level) ? risk.level : 'low';
  const card = document.createElement('article');
  card.className = `risk level-${level}`;
  card.dataset.riskId = risk.id || '';

  const head = document.createElement('div');
  head.className = 'risk-head';
  const badge = document.createElement('span');
  badge.className = `badge ${level}`;
  badge.textContent = LEVEL_LABELS[level];
  const pageTag = document.createElement('span');
  pageTag.className = 'page-tag';
  pageTag.textContent = risk.page_no ? `第 ${risk.page_no} 页` : '页码未知';
  const title = document.createElement('div');
  title.className = 'risk-title';
  title.textContent = risk.title || '风险条款';
  head.append(badge, pageTag, title);

  card.appendChild(head);

  if (risk.quote) {
    const quote = document.createElement('div');
    quote.className = 'risk-quote';
    quote.textContent = `“${risk.quote}”`;
    card.appendChild(quote);
  }
  if (risk.reason) {
    const reason = document.createElement('div');
    reason.className = 'risk-section';
    const lab = document.createElement('span');
    lab.className = 'label';
    lab.textContent = '风险理由：';
    reason.append(lab, document.createTextNode(risk.reason));
    card.appendChild(reason);
  }
  if (risk.fix) {
    const fix = document.createElement('div');
    fix.className = 'risk-section risk-fix';
    const lab = document.createElement('span');
    lab.className = 'label';
    lab.textContent = '修改建议：';
    fix.append(lab, document.createTextNode(risk.fix));
    card.appendChild(fix);
  }
  if (risk.quote) {
    const hint = document.createElement('div');
    hint.className = 'risk-click-hint';
    hint.textContent = `点击定位到第 ${risk.page_no || '?'} 页原文`;
    card.appendChild(hint);
    card.addEventListener('click', () => focusRisk(risk));
  }
  return card;
}

function buildLockedCard() {
  const card = document.createElement('article');
  card.className = 'risk locked';
  const head = document.createElement('div');
  head.className = 'risk-head';
  const badge = document.createElement('span');
  badge.className = 'badge low';
  badge.textContent = '🔒 已锁定';
  const title = document.createElement('div');
  title.className = 'risk-title';
  title.textContent = '解锁后查看该条风险的摘录、理由与改法';
  head.append(badge, title);
  const body = document.createElement('div');
  body.className = 'locked-body';
  for (const w of ['', 'short', '']) {
    const line = document.createElement('div');
    line.className = `blur-line ${w}`.trim();
    body.appendChild(line);
  }
  card.append(head, body);
  return card;
}

// 向阅读页发送消息，按 quote 归一化匹配跳页高亮
async function focusRisk(risk) {
  const payload = { type: 'FOCUS_RISK', quote: risk.quote || '', page_no: risk.page_no || 0 };
  try {
    const res = await chrome.runtime.sendMessage(payload);
    if (!res || !res.ok) {
      // 阅读页未打开或无匹配时仍给出提示
      if (!res) showToast('请先打开扩展阅读页并加载合同');
    }
  } catch {
    showToast('请先打开扩展阅读页并加载合同');
  }
}

// ---------- 操作 ----------

async function submitCurrentDoc() {
  if (state.busy) return;
  const doc = state.doc;
  if (!doc || !Array.isArray(doc.blocks) || !doc.blocks.length) {
    showToast('还没有已提取的文档，请先在阅读页选择 PDF');
    return;
  }
  state.busy = true;
  els.submitDocBtn.disabled = true;
  try {
    const res = await createJobFromText({ blocks: doc.blocks, filename: doc.filename || '合同' });
    await setCurrentJobId(res.job_id);
    state.jobId = res.job_id;
    state.job = { id: res.job_id, status: res.status || 'queued' };
    await track('upload', { source: 'extension-panel', mock: state.settings.mockMode });
    showToast('已提交审查');
    await loadJob();
  } catch (err) {
    showToast(err.message || '提交失败');
    if (err.status === 401) els.pairError.hidden = true;
  } finally {
    state.busy = false;
    els.submitDocBtn.disabled = false;
    renderMain();
  }
}

async function handleDelete() {
  if (!state.jobId) return;
  const ok = window.confirm('确定删除本次审查任务？删除后报告与上传内容将不可恢复。');
  if (!ok) return;
  try {
    await deleteJob(state.jobId);
    stopPoll();
    await setCurrentJobId('');
    state.jobId = '';
    state.job = null;
    state.jobError = '';
    showToast('已删除本次审查');
    renderMain();
  } catch (err) {
    showToast(`删除失败：${err.message || err}`);
  }
}

async function handleRedeem() {
  const code = els.redeemInput.value.trim();
  els.redeemError.hidden = true;
  if (!code) {
    els.redeemError.textContent = '请输入兑换码';
    els.redeemError.hidden = false;
    return;
  }
  els.redeemBtn.disabled = true;
  try {
    await redeemJob(state.jobId, code);
    await track('pay', { job_id: state.jobId, channel: 'extension-redeem', mock: state.settings.mockMode });
    els.redeemInput.value = '';
    showToast('解锁成功');
    await loadJob();
  } catch (err) {
    els.redeemError.textContent = err.message || '兑换失败';
    els.redeemError.hidden = false;
  } finally {
    els.redeemBtn.disabled = false;
  }
}

// 构造 Web 链接：通过 URL fragment 传递 token / 自定义 API / Mock 开关，与 Web 共用登录态且不进入服务端日志。
function buildWebUrl(path) {
  const url = new URL(`${state.settings.webBase}${path}`);
  const parts = [];
  if (state.token) parts.push(`token=${encodeURIComponent(state.token)}`);
  if (state.settings.apiBase !== 'http://localhost:8000') {
    parts.push(`api=${encodeURIComponent(state.settings.apiBase)}`);
  }
  if (state.settings.mockMode) parts.push('mock=1');
  if (parts.length) url.hash = parts.join('&');
  return url.toString();
}

// 打开网页收银台并带上当前任务 ID。
async function openCheckout() {
  if (!state.jobId) return;
  const url = new URL(buildWebUrl('/checkout'));
  url.searchParams.set('job_id', state.jobId);
  // 匿名任务令牌只放在 fragment，避免进入服务端日志；Web 端接收后用于 X-Job-Token
  const jobToken = await getJobToken(state.jobId);
  if (jobToken) {
    const params = new URLSearchParams(url.hash.replace(/^#/, ''));
    params.set('job_id', state.jobId);
    params.set('job_token', jobToken);
    url.hash = params.toString();
  }
  await chrome.tabs.create({ url: url.toString() });
}

async function openReader() {
  const url = chrome.runtime.getURL('reader.html');
  // 优先聚焦已登记的阅读页标签（阅读页启动时写入 storage.session，避免申请 tabs 权限）。
  try {
    const stored = await chrome.storage.session.get(['cg_reader_tab']);
    if (stored.cg_reader_tab !== undefined) {
      const tab = await chrome.tabs.get(stored.cg_reader_tab);
      if (tab && tab.id !== undefined) {
        await chrome.tabs.update(tab.id, { active: true });
        if (tab.windowId !== undefined) {
          await chrome.windows.update(tab.windowId, { focused: true });
        }
        return;
      }
    }
  } catch (err) {
    // 标签不存在时直接新开
    console.info('[sidepanel] reopen reader tab', err);
  }
  await chrome.tabs.create({ url });
}

async function openWeb() {
  await chrome.tabs.create({ url: buildWebUrl('/upload') });
}

async function handleSaveSettings() {
  const apiBase = els.apiBaseInput.value.trim() || 'http://localhost:8000';
  const webBase = els.webBaseInput.value.trim() || 'http://localhost:5173';
  const mockMode = els.mockToggle.checked;
  await saveSettings({ apiBase, webBase, mockMode });
  state.settings = { apiBase: apiBase.replace(/\/+$/, ''), webBase: webBase.replace(/\/+$/, ''), mockMode };
  els.settingsMsg.textContent = '已保存';
  setTimeout(() => { els.settingsMsg.textContent = ''; }, 2000);
  showToast('设置已保存');
  if (state.jobId) loadJob();
}

// ---------- 绑定与初始化 ----------

els.settingsToggle.addEventListener('click', () => {
  els.settingsPanel.hidden = !els.settingsPanel.hidden;
});
els.saveSettingsBtn.addEventListener('click', handleSaveSettings);
els.pairBtn.addEventListener('click', handlePair);
els.pairCodeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') handlePair(); });
els.logoutBtn.addEventListener('click', handleLogout);
els.openWebBtn.addEventListener('click', openWeb);
els.openReaderBtn.addEventListener('click', openReader);
els.openReaderBtn2.addEventListener('click', openReader);
els.submitDocBtn.addEventListener('click', submitCurrentDoc);
els.refreshBtn.addEventListener('click', () => loadJob());
els.retryBtn.addEventListener('click', () => loadJob());
els.deleteBtn.addEventListener('click', handleDelete);
els.openCheckoutBtn.addEventListener('click', openCheckout);
els.inlineRedeemToggle.addEventListener('click', () => { els.inlineRedeemBox.hidden = !els.inlineRedeemBox.hidden; });
els.redeemBtn.addEventListener('click', handleRedeem);
els.redeemInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') handleRedeem(); });

// 阅读页更新当前任务/文档或登录态时自动刷新
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.cg_current_doc) {
    state.doc = changes.cg_current_doc.newValue || null;
    renderMain();
  }
  if (changes.cg_token) {
    state.token = changes.cg_token.newValue || '';
    renderAuth();
  }
  if (changes.cg_current_job) {
    const next = changes.cg_current_job.newValue || '';
    if (next !== state.jobId) {
      state.jobId = next;
      state.job = null;
      state.jobError = '';
      loadJob();
    }
  }
});

async function init() {
  state.settings = await getSettings();
  fillSettingsForm();
  const auth = await getAuth();
  state.token = auth.token;
  state.userId = auth.userId;
  state.doc = await getCurrentDoc();
  state.jobId = await getCurrentJobId();
  renderAuth();
  renderMain();
  if (state.jobId) loadJob();
}

init();
