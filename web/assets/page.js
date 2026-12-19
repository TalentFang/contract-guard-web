// 静态页面公共入口：初始化会话、挂载导航/免责声明并记录 web_open 事件。
import { initSession } from './session.js';
import { mountChrome } from './ui.js';
import { trackWebOpenOnce } from './analytics.js';
import { getCurrentJob } from './store.js';

initSession();
mountChrome(document.body.dataset.page || '');
trackWebOpenOnce();

// 首页展示上次审查任务的恢复入口（刷新/切页后仍可直接回到报告）。
const homeResume = document.getElementById('homeResume');
if (homeResume) {
  const cur = getCurrentJob();
  if (cur && cur.id && /^[A-Za-z0-9_-]{1,80}$/.test(cur.id)) {
    const link = document.getElementById('homeResumeLink');
    if (link) {
      link.href = `/report/${encodeURIComponent(cur.id)}`;
      link.textContent = cur.filename ? `继续查看上次审查报告：${cur.filename}` : '继续查看上次审查报告';
    }
    homeResume.hidden = false;
  }
}
