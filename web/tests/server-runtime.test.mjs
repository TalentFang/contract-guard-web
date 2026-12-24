// 部署层运行时测试：真实启动 web/server.mjs，验证动态 config.js、/healthz、深链路由、私有收款码与安全拦截。
// 零依赖，直接运行：node web/tests/server-runtime.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(WEB_ROOT, 'server.mjs');
const CLEAR_ENV_KEYS = [
  'API_BASE',
  'PAYMENT_QR_URL',
  'PAYMENT_QR_FILE',
  'ANALYTICS_ENDPOINT',
  'LAUNCH_PRICE_CNY',
  'MOCK_DEFAULT',
  'HOST',
  'PORT',
];

let passed = 0;
let failed = 0;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function request(port, pathName, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathName, method, headers: { Host: '127.0.0.1' } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, buf, text: buf.toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function waitForHealth(port, child, logs) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server.mjs 提前退出 (${child.exitCode}): ${logs.join('')}`);
    }
    try {
      const res = await request(port, '/healthz');
      if (res.status === 200) return;
    } catch {
      // 尚未监听
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`server.mjs 未在 8s 内就绪: ${logs.join('')}`);
}

async function startServer(envOverrides = {}) {
  const port = await getFreePort();
  const env = { ...process.env };
  for (const key of CLEAR_ENV_KEYS) delete env[key];
  env.HOST = '127.0.0.1';
  env.PORT = String(port);
  for (const [key, value] of Object.entries(envOverrides)) env[key] = value;
  const child = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = [];
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  try {
    await waitForHealth(port, child, logs);
  } catch (err) {
    child.kill('SIGKILL');
    throw err;
  }
  return {
    port,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    },
  };
}

function parseConfigScript(text) {
  assert.match(text, /^window\.CG_CONFIG = /, 'config.js 应以 window.CG_CONFIG 开头');
  const jsonText = text.slice(text.indexOf('=') + 1, text.lastIndexOf(';')).trim();
  return JSON.parse(jsonText);
}

function assertSecurityHeaders(headers, label = '') {
  const expected = {
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  };
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(headers[name], value, `${label} 响应头 ${name} 应为 ${value}`);
  }
  assert.equal(
    headers['strict-transport-security'],
    undefined,
    `${label} 独立 HTTP 运行时不应自行下发 HSTS（由 HTTPS 层 Caddy 下发）`,
  );
}

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n    ') : err}`);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-web-runtime-'));
const privateQrFile = path.join(tmpDir, 'private-payment-qr.jpg');
const privateQrBytes = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from('private-qr-test-payload-9f3a'),
  Buffer.from([0xff, 0xd9]),
]);
fs.writeFileSync(privateQrFile, privateQrBytes);

console.log('Web 部署层运行时测试开始');

await test('配置了私有收款码：config.js 字段正确、no-store、私有路径返回临时文件、占位图可用', async () => {
  const srv = await startServer({
    API_BASE: 'https://example.test',
    PAYMENT_QR_URL: '/assets/payment-qr.jpg',
    PAYMENT_QR_FILE: privateQrFile,
    ANALYTICS_ENDPOINT: 'https://analytics.example.test/collect',
    LAUNCH_PRICE_CNY: '19.9',
    MOCK_DEFAULT: 'true',
  });
  try {
    const cfgRes = await request(srv.port, '/assets/config.js');
    assert.equal(cfgRes.status, 200);
    assert.match(cfgRes.headers['content-type'], /javascript/);
    assert.equal(cfgRes.headers['cache-control'], 'no-store');
    assertSecurityHeaders(cfgRes.headers, 'config.js');
    const cfg = parseConfigScript(cfgRes.text);
    assert.deepEqual(cfg, {
      API_BASE: 'https://example.test',
      PAYMENT_QR_URL: '/assets/payment-qr.jpg',
      ANALYTICS_ENDPOINT: 'https://analytics.example.test/collect',
      LAUNCH_PRICE_CNY: '19.9',
      MOCK_DEFAULT: true,
    });

    const qrRes = await request(srv.port, '/assets/payment-qr.jpg');
    assert.equal(qrRes.status, 200);
    assert.equal(qrRes.headers['content-type'], 'image/jpeg');
    assert.equal(qrRes.headers['cache-control'], 'no-store');
    assert.deepEqual(qrRes.buf, privateQrBytes);
    assertSecurityHeaders(qrRes.headers, '私有收款码');

    const svgRes = await request(srv.port, '/assets/payment-qr.svg');
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers['content-type'], /image\/svg\+xml/);
    assert.match(svgRes.text, /<svg/);
    assertSecurityHeaders(svgRes.headers, '占位图');

    for (const bad of ['/assets/payment-qr.png', '/assets/other.jpg', '/private/payment-qr.jpg']) {
      const r = await request(srv.port, bad);
      assert.equal(r.status, 404, `${bad} 应 404`);
      assertSecurityHeaders(r.headers, `${bad} 404`);
    }
  } finally {
    await srv.stop();
  }
});

await test('页面深链与 healthz：/, /upload, /report/{id}, /checkout, /privacy 均为 200', async () => {
  const srv = await startServer();
  try {
    const cases = [
      ['/', '合同避坑审查'],
      ['/upload', '上传合同'],
      ['/report/abc_123-XYZ', '合同审查报告'],
      ['/report/testid', '合同审查报告'],
      ['/checkout', '解锁完整报告'],
      ['/privacy', '隐私政策'],
    ];
    for (const [urlPath, marker] of cases) {
      const res = await request(srv.port, urlPath);
      assert.equal(res.status, 200, `${urlPath} 应 200`);
      assert.match(res.headers['content-type'], /text\/html/);
      assertSecurityHeaders(res.headers, urlPath);
      assert.ok(res.text.includes(marker), `${urlPath} 应包含「${marker}」`);
    }

    const health = await request(srv.port, '/healthz');
    assert.equal(health.status, 200);
    assert.match(health.headers['content-type'], /application\/json/);
    assert.equal(health.headers['cache-control'], 'no-store');
    assertSecurityHeaders(health.headers, '/healthz');
    assert.deepEqual(JSON.parse(health.text), { ok: true });

    const css = await request(srv.port, '/assets/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers['content-type'], /text\/css/);
    assertSecurityHeaders(css.headers, '/assets/styles.css');
  } finally {
    await srv.stop();
  }
});

await test('默认环境：config.js 回退占位图，仓库 payment-qr.jpg 不公开（404）', async () => {
  const srv = await startServer();
  try {
    const cfgRes = await request(srv.port, '/assets/config.js');
    assert.equal(cfgRes.status, 200);
    const cfg = parseConfigScript(cfgRes.text);
    assert.equal(cfg.API_BASE, '');
    assert.equal(cfg.PAYMENT_QR_URL, '/assets/payment-qr.svg');
    assert.equal(cfg.ANALYTICS_ENDPOINT, '');
    assert.equal(cfg.LAUNCH_PRICE_CNY, '9.9');
    assert.equal(cfg.MOCK_DEFAULT, false);

    const repoQr = await request(srv.port, '/assets/payment-qr.jpg');
    assert.equal(repoQr.status, 404, '未配置私有文件时仓库 payment-qr.jpg 必须 404');

    const svgRes = await request(srv.port, '/assets/payment-qr.svg');
    assert.equal(svgRes.status, 200);
  } finally {
    await srv.stop();
  }
});

await test('LAUNCH_PRICE_CNY：默认 9.9、合法值可覆盖、非法值回退默认', async () => {
  const defaultSrv = await startServer();
  try {
    const cfg = parseConfigScript((await request(defaultSrv.port, '/assets/config.js')).text);
    assert.equal(cfg.LAUNCH_PRICE_CNY, '9.9');
  } finally {
    await defaultSrv.stop();
  }
  const priceCases = [
    ['12.5', '12.5'],
    ['09.9', '9.9'],
    ['9.90', '9.9'],
    ['009.90', '9.9'],
    ['12.50', '12.5'],
    ['0.50', '0.5'],
    ['0', '9.9'],
    ['abc', '9.9'],
    ['-1', '9.9'],
    ['9.999', '9.9'],
    ['10000', '9.9'],
    ['', '9.9'],
  ];
  for (const [value, expected] of priceCases) {
    const srv = await startServer({ LAUNCH_PRICE_CNY: value });
    try {
      const cfg = parseConfigScript((await request(srv.port, '/assets/config.js')).text);
      assert.equal(cfg.LAUNCH_PRICE_CNY, expected, `LAUNCH_PRICE_CNY=${JSON.stringify(value)} 应解析为 ${expected}`);
    } finally {
      await srv.stop();
    }
  }
});

await test('私有文件不存在或为空：config.js 回退占位 URL，私有路径 404', async () => {
  const emptyFile = path.join(tmpDir, 'empty.jpg');
  fs.writeFileSync(emptyFile, '');
  for (const filePath of [path.join(tmpDir, 'missing.jpg'), emptyFile]) {
    const srv = await startServer({
      PAYMENT_QR_URL: '/assets/payment-qr.jpg',
      PAYMENT_QR_FILE: filePath,
    });
    try {
      const cfgRes = await request(srv.port, '/assets/config.js');
      const cfg = parseConfigScript(cfgRes.text);
      assert.equal(cfg.PAYMENT_QR_URL, '/assets/payment-qr.svg');
      const qrRes = await request(srv.port, '/assets/payment-qr.jpg');
      assert.equal(qrRes.status, 404);
    } finally {
      await srv.stop();
    }
  }
});

await test('私有文件不可读（chmod 000）：config.js 回退占位图，私有路径 404', async () => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    console.log('  - 跳过：root 运行无法验证不可读回退');
    return;
  }
  const unreadable = path.join(tmpDir, 'unreadable.jpg');
  fs.writeFileSync(unreadable, privateQrBytes);
  fs.chmodSync(unreadable, 0o000);
  const srv = await startServer({
    PAYMENT_QR_URL: '/assets/payment-qr.jpg',
    PAYMENT_QR_FILE: unreadable,
  });
  try {
    const cfg = parseConfigScript((await request(srv.port, '/assets/config.js')).text);
    assert.equal(cfg.PAYMENT_QR_URL, '/assets/payment-qr.svg');
    const qrRes = await request(srv.port, '/assets/payment-qr.jpg');
    assert.equal(qrRes.status, 404);
  } finally {
    await srv.stop();
    fs.chmodSync(unreadable, 0o600);
  }
});

await test('PAYMENT_QR_URL 指向保留路径（config.js/healthz/占位图/页面路由）：回退占位图', async () => {
  for (const reserved of ['/assets/config.js', '/healthz', '/assets/payment-qr.svg', '/', '/upload']) {
    const srv = await startServer({
      PAYMENT_QR_URL: reserved,
      PAYMENT_QR_FILE: privateQrFile,
    });
    try {
      const cfg = parseConfigScript((await request(srv.port, '/assets/config.js')).text);
      assert.equal(cfg.PAYMENT_QR_URL, '/assets/payment-qr.svg', `${reserved} 不应被映射为私有码`);
    } finally {
      await srv.stop();
    }
  }
});

await test('PAYMENT_QR_URL 含百分号编码/点段穿越：config.js 回退占位图，不泄露/不死链', async () => {
  for (const badUrl of [
    '/assets/%2e%2e/server.mjs',
    '/assets/%2e%2e/payment-qr.jpg',
    '/assets/../server.mjs',
    '/assets/%2fserver.mjs',
  ]) {
    const srv = await startServer({
      PAYMENT_QR_URL: badUrl,
      PAYMENT_QR_FILE: privateQrFile,
    });
    try {
      const cfg = parseConfigScript((await request(srv.port, '/assets/config.js')).text);
      assert.equal(cfg.PAYMENT_QR_URL, '/assets/payment-qr.svg', `${badUrl} 应回退占位图`);
      const badRes = await request(srv.port, badUrl);
      assert.equal(badRes.status, 400, `${badUrl} 访问应被拒绝`);
    } finally {
      await srv.stop();
    }
  }
});

await test('自定义 PAYMENT_QR_URL + 配置文件：仅该精确路径返回文件，原仓库路径仍 404', async () => {
  const srv = await startServer({
    PAYMENT_QR_URL: '/assets/custom-qr.jpg',
    PAYMENT_QR_FILE: privateQrFile,
  });
  try {
    const cfg = parseConfigScript((await request(srv.port, '/assets/config.js')).text);
    assert.equal(cfg.PAYMENT_QR_URL, '/assets/custom-qr.jpg');
    const custom = await request(srv.port, '/assets/custom-qr.jpg');
    assert.equal(custom.status, 200);
    assert.deepEqual(custom.buf, privateQrBytes);
    const repoPath = await request(srv.port, '/assets/payment-qr.jpg');
    assert.equal(repoPath.status, 404);
  } finally {
    await srv.stop();
  }
});

await test('config.js 值 JSON 转义：含 </script> 不截断脚本，解析后值原样', async () => {
  const tricky = 'https://ex.test/</script><script>alert(1)</script>?a=1&b=2';
  const srv = await startServer({ API_BASE: tricky, ANALYTICS_ENDPOINT: `x'"y` });
  try {
    const res = await request(srv.port, '/assets/config.js');
    assert.equal(res.status, 200);
    assert.equal(res.text.toLowerCase().includes('</script>'), false);
    const cfg = parseConfigScript(res.text);
    assert.equal(cfg.API_BASE, tricky);
    assert.equal(cfg.ANALYTICS_ENDPOINT, `x'"y`);
  } finally {
    await srv.stop();
  }
});

await test('静态安全：server.mjs/package.json/隐藏文件/穿越/静态 config.js 不泄露', async () => {
  const srv = await startServer({ API_BASE: 'https://runtime-only.example' });
  try {
    const blocked = [
      '/server.mjs',
      '/package.json',
      '/Dockerfile',
      '/.dockerignore',
      '/tests/server-runtime.test.mjs',
      '/assets/payment-qr.jpg',
      '/.env',
      '/.git/config',
    ];
    for (const urlPath of blocked) {
      const res = await request(srv.port, urlPath);
      assert.equal(res.status, 404, `${urlPath} 应 404，实际 ${res.status}`);
    }
    // 百分号编码/点段/反斜杠路径一律 400 拒绝（不进入静态文件解析）
    for (const badPath of [
      '/assets/../server.mjs',
      '/assets/%2e%2e/server.mjs',
      '/..%2fserver.mjs',
      '/assets/%2e/config.js',
      '/assets/%63onfig.js',
      '/assets\\server.mjs',
      '/%2e%2e/server.mjs',
    ]) {
      const res = await request(srv.port, badPath);
      assert.equal(res.status, 400, `${badPath} 应 400，实际 ${res.status}`);
    }
    const cfgRes = await request(srv.port, '/assets/config.js');
    assert.equal(cfgRes.status, 200);
    assert.ok(cfgRes.text.includes('https://runtime-only.example'), '应返回动态配置');
    assert.equal(cfgRes.text.includes('http://localhost:8000'), false);
  } finally {
    await srv.stop();
  }
});

await test('基础安全头覆盖 200/400/404/405/HEAD 等所有响应，且不下发 HSTS', async () => {
  const srv = await startServer({ API_BASE: 'https://runtime-only.example' });
  try {
    const cases = [
      ['GET', '/', 200],
      ['GET', '/healthz', 200],
      ['GET', '/assets/config.js', 200],
      ['GET', '/assets/styles.css', 200],
      ['GET', '/server.mjs', 404],
      ['GET', '/%ZZ', 400],
      ['POST', '/healthz', 405],
      ['HEAD', '/healthz', 200],
    ];
    for (const [method, urlPath, expectedStatus] of cases) {
      const res = await request(srv.port, urlPath, method);
      assert.equal(res.status, expectedStatus, `${method} ${urlPath} 应 ${expectedStatus}`);
      assertSecurityHeaders(res.headers, `${method} ${urlPath}`);
    }
  } finally {
    await srv.stop();
  }
});

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\n结果：通过 ${passed}，失败 ${failed}`);
if (failed > 0) process.exit(1);
