// Web 内置 Mock 后端：本地模拟上传、报告（锁定/解锁）、配对码与兑换码，便于无后端演示。
import { LS } from './session.js';

const RULES = [
  { rule_id: 'mock-liquidated-damages', level: 'high', keywords: ['违约金'], title: '违约金条款偏高',
    reason: '违约金金额或计算方式可能明显高于实际损失，责任上限与触发条件不清晰。',
    fix: '建议将违约金限定为实际损失的合理比例，并明确适用情形与上限。' },
  { rule_id: 'mock-unilateral-termination', level: 'high', keywords: ['单方解除', '单方面解除', '随时解除', '有权解除'], title: '单方解除权不对等',
    reason: '一方可在较宽条件下单方解除合同，可能使另一方承担已投入成本与预期损失。',
    fix: '建议增加解除条件与提前通知期限，并约定解除后的费用结算方式。' },
  { rule_id: 'mock-auto-renewal', level: 'high', keywords: ['自动续约', '自动续期', '自动延长'], title: '自动续约条款',
    reason: '合同到期后可能自动续期，未及时提出异议会被动延长合作期限。',
    fix: '建议明确续约需双方书面确认，或设置明确的提前异议窗口与提醒方式。' },
  { rule_id: 'mock-broad-disclaimer', level: 'medium', keywords: ['概不负责', '免除责任', '不承担任何责任', '免责'], title: '免责范围过宽',
    reason: '笼统免除一方责任可能排除对方主要权利，责任边界不够均衡。',
    fix: '建议限缩免责情形，保留因故意或重大过失造成损失的责任。' },
  { rule_id: 'mock-jurisdiction', level: 'medium', keywords: ['管辖', '仲裁'], title: '争议解决条款需确认',
    reason: '争议管辖地或仲裁机构可能远离己方所在地，增加维权成本。',
    fix: '建议优先选择己方所在地法院或明确、可执行的仲裁机构。' },
  { rule_id: 'mock-deposit', level: 'medium', keywords: ['不予退还', '不退', '定金'], title: '定金/费用退还限制',
    reason: '已付款项在多种情形下不予退还，可能加重付款方风险。',
    fix: '建议按履行进度约定退款比例，并区分双方违约情形分别处理。' },
  { rule_id: 'mock-force-majeure', level: 'low', keywords: ['不可抗力'], title: '不可抗力条款',
    reason: '不可抗力定义与通知、证明义务不够明确，可能引发争议。',
    fix: '建议补充通知时限、证明文件要求及合同顺延或解除规则。' },
  { rule_id: 'mock-notice', level: 'low', keywords: ['书面通知', '通知方式'], title: '通知与送达条款',
    reason: '通知方式与送达生效时点约定不完整，可能影响权利行使。',
    fix: '建议列明有效通知方式、收件信息及视为送达的时间。' },
];

// Web 上传图片/扫描 PDF 时 Mock 无法解析，用示例条款生成演示报告。
const SAMPLE_FILE_BLOCKS = [
  { page_no: 1, text: '甲方应于合同签订后支付服务费用。若甲方逾期付款，应按合同总额的百分之三十支付违约金。' },
  { page_no: 2, text: '本合同到期后自动续期一年。甲方有权随时单方解除本合同，乙方概不负责由此造成的损失。' },
  { page_no: 3, text: '因不可抗力导致不能履行的，双方应书面通知对方；因本合同产生的争议由合同签订地法院管辖。' },
];

function loadState() {
  try {
    const raw = localStorage.getItem(LS.mockState);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && typeof s === 'object') {
        s.jobs = s.jobs || {};
        s.seq = s.seq || 0;
        return s;
      }
    }
  } catch { /* 状态损坏时重建 */ }
  return { jobs: {}, pairCodes: {}, seq: 0 };
}

function saveState(state) {
  try { localStorage.setItem(LS.mockState, JSON.stringify(state)); } catch { /* ignore */ }
}

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

// 生成 128bit 配对码（token_urlsafe(16) 形态，22 字符 base64url），与后端契约保持一致。
function randomPairingCode() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomAccessToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function extractQuote(text, keyword) {
  const idx = text.indexOf(keyword);
  if (idx < 0) return '';
  const stop = /[。！？；\n]/;
  let start = idx;
  while (start > 0 && idx - start < 80 && !stop.test(text[start - 1])) start--;
  let end = idx + keyword.length;
  while (end < text.length && end - idx < 120 && !stop.test(text[end])) end++;
  if (end < text.length && stop.test(text[end])) end++;
  return text.slice(start, end).trim();
}

function buildRiskList(blocks) {
  const risks = [];
  const seen = new Set();
  for (const rule of RULES) {
    let matched = null;
    for (let i = 0; i < blocks.length && !matched; i++) {
      const text = String(blocks[i].text || '');
      for (const kw of rule.keywords) {
        if (text.includes(kw)) {
          matched = { text, kw, page_no: Number(blocks[i].page_no) || i + 1 };
          break;
        }
      }
    }
    if (!matched) continue;
    const quote = extractQuote(matched.text, matched.kw);
    if (!quote || seen.has(quote)) continue;
    seen.add(quote);
    risks.push({
      id: `${rule.rule_id}-${risks.length + 1}`,
      rule_id: rule.rule_id,
      level: rule.level,
      title: rule.title,
      quote,
      page_no: matched.page_no,
      reason: rule.reason,
      fix: rule.fix,
    });
  }
  const order = { high: 0, medium: 1, low: 2 };
  risks.sort((a, b) => order[a.level] - order[b.level]);
  return risks;
}

function summarize(risks) {
  return {
    total_risks: risks.length,
    high: risks.filter((r) => r.level === 'high').length,
    medium: risks.filter((r) => r.level === 'medium').length,
    low: risks.filter((r) => r.level === 'low').length,
  };
}

function buildReport(job) {
  const all = job.risks || [];
  const summary = summarize(all);
  if (job.unlocked) {
    return { summary, unlocked: true, risks: all.map((r) => ({ ...r, locked: false })) };
  }
  const fullIndex = Math.max(0, all.findIndex((r) => r.level === 'high'));
  const risks = all.length
    ? all.map((r, i) => (i === fullIndex
      ? { ...r, locked: false }
      : { ...r, title: '', quote: '', reason: '', fix: '', locked: true }))
    : [];
  return { summary, unlocked: false, risks };
}

export async function mockHandle(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const state = loadState();
  const now = Date.now();

  if (path === '/api/v1/health') return { ok: true };

  if (path === '/api/v1/auth/pair-code' && method === 'POST') {
    const code = randomPairingCode();
    const token = `mock-token-${Math.random().toString(36).slice(2, 12)}`;
    const userId = 'mock-user';
    state.pairCodes = state.pairCodes || {};
    state.pairCodes[code] = { expiresAt: now + 10 * 60 * 1000, token, userId };
    saveState(state);
    return { code, expires_at: new Date(now + 10 * 60 * 1000).toISOString(), token, user_id: userId };
  }

  if (path === '/api/v1/auth/pair' && method === 'POST') {
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
    const code = String(body.code || '').trim();
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) fail(400, '配对码格式不正确');
    const entry = state.pairCodes && state.pairCodes[code];
    const expiresAt = entry && typeof entry === 'object' ? entry.expiresAt : entry;
    if (!entry || !expiresAt || expiresAt < now) fail(400, '配对码无效或已过期');
    return {
      token: (typeof entry === 'object' && entry.token) || `mock-token-${Math.random().toString(36).slice(2, 12)}`,
      user_id: (typeof entry === 'object' && entry.userId) || 'mock-user',
    };
  }

  if (path === '/api/v1/jobs' && method === 'POST') {
    let blocks = SAMPLE_FILE_BLOCKS;
    let filename = '演示合同扫描件.pdf';
    let uploadedFile = null;
    if (options.body instanceof FormData) {
      uploadedFile = options.body.get('file');
      if (uploadedFile && uploadedFile.name) filename = uploadedFile.name;
      const textPayload = options.body.get('text_payload');
      if (typeof textPayload === 'string') {
        try {
          const payload = JSON.parse(textPayload);
          if (payload && Array.isArray(payload.blocks)) {
            blocks = payload.blocks;
            if (payload.filename) filename = payload.filename;
          }
        } catch { /* 忽略非法载荷，回退示例数据 */ }
      }
    }
    state.seq += 1;
    const id = `mock_${now.toString(36)}_${state.seq}`;
    const accessToken = randomAccessToken();
    state.jobs[id] = {
      id,
      filename,
      status: 'reviewing',
      createdAt: now,
      unlocked: false,
      risks: buildRiskList(blocks),
      fileSize: uploadedFile && uploadedFile.size ? uploadedFile.size : 0,
      accessToken,
    };
    saveState(state);
    return { job_id: id, status: 'queued', access_token: accessToken };
  }

  const jobMatch = path.match(/^\/api\/v1\/jobs\/([^/]+)$/);
  if (jobMatch) {
    const job = state.jobs[jobMatch[1]];
    if (!job) fail(404, '任务不存在或已删除');
    if (method === 'DELETE') {
      delete state.jobs[job.id];
      saveState(state);
      return { deleted: true };
    }
    if (method === 'GET') {
      // 附带文件名/创建时间，便于前端历史记录与报告页恢复展示
      const base = { id: job.id, filename: job.filename, created_at: job.createdAt };
      if (now - job.createdAt < 600) return { ...base, status: 'reviewing' };
      return { ...base, status: 'done', report: buildReport(job) };
    }
  }

  const redeemMatch = path.match(/^\/api\/v1\/jobs\/([^/]+)\/redeem$/);
  if (redeemMatch && method === 'POST') {
    const job = state.jobs[redeemMatch[1]];
    if (!job) fail(404, '任务不存在或已删除');
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
    const code = String(body.code || '').trim().toUpperCase();
    // 兑换码统一以 CG- 开头，与 8 位十六进制配对码区分。
    const valid = code === 'CG-MOCK' || /^CG-[A-Z0-9-]{4,}$/.test(code);
    if (!valid) fail(400, '兑换码无效或已被使用');
    job.unlocked = true;
    saveState(state);
    return { unlocked: true };
  }

  fail(404, `Mock 未实现该接口: ${method} ${path}`);
}
