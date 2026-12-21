// 扩展配置注入与默认值测试（零依赖）：node extension/tests/run.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n    ') : err}`);
  }
}

function makeTempExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-ext-'));
  fs.cpSync(path.join(EXT_ROOT, 'lib', 'config.js'), path.join(dir, 'lib', 'config.js'));
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.cpSync(path.join(EXT_ROOT, 'scripts', 'configure.mjs'), path.join(dir, 'scripts', 'configure.mjs'));
  fs.cpSync(path.join(EXT_ROOT, 'manifest.json'), path.join(dir, 'manifest.json'));
  return dir;
}

await test('默认保留本地开发配置，manifest 仅申请本机后端 host_permissions', async () => {
  const config = fs.readFileSync(path.join(EXT_ROOT, 'lib', 'config.js'), 'utf8');
  assert.match(config, /apiBase:\s*'http:\/\/localhost:8000'/);
  assert.match(config, /webBase:\s*'http:\/\/localhost:5173'/);
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.host_permissions, ['http://localhost:8000/*', 'http://127.0.0.1:8000/*']);
  assert.equal(manifest.host_permissions.includes('<all_urls>'), false);
  assert.deepEqual(manifest.permissions, ['storage', 'sidePanel', 'activeTab']);
  const sidepanel = fs.readFileSync(path.join(EXT_ROOT, 'sidepanel.js'), 'utf8');
  assert.doesNotMatch(sidepanel, /'http:\/\/localhost:8000'/, 'sidepanel 不应再硬编码默认 API 地址');
  assert.match(sidepanel, /DEFAULTS/);
  const html = fs.readFileSync(path.join(EXT_ROOT, 'sidepanel.html'), 'utf8');
  assert.match(html, /32 位十六进制/);
  assert.doesNotMatch(html, /8 位十六进制/);
});

await test('部署脚本注入生产域名并同步 host_permissions；非法值被拒绝', async () => {
  const dir = makeTempExtension();
  try {
    const res = spawnSync(process.execPath, [
      path.join(dir, 'scripts', 'configure.mjs'),
      '--api', 'https://api.contractguard.example.com',
      '--web', 'https://contractguard.example.com',
      '--prod-only',
      '--root', dir,
    ], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const config = fs.readFileSync(path.join(dir, 'lib', 'config.js'), 'utf8');
    assert.match(config, /apiBase:\s*'https:\/\/api\.contractguard\.example\.com'/);
    assert.match(config, /webBase:\s*'https:\/\/contractguard\.example\.com'/);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.host_permissions, ['https://api.contractguard.example.com/*']);

    // 保留本地权限模式（默认）
    const res2 = spawnSync(process.execPath, [
      path.join(dir, 'scripts', 'configure.mjs'),
      '--api', 'https://api.contractguard.example.com',
      '--web', 'https://contractguard.example.com',
      '--root', dir,
    ], { encoding: 'utf8' });
    assert.equal(res2.status, 0, res2.stderr);
    const manifest2 = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest2.host_permissions, [
      'https://api.contractguard.example.com/*',
      'http://localhost:8000/*',
      'http://127.0.0.1:8000/*',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('非法生产配置（http 非本机 / 带路径 / 带凭证 / 缺参数）拒绝执行', async () => {
  const dir = makeTempExtension();
  try {
    const bad = [
      ['--api', 'http://api.example.com', '--web', 'https://example.com'],
      ['--api', 'https://api.example.com/v1', '--web', 'https://example.com'],
      ['--api', 'https://user:pass@api.example.com', '--web', 'https://example.com'],
      ['--api', 'https://api.example.com'],
    ];
    for (const extra of bad) {
      const res = spawnSync(process.execPath, [
        path.join(dir, 'scripts', 'configure.mjs'),
        ...extra,
        '--root', dir,
      ], { encoding: 'utf8' });
      assert.notEqual(res.status, 0, `应拒绝: ${extra.join(' ')}`);
      assert.match(res.stderr, /配置失败/);
    }
    // 失败时不得修改默认配置
    const config = fs.readFileSync(path.join(dir, 'lib', 'config.js'), 'utf8');
    assert.match(config, /apiBase:\s*'http:\/\/localhost:8000'/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('trackAsync 等待上报完成，失败/超时静默；track 为 fire-and-forget', async () => {
  const dir = makeTempExtension();
  await fs.promises.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  await fs.promises.copyFile(path.join(EXT_ROOT, 'lib', 'config.js'), path.join(dir, 'config.js'));
  await fs.promises.copyFile(path.join(EXT_ROOT, 'lib', 'analytics.js'), path.join(dir, 'analytics.js'));
  const script = `
import { pathToFileURL } from 'node:url';
console.info = () => {}; console.warn = () => {}; console.log = ((orig) => (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{')) orig(...args); })(console.log);
const store = {};
function makeArea() { return {
  async get(keys) { const out = {}; for (const k of keys) if (k in store) out[k] = store[k]; return out; },
  async set(o) { Object.assign(store, o); },
  async remove(keys) { for (const k of keys) delete store[k]; },
}; }
globalThis.chrome = { storage: { local: makeArea(), session: makeArea() } };
let calls = []; let release = null; let pending = null;
globalThis.fetch = (url, opts) => {
  calls.push({ url, opts });
  return new Promise((resolve, reject) => {
    release = () => resolve({ ok: true, status: 202 });
    pending = { opts, reject };
    if (opts.signal) {
      if (opts.signal.aborted) reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }
  });
};
const mod = await import(pathToFileURL(process.env.EXT_DIR + '/analytics.js').href);
let done = false;
const p = mod.trackAsync('upload_start', { step: 'upload' }).then((v) => { done = true; return v; });
await new Promise((r) => setTimeout(r, 30));
const beforeRelease = !done && calls.length === 1 && calls[0].url.endsWith('/api/v1/events');
release();
const payload = await p;
const afterRelease = done && JSON.parse(pending.opts.body).name === 'upload_start' && pending.opts.headers['Content-Type'] === 'application/json';
// 超时静默返回
globalThis.fetch = () => new Promise(() => {});
const t0 = Date.now();
const timed = await mod.trackAsync('visit', {}, { timeoutMs: 60 });
const timeoutOk = Date.now() - t0 < 800 && timed && timed.name === 'visit';
// track 不等待网络返回
let released = false;
globalThis.fetch = () => new Promise((r) => { setTimeout(() => { released = true; r({ ok: true }); }, 120); });
const promised = mod.track('visit', {});
const fireAndForget = promised && typeof promised.then === 'function' && !released;
const trackPayload = await promised;
console.log(JSON.stringify({ beforeRelease, afterRelease, timeoutOk, fireAndForget, trackName: trackPayload && trackPayload.name }));
`;
  try {
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      env: { ...process.env, EXT_DIR: dir },
    });
    assert.equal(res.status, 0, res.stderr);
    const analyticsSrc = fs.readFileSync(path.join(EXT_ROOT, 'lib', 'analytics.js'), 'utf8');
    assert.doesNotMatch(analyticsSrc, /Math\.random\s*\(/, 'randomHex 不得回退 Math.random');
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.beforeRelease, true, 'trackAsync 未收到响应前必须保持 pending ' + res.stderr + ' OUT=' + JSON.stringify(out));
    assert.equal(out.afterRelease, true, 'trackAsync 应在响应后 resolve 且 POST 到 /api/v1/events');
    assert.equal(out.timeoutOk, true, '请求超时必须静默返回且不阻塞主流程');
    assert.equal(out.fireAndForget, true, 'track 仍为 fire-and-forget');
    assert.equal(out.trackName, 'visit');
    // 扩展入口必须 await trackAsync('upload_start') 再创建任务
    for (const rel of ['sidepanel.js', 'reader.js']) {
      const src = await fs.promises.readFile(path.join(EXT_ROOT, rel), 'utf8');
      const importLine = src.split('\n').find((l) => l.includes("from './lib/analytics.js'"));
      assert.match(importLine, /\btrackAsync\b/, `${rel} 必须导入 trackAsync`);
      const awaitIdx = src.indexOf("await trackAsync('upload_start'");
      const afterAwait = src.slice(awaitIdx);
      assert.ok(awaitIdx >= 0 && /createJobFrom(Text|File)\s*\(/.test(afterAwait) || /createJobFrom(Text|File)/.test(afterAwait), `${rel} 必须先 await upload_start 再创建任务`);
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

console.log(`\nExtension 测试结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
