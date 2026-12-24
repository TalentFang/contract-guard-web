// 零依赖静态服务器：动态生成 /assets/config.js，提供 /healthz、页面路由、私有收款码单文件服务与静态资源。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';
const DEFAULT_API_BASE = ''; // 空串表示同源（前端 session.js 会回退到当前页面 origin）
const PLACEHOLDER_QR_URL = '/assets/payment-qr.svg';
const DEFAULT_LAUNCH_PRICE_CNY = '9.9';

// 基础安全响应头（独立运行时也生效；HSTS 只在 HTTPS 由 Caddy 下发）
const SECURITY_HEADERS = {
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function applySecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

// 页面路由 → 模板 HTML 文件
function routeTemplate(pathname) {
  if (pathname === '/' || pathname === '/index.html') return 'index.html';
  if (pathname === '/upload' || pathname === '/upload/') return 'upload.html';
  if (pathname === '/checkout' || pathname === '/checkout/') return 'checkout.html';
  if (pathname === '/privacy' || pathname === '/privacy/') return 'privacy.html';
  if (/^\/report\/[A-Za-z0-9_-]{1,80}\/?$/.test(pathname)) return 'report.html';
  if (pathname === '/report' || pathname === '/report/') return 'report.html';
  return null;
}

function parseBool(value) {
  if (typeof value !== 'string') return false;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

// 仅接受站内相对路径（/ 开头、无协议/查询/穿越），避免把环境变量当成任意文件映射
function isSafeRelativeUrl(value) {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return false;
  if (value.includes('%') || /[\\?#\0]/.test(value)) return false;
  if (value.split('/').some((seg) => seg === '..' || seg === '.')) return false;
  return true;
}

const RESERVED_PRIVATE_QR_URLS = new Set(['/assets/config.js', '/assets/payment-qr.svg', '/healthz']);

function privateQrFile() {
  const file = (process.env.PAYMENT_QR_FILE || '').trim();
  const url = (process.env.PAYMENT_QR_URL || '').trim();
  if (!file || !isSafeRelativeUrl(url)) return null;
  if (RESERVED_PRIVATE_QR_URLS.has(url) || routeTemplate(url)) return null;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0) return null;
    // 容器内以非 root 运行：不可读时回退占位图，避免下发死链
    fs.accessSync(file, fs.constants.R_OK);
    return { file, url };
  } catch {
    return null;
  }
}

function resolvePaymentQrUrl() {
  const url = (process.env.PAYMENT_QR_URL || '').trim();
  // 显式外部图片地址：原样下发（不由本服务代理）
  if (url && /^https?:\/\//i.test(url)) return url;
  if (url && isSafeRelativeUrl(url) && privateQrFile()) return url;
  // 未配置私有文件、文件不存在/为空，或路径非法：统一回退占位图
  return PLACEHOLDER_QR_URL;
}

function resolveLaunchPriceCny() {
  const raw = (process.env.LAUNCH_PRICE_CNY || '').trim();
  // 仅接受正数金额（最多 4 位整数、2 位小数）；09.9/9.90 等规范化，非法值/空值回退默认首发价
  if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(raw)) return DEFAULT_LAUNCH_PRICE_CNY;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_LAUNCH_PRICE_CNY;
  return String(value);
}

function getWebConfig() {
  return {
    API_BASE: process.env.API_BASE ?? DEFAULT_API_BASE,
    PAYMENT_QR_URL: resolvePaymentQrUrl(),
    ANALYTICS_ENDPOINT: process.env.ANALYTICS_ENDPOINT || '',
    LAUNCH_PRICE_CNY: resolveLaunchPriceCny(),
    MOCK_DEFAULT: parseBool(process.env.MOCK_DEFAULT),
  };
}

function configScript() {
  // 转义 < > & 与行分隔符，防止配置值中出现 </script> 截断脚本
  const json = JSON.stringify(getWebConfig())
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `window.CG_CONFIG = ${json};\n`;
}

function sendFile(res, filePath, status = 200) {
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(status, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'no-cache, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(text);
}

const server = http.createServer((req, res) => {
  applySecurityHeaders(res);
  if (!req.url) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  // 拒绝百分号编码、反斜杠与点段路径（. / ..）：只接受规范化后的明文路径
  const rawPath = req.url.split(/[?#]/, 1)[0];
  if (
    rawPath.includes('%') ||
    rawPath.includes('\\') ||
    rawPath.includes('\0') ||
    rawPath.split('/').some((seg) => seg === '.' || seg === '..')
  ) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  let pathname;
  try {
    pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (pathname.includes('\0')) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  // 0) 容器健康检查
  if (pathname === '/healthz') {
    sendJson(res, 200, { ok: true });
    return;
  }

  // 1) 动态配置：禁止静态 config.js 泄露仓库内置配置
  if (pathname === '/assets/config.js') {
    sendText(res, 200, configScript(), 'text/javascript; charset=utf-8', { 'Cache-Control': 'no-store' });
    return;
  }

  // 2) 私有收款码：仅精确匹配配置的单个 URL，且只读取 PAYMENT_QR_FILE 单文件
  const privateQr = privateQrFile();
  if (privateQr && pathname === privateQr.url) {
    fs.readFile(privateQr.file, (err, buf) => {
      if (err) {
        sendText(res, 404, 'Not Found');
        return;
      }
      const ext = path.extname(privateQr.file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(buf);
    });
    return;
  }

  // 3) 页面路由
  const template = routeTemplate(pathname);
  if (template) {
    sendFile(res, path.join(ROOT, template));
    return;
  }

  // 4) 静态资源（仅允许 web 根目录内且不在隐藏目录/服务端脚本/私有文件）
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(ROOT, safePath);
  if (!filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  const relPath = path.relative(ROOT, filePath).split(path.sep).join('/');
  if (
    /^(tests|\.git)(\/|$)/.test(relPath) ||
    /(^|\/)(server\.mjs|package\.json|config\.js|payment-qr\.jpg|Dockerfile|\.dockerignore)$/i.test(relPath) ||
    /(^|\/)\./.test(relPath)
  ) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    sendFile(res, filePath);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`合同避坑审查 Web 已启动: http://localhost:${PORT}`);
  console.log(`  - 上传:   http://localhost:${PORT}/upload?mock=1 （mock=1 使用内置演示数据）`);
  console.log(`  - 隐私政策: http://localhost:${PORT}/privacy`);
});
