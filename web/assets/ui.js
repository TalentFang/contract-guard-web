// 公共页面框架：顶部固定免责声明、导航栏、Mock 开关与通用提示。
import { isMock, setMockMode, clearToken, getToken, isLocalStorageAvailable } from './session.js';

const NAV = [
  { key: 'upload', label: '上传审查', href: '/upload' },
  { key: 'privacy', label: '隐私政策', href: '/privacy' },
];

export function mountChrome(activeKey = '') {
  const host = document.getElementById('chrome');
  // 固定顶部免责声明
  const disclaimer = document.createElement('div');
  disclaimer.className = 'disclaimer';
  disclaimer.textContent = '辅助参考，不构成法律意见';

  const header = document.createElement('header');
  header.className = 'site-header';
  const inner = document.createElement('div');
  inner.className = 'header-inner';

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = '/upload';
  brand.textContent = '合同避坑审查';

  const nav = document.createElement('nav');
  nav.className = 'nav';
  for (const item of NAV) {
    const a = document.createElement('a');
    a.href = item.href;
    a.textContent = item.label;
    if (item.key === activeKey) a.className = 'active';
    nav.appendChild(a);
  }

  const right = document.createElement('div');
  right.className = 'header-right';

  const mockLabel = document.createElement('label');
  mockLabel.className = 'mock-toggle';
  mockLabel.title = '开启后使用内置演示数据，不请求后端';
  const mockCheck = document.createElement('input');
  mockCheck.type = 'checkbox';
  mockCheck.checked = isMock();
  const mockText = document.createElement('span');
  mockText.textContent = '演示模式';
  mockCheck.addEventListener('change', () => {
    setMockMode(mockCheck.checked);
    // 清理 URL 中的临时 mock 参数并刷新，使所有页面状态一致
    const url = new URL(location.href);
    url.searchParams.delete('mock');
    history.replaceState(null, '', url.pathname + url.search);
    location.reload();
  });
  mockLabel.append(mockCheck, mockText);
  right.appendChild(mockLabel);

  if (getToken()) {
    const logout = document.createElement('button');
    logout.type = 'button';
    logout.className = 'link-btn';
    logout.textContent = '退出登录';
    logout.addEventListener('click', () => {
      clearToken();
      location.reload();
    });
    right.appendChild(logout);
  }

  inner.append(brand, nav, right);
  header.appendChild(inner);
  host.append(disclaimer, header);

  // Mock 模式提示条
  if (isMock()) {
    const banner = document.createElement('div');
    banner.className = 'mock-banner';
    banner.textContent = '当前为演示模式（Mock）：使用本地示例数据，不请求后端。';
    host.appendChild(banner);
  }
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function showError(container, message) {
  if (!container) return;
  container.textContent = message || '操作失败';
  container.hidden = !message;
}

// 本地存储写入失败时展示明确提示（隐私模式/配额已满场景）。
export function showStorageWarning(container) {
  if (!container) return false;
  const unavailable = !isLocalStorageAvailable();
  container.textContent = unavailable
    ? '本地存储不可用（可能处于隐私模式或存储空间已满）：刷新或切换页面后历史记录与报告恢复可能丢失。'
    : '';
  container.hidden = !unavailable;
  return unavailable;
}

const LEVEL_LABELS = { high: '高风险', medium: '中风险', low: '低风险' };
export { LEVEL_LABELS };

// 构建一条风险卡片（公开给报告页复用）。
export function buildRiskCard(risk, { clickable = false, onLocate } = {}) {
  const level = ['high', 'medium', 'low'].includes(risk.level) ? risk.level : 'low';
  const card = el('article', `risk level-${level}`);
  const head = el('div', 'risk-head');
  head.append(
    el('span', `badge ${level}`, LEVEL_LABELS[level]),
    el('span', 'page-tag', risk.page_no ? `第 ${risk.page_no} 页` : '页码未知'),
  );
  const title = el('div', 'risk-title', risk.title || '风险条款');
  head.appendChild(title);
  card.appendChild(head);

  if (risk.quote) card.appendChild(el('div', 'risk-quote', `“${risk.quote}”`));

  if (risk.reason) {
    const reason = el('div', 'risk-section');
    reason.append(el('span', 'label', '风险理由：'), document.createTextNode(risk.reason));
    card.appendChild(reason);
  }
  if (risk.fix) {
    const fix = el('div', 'risk-section risk-fix');
    fix.append(el('span', 'label', '修改建议：'), document.createTextNode(risk.fix));
    card.appendChild(fix);
  }
  if (clickable && onLocate) {
    card.classList.add('clickable');
    const hint = el('div', 'risk-click-hint', '在扩展阅读页中打开可点击定位原文');
    card.appendChild(hint);
    card.addEventListener('click', () => onLocate(risk));
  }
  return card;
}

// 构建锁定占位卡片
export function buildLockedCard() {
  const card = el('article', 'risk locked');
  const head = el('div', 'risk-head');
  head.append(el('span', 'badge low', '🔒 已锁定'), el('div', 'risk-title', '解锁后查看该条风险的摘录、理由与改法'));
  const body = el('div', 'locked-body');
  for (const w of ['', 'short', '']) body.appendChild(el('div', `blur-line ${w}`.trim()));
  card.append(head, body);
  return card;
}
