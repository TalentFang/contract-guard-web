// 零依赖静态服务器：支持 /upload、/report/{id}、/checkout、/privacy 路由与静态资源。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderConfigScript } from './config-inject.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';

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

const server = http.createServer((req, res) => {
  if (!req.url) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  // 1) 页面路由
  const template = routeTemplate(pathname);
  if (template) {
    sendFile(res, path.join(ROOT, template));
    return;
  }

  // 1.5) 运行时配置：/assets/config.js 注入部署环境变量 PAYMENT_QR_URL（仓库不保存真实收款码）
  if (pathname === '/assets/config.js') {
    fs.readFile(path.join(ROOT, 'assets/config.js'), 'utf8', (err, source) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME['.js'],
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : renderConfigScript(source, process.env));
    });
    return;
  }

  // 2) 静态资源（仅允许 web 根目录内且不在隐藏目录/服务端脚本）
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(ROOT, safePath);
  if (!filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (/[\\/](server\.mjs|package\.json)$/.test(filePath) || /[\\/]\./.test(filePath.slice(ROOT.length))) {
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
