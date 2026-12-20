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

console.log(`\nExtension 测试结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
