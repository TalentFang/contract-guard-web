#!/usr/bin/env node
// 部署期注入扩展配置：把生产 API/Web 域名写入 extension/lib/config.js 的 DEFAULTS，
// 并同步更新 extension/manifest.json 的 host_permissions（保留本地默认开发配置不变）。
//
// 用法（在扩展仓库根目录或任意目录执行均可）：
//   node extension/scripts/configure.mjs --api https://api.example.com --web https://example.com
//   CG_EXT_API_BASE=https://api.example.com CG_EXT_WEB_BASE=https://example.com node extension/scripts/configure.mjs
// 可选：--prod-only 仅保留生产 API 主机权限（去掉 localhost）；--root <扩展目录> 指定扩展目录。
// 注意：example.com 仅为占位示例，上线前必须替换为真实生产域名。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_EXT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_API_HOSTS = ['http://localhost:8000/*', 'http://127.0.0.1:8000/*'];
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function normalizeOrigin(value, label) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) throw new Error(`${label} 不能为空`);
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${label} 不是合法 URL: ${raw}`);
  }
  if (u.username || u.password) throw new Error(`${label} 不允许包含凭证信息`);
  if (u.pathname !== '/' && u.pathname !== '') throw new Error(`${label} 只接受 origin（协议+域名+端口），不要带路径`);
  if (u.search || u.hash) throw new Error(`${label} 不要带查询参数或 hash`);
  const isHttps = u.protocol === 'https:';
  const isLocalHttp = u.protocol === 'http:' && LOCAL_HOSTNAMES.has(u.hostname);
  if (!isHttps && !isLocalHttp) {
    throw new Error(`${label} 必须为 https://（仅本地调试允许 http://localhost）`);
  }
  return u.origin;
}

export function renderDefaults(configSource, apiBase, webBase) {
  const block = `export const DEFAULTS = {\n  apiBase: '${apiBase}',\n  webBase: '${webBase}',\n  mockMode: false,\n};`;
  const re = /export const DEFAULTS = \{[\s\S]*?\};/;
  if (!re.test(configSource)) throw new Error('未找到 extension/lib/config.js 中的 DEFAULTS 定义');
  return configSource.replace(re, () => block);
}

export function configure({ apiBase, webBase, prodOnly = false, extRoot = SCRIPT_EXT_ROOT }) {
  const api = normalizeOrigin(apiBase, 'apiBase');
  const web = normalizeOrigin(webBase, 'webBase');
  const configPath = path.join(extRoot, 'lib', 'config.js');
  const manifestPath = path.join(extRoot, 'manifest.json');
  const source = fs.readFileSync(configPath, 'utf8');
  fs.writeFileSync(configPath, renderDefaults(source, api, web));

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const perms = [`${api}/*`];
  if (!prodOnly) {
    for (const p of LOCAL_API_HOSTS) perms.push(p);
  }
  manifest.host_permissions = Array.from(new Set(perms));
  if (manifest.host_permissions.includes('<all_urls>')) {
    throw new Error('manifest host_permissions 不允许 <all_urls>');
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { apiBase: api, webBase: web, hostPermissions: manifest.host_permissions };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--api') args.api = argv[++i];
    else if (a === '--web') args.web = argv[++i];
    else if (a === '--root') args.root = argv[++i];
    else if (a === '--prod-only') args.prodOnly = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return args;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('用法: node extension/scripts/configure.mjs --api https://api.example.com --web https://example.com [--prod-only] [--root <ext-dir>]');
      process.exit(0);
    }
    const apiBase = args.api || process.env.CG_EXT_API_BASE || '';
    const webBase = args.web || process.env.CG_EXT_WEB_BASE || '';
    if (!apiBase || !webBase) {
      throw new Error('必须同时提供 --api 与 --web（或环境变量 CG_EXT_API_BASE / CG_EXT_WEB_BASE）');
    }
    const result = configure({
      apiBase,
      webBase,
      prodOnly: Boolean(args.prodOnly),
      extRoot: args.root ? path.resolve(args.root) : SCRIPT_EXT_ROOT,
    });
    console.log(`已注入扩展配置: apiBase=${result.apiBase} webBase=${result.webBase} host_permissions=${result.hostPermissions.join(',')}`);
  } catch (err) {
    console.error(`配置失败: ${err.message}`);
    process.exit(1);
  }
}
