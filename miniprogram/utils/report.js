// 报告视图转换（纯函数）：未解锁只展示 1 条完整风险，其余显示锁定占位
const LEVEL_RANK = { high: 0, medium: 1, low: 2 };

const LEVEL_LABEL = { high: '高风险', medium: '中风险', low: '低风险' };
const LEVEL_SHORT = { high: '高', medium: '中', low: '低' };

// 排序：高→中→低，同级别保持原顺序（稳定排序）
function sortRisks(risks) {
  return risks
    .map((r, index) => ({ r, index }))
    .sort((a, b) => {
      const ra = Object.prototype.hasOwnProperty.call(LEVEL_RANK, a.r.level) ? LEVEL_RANK[a.r.level] : 3;
      const rb = Object.prototype.hasOwnProperty.call(LEVEL_RANK, b.r.level) ? LEVEL_RANK[b.r.level] : 3;
      return ra === rb ? a.index - b.index : ra - rb;
    })
    .map(item => item.r);
}

// 判断一条风险是否有可展示的完整内容
function isFullRisk(risk) {
  if (!risk || risk.locked === true) return false;
  return Boolean(risk.quote || risk.reason || risk.fix || risk.title);
}

// 汇总兜底：后端缺 summary 时按 risks 计算
function normalizeSummary(summary, risks) {
  const base = summary && typeof summary === 'object' ? summary : {};
  const computed = { total_risks: risks.length, high: 0, medium: 0, low: 0 };
  for (const r of risks) {
    if (r && (r.level === 'high' || r.level === 'medium' || r.level === 'low')) computed[r.level] += 1;
  }
  const pick = key => {
    const v = Number(base[key]);
    return Number.isFinite(v) && v >= 0 ? v : computed[key];
  };
  const total = pick('total_risks');
  return {
    total_risks: Math.max(total, computed.total_risks),
    high: pick('high'),
    medium: pick('medium'),
    low: pick('low')
  };
}

// 将后端 report 转成页面可直接渲染的视图模型
function buildReportView(report) {
  const safeReport = report && typeof report === 'object' ? report : {};
  const risks = Array.isArray(safeReport.risks) ? safeReport.risks : [];
  const summary = normalizeSummary(safeReport.summary, risks);
  const unlocked = safeReport.unlocked === true;

  // 已解锁：展示全部完整风险
  if (unlocked) {
    const visible = sortRisks(risks).filter(r => r && typeof r === 'object');
    return { unlocked: true, summary, visible, lockedCount: 0 };
  }

  // 未解锁：最多展示 1 条完整内容（优先后端标记未锁定且有内容的条目）
  const fullCandidates = sortRisks(risks.filter(isFullRisk));
  const visible = fullCandidates.slice(0, 1);
  const risksLocked = risks.filter(r => r && r.locked === true).length;
  const hiddenFromRisks = Math.max(risks.length - visible.length, 0);
  const lockedCount = Math.max(summary.total_risks - visible.length, risksLocked, hiddenFromRisks);
  return { unlocked: false, summary, visible, lockedCount };
}

// 把风险条目转成带展示字段的对象
function decorateRisk(risk) {
  const level = risk && LEVEL_LABEL[risk.level] ? risk.level : 'low';
  const pageNo = risk && risk.page_no ? risk.page_no : '';
  return {
    id: risk && risk.id !== undefined ? risk.id : '',
    rule_id: (risk && risk.rule_id) || '',
    level,
    levelLabel: LEVEL_LABEL[level],
    levelShort: LEVEL_SHORT[level],
    levelClass: `level-${level}`,
    title: (risk && risk.title) || '风险项',
    quote: (risk && risk.quote) || '',
    reason: (risk && risk.reason) || '',
    fix: (risk && risk.fix) || '',
    pageText: pageNo ? `第 ${pageNo} 页` : '页码未提供'
  };
}

// 生成锁定占位列表（最多展示 maxPlaceholders 个占位卡片）
function buildLockPlaceholders(lockedCount, maxPlaceholders) {
  const count = Number(lockedCount) > 0 ? Number(lockedCount) : 0;
  const max = maxPlaceholders || 3;
  const shown = Math.min(count, max);
  const list = [];
  for (let i = 0; i < shown; i += 1) {
    list.push({ key: `lock_${i}`, index: i + 1, more: i === max - 1 && count > max, moreCount: count - max });
  }
  return list;
}

module.exports = {
  LEVEL_LABEL,
  LEVEL_SHORT,
  sortRisks,
  isFullRisk,
  normalizeSummary,
  buildReportView,
  decorateRisk,
  buildLockPlaceholders
};
