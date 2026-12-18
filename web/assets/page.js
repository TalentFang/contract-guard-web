// 静态页面公共入口：初始化会话、挂载导航/免责声明并记录 web_open 事件。
import { initSession } from './session.js';
import { mountChrome } from './ui.js';
import { trackWebOpenOnce } from './analytics.js';

initSession();
mountChrome(document.body.dataset.page || '');
trackWebOpenOnce();
