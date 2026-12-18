// 本地 Mock 数据（无后端演示）：基于 storage 模拟 job 生命周期与报告
const storage = require('./storage.js');

const JOBS_KEY = 'cg_mock_jobs';
// Mock 任务状态推进时间点（毫秒，相对创建时间）
const PHASE = { parsing: 1000, reviewing: 2500, done: 4000 };

// 内置示例风险清单（4 条：高 2 / 中 1 / 低 1）
function mockRisks() {
  return [
    {
      id: 'r1',
      rule_id: 'auto_renew',
      level: 'high',
      title: '自动续期与单方扣款',
      quote: '服务期满后自动续期一年，甲方无需另行通知即可从乙方账户直接扣划年费。',
      page_no: 2,
      reason: '续期无需通知且可直接扣款，可能在你不知情时产生下一周期费用，且缺少关闭自动续期的途径。',
      fix: '改为「到期前 30 日书面通知是否续期，经双方书面确认后另行签署续约协议」，删除直接扣款授权，并明确可随时关闭自动续期。'
    },
    {
      id: 'r2',
      rule_id: 'early_termination_penalty',
      level: 'high',
      title: '提前解除违约金过高',
      quote: '乙方提前解除本合同的，应支付合同总金额 30% 的违约金，且已支付费用不予退还。',
      page_no: 3,
      reason: '违约金比例偏高且叠加不退费，解除成本可能明显超过对方实际损失，存在被认定顯失公平的风险。',
      fix: '建议将违约金调整为已发生服务对应的合理费用，或约定上限（如不超过剩余服务费的 10%），并保留因对方违约而解除的免责情形。'
    },
    {
      id: 'r3',
      rule_id: 'jurisdiction',
      level: 'medium',
      title: '争议管辖地偏向对方',
      quote: '因本合同产生的一切争议，均由甲方所在地有管辖权的人民法院管辖。',
      page_no: 4,
      reason: '约定由对方所在地法院管辖，会显著增加你的维权成本与差旅支出。',
      fix: '争取改为「被告住所地或合同履行地人民法院管辖」，或至少约定你所在地有管辖权的法院。'
    },
    {
      id: 'r4',
      rule_id: 'notice',
      level: 'low',
      title: '通知送达方式不明确',
      quote: '双方可通过电话或口头方式发出通知，通知发出即视为送达。',
      page_no: 5,
      reason: '口头通知难以留痕，发生争议时无法证明对方是否收到重要通知（如解除、催告）。',
      fix: '建议约定以书面/电子邮件/短信等可留痕方式送达，并写明双方联系邮箱与手机号，明确送达生效时间。'
    }
  ];
}

function buildSummary(allRisks) {
  const risks = allRisks || mockRisks();
  const summary = { total_risks: risks.length, high: 0, medium: 0, low: 0 };
  risks.forEach(r => {
    if (r.level === 'high' || r.level === 'medium' || r.level === 'low') summary[r.level] += 1;
  });
  return summary;
}

// 生成报告：未解锁只保留 1 条高风险完整内容，其余 locked:true 且敏感字段置空
function buildReport(redeemed, allRisks) {
  const risks = allRisks || mockRisks();
  const summary = buildSummary(risks);
  if (redeemed) {
    return { summary, unlocked: true, risks: risks.map(r => Object.assign({}, r)) };
  }
  let fullShown = false;
  const gated = risks.map(r => {
    if (!fullShown && r.level === 'high') {
      fullShown = true;
      return Object.assign({}, r);
    }
    return {
      id: r.id,
      rule_id: r.rule_id,
      level: r.level,
      title: '',
      quote: '',
      page_no: null,
      reason: '',
      fix: '',
      locked: true
    };
  });
  return { summary, unlocked: false, risks: gated };
}

function loadJobs() {
  const jobs = storage.get(JOBS_KEY, {});
  return jobs && typeof jobs === 'object' ? jobs : {};
}

function saveJobs(jobs) {
  storage.set(JOBS_KEY, jobs);
}

// 根据创建时间推算当前状态
function computeStatus(job, now) {
  if (job && job.forceFailed) return 'failed';
  const elapsed = (now || Date.now()) - (job && job.created_at ? job.created_at : 0);
  if (elapsed >= PHASE.done) return 'done';
  if (elapsed >= PHASE.reviewing) return 'reviewing';
  if (elapsed >= PHASE.parsing) return 'parsing';
  return 'queued';
}

function mockLogin() {
  return { token: 'mock_token_demo', user_id: 'mock_user_demo' };
}

function createJob(files) {
  const now = Date.now();
  const jobs = loadJobs();
  const id = 'mock_' + now.toString(36) + Math.random().toString(36).slice(2, 6);
  jobs[id] = {
    id,
    created_at: now,
    files: (files || []).map(f => ({ name: f.name || 'file', path: f.path || '' })),
    redeemed: false
  };
  saveJobs(jobs);
  return { job_id: id, status: 'queued' };
}

function getJob(jobId, now) {
  const jobs = loadJobs();
  const job = jobs[jobId];
  if (!job) throw new Error('任务不存在或已删除');
  const status = computeStatus(job, now);
  if (status === 'done') {
    return { id: jobId, status, report: buildReport(!!job.redeemed) };
  }
  if (status === 'failed') {
    return { id: jobId, status, error: '演示任务失败，请重新上传' };
  }
  return { id: jobId, status };
}

function redeemJob(jobId, code) {
  const trimmed = String(code || '').trim();
  if (!trimmed) throw new Error('请输入兑换码');
  const jobs = loadJobs();
  const job = jobs[jobId];
  if (!job) throw new Error('任务不存在或已删除');
  job.redeemed = true;
  saveJobs(jobs);
  return { unlocked: true };
}

function deleteJob(jobId) {
  const jobs = loadJobs();
  delete jobs[jobId];
  saveJobs(jobs);
  return { deleted: true };
}

module.exports = {
  mockRisks,
  buildSummary,
  buildReport,
  computeStatus,
  mockLogin,
  createJob,
  getJob,
  redeemJob,
  deleteJob,
  PHASE,
  JOBS_KEY
};
