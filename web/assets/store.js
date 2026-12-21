// 本地状态持久化：当前任务、历史报告索引与报告快照（localStorage），用于刷新/切页后恢复。
import { LS, getUserId, isLocalStorageAvailable, reportStorageWrite } from './session.js';

const MAX_HISTORY = 30;
const MAX_CACHE = 8;
// 报告快照有效期：24 小时，过期后不再用于离线展示/断网回显。
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    reportStorageWrite(true);
  } catch {
    // 存储满/隐私模式：标记本地存储不可用，页面据此提示用户
    reportStorageWrite(false);
  }
}

// 规范化单条历史记录，补齐默认字段。
function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const now = Date.now();
  const entry = {
    id: String(raw.id),
    filename: String(raw.filename || ''),
    title: String(raw.title || ''),
    status: String(raw.status || 'unknown'),
    total_risks: Number.isFinite(Number(raw.total_risks)) ? Number(raw.total_risks) : 0,
    high: Number.isFinite(Number(raw.high)) ? Number(raw.high) : 0,
    medium: Number.isFinite(Number(raw.medium)) ? Number(raw.medium) : 0,
    low: Number.isFinite(Number(raw.low)) ? Number(raw.low) : 0,
    unlocked: Boolean(raw.unlocked),
    owner: String(raw.owner || ''),
    mock: Boolean(raw.mock),
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || now,
  };
  // 仅在实际存在时保留随机 track_id（兼容旧记录结构）
  if (raw.track_id) entry.track_id = String(raw.track_id);
  return entry;
}

function readAllHistory() {
  const arr = readJson(LS.history, []);
  if (!Array.isArray(arr)) return [];
  return arr.map(normalizeEntry).filter(Boolean);
}

function writeAllHistory(list) {
  const sorted = list.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, MAX_HISTORY);
  writeJson(LS.history, sorted);
  return sorted;
}

// 按当前用户过滤历史记录：已登录保留本人与无 owner 的旧记录；未登录只展示匿名记录，避免泄露他人历史。
export function getHistory(owner) {
  const current = owner !== undefined ? String(owner || '') : getUserId();
  const all = readAllHistory();
  const filtered = current
    ? all.filter((it) => !it.owner || it.owner === current)
    : all.filter((it) => !it.owner);
  return filtered.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

// 新增或更新一条历史记录（按 id 合并，保留已有文件名/创建时间等）。
export function upsertHistory(entry) {
  if (!entry || !entry.id) return null;
  const all = readAllHistory();
  const id = String(entry.id);
  const idx = all.findIndex((it) => it.id === id);
  const prev = idx >= 0 ? all[idx] : null;
  const now = Date.now();
  const merged = normalizeEntry({
    ...(prev || {}),
    ...entry,
    id,
    filename: entry.filename || prev?.filename || '',
    title: entry.title || prev?.title || '',
    owner: entry.owner || prev?.owner || getUserId(),
    createdAt: entry.createdAt || prev?.createdAt || now,
    updatedAt: entry.updatedAt || now,
  });
  if (!merged) return null;
  if (idx >= 0) all[idx] = merged; else all.push(merged);
  writeAllHistory(all);
  return merged;
}

// 仅更新历史记录状态（如 404 标记为 expired）。
export function markHistoryStatus(id, status) {
  if (!id) return null;
  const all = readAllHistory();
  const idx = all.findIndex((it) => it.id === String(id));
  if (idx < 0) return null;
  const now = Date.now();
  all[idx] = { ...all[idx], status: String(status || 'unknown'), updatedAt: now };
  writeAllHistory(all);
  return all[idx];
}

export function getCurrentJob() {
  const raw = readJson(LS.currentJob, null);
  if (!raw) return null;
  const current = getUserId();
  if (typeof raw === 'string') {
    // 旧版本仅保存 job id 字符串：仅匿名状态可恢复
    return current ? null : { id: raw };
  }
  if (typeof raw !== 'object' || !raw.id) return null;
  const owner = String(raw.owner || '');
  // owner 隔离：匿名与登录账号、不同账号之间互不展示“继续上次审查”
  if (owner !== current) return null;
  return raw;
}

export function setCurrentJob(job) {
  if (!job || !job.id) return null;
  const prev = getCurrentJob();
  const now = Date.now();
  const sameId = prev && prev.id === String(job.id);
  const merged = {
    ...(sameId ? prev : {}),
    ...job,
    id: String(job.id),
    owner: String(job.owner || (sameId ? prev.owner : '') || getUserId()),
    createdAt: job.createdAt || (sameId ? prev.createdAt : '') || now,
    updatedAt: now,
  };
  writeJson(LS.currentJob, merged);
  return merged;
}

export function clearCurrentJob(id) {
  try {
    // 直接读取原始值判断 id，避免当前账号与缓存 owner 不一致时无法清理
    const raw = readJson(LS.currentJob, null);
    if (!raw) return;
    const rawId = typeof raw === 'string' ? raw : String(raw && raw.id ? raw.id : '');
    if (!id || rawId === String(id)) localStorage.removeItem(LS.currentJob);
  } catch { /* ignore */ }
}

// 报告快照：最多保留最近 8 个任务的已完成报告，供断网/加载中回显。
function readCacheMap() {
  const map = readJson(LS.jobCache, {});
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

export function cacheJobSnapshot(job) {
  if (!job || !job.id || job.status !== 'done') return null;
  const map = readCacheMap();
  const now = Date.now();
  // 写入快照时附带 owner，读取时按 owner 隔离并清理过期项
  map[String(job.id)] = {
    id: String(job.id),
    owner: String(job.owner !== undefined ? job.owner : getUserId()),
    status: 'done',
    filename: String(job.filename || job.title || ''),
    report: job.report || null,
    savedAt: now,
  };
  const keys = Object.keys(map)
    .filter((k) => {
      const savedAt = Number(map[k] && map[k].savedAt) || 0;
      return savedAt > 0 && now - savedAt <= SNAPSHOT_TTL_MS;
    })
    .sort((a, b) => (map[b].savedAt || 0) - (map[a].savedAt || 0))
    .slice(0, MAX_CACHE);
  const next = {};
  for (const k of keys) next[k] = map[k];
  writeJson(LS.jobCache, next);
  return next[String(job.id)];
}

export function getJobSnapshot(jobId, owner) {
  if (!jobId) return null;
  const map = readCacheMap();
  const snap = map[String(jobId)];
  if (!snap) return null;
  const current = owner !== undefined ? String(owner || '') : getUserId();
  // 快照必须与当前登录身份一致，杜绝旧账号已解锁全文被新账号/匿名状态看到
  if (String(snap.owner || '') !== current) return null;
  const savedAt = Number(snap.savedAt) || 0;
  if (!savedAt || Date.now() - savedAt > SNAPSHOT_TTL_MS) {
    // TTL 过期视为不可用，同时清理该过期快照
    delete map[String(jobId)];
    writeJson(LS.jobCache, map);
    return null;
  }
  return snap;
}

// 清理全部报告快照（供登出/切账号或测试使用）。
export function clearAllSnapshots() {
  writeJson(LS.jobCache, {});
}

export function isStorageAvailable() {
  return isLocalStorageAvailable();
}

export function storageWarning() {
  return isStorageAvailable()
    ? ''
    : '本地存储不可用（可能处于隐私模式或存储空间已满），刷新或切换页面后历史记录与报告恢复可能丢失。';
}

export function removeJobCache(jobId) {
  if (!jobId) return;
  const map = readCacheMap();
  if (map[String(jobId)]) {
    delete map[String(jobId)];
    writeJson(LS.jobCache, map);
  }
}

// 从历史中移除某项（用于删除成功/已失效本地清理）。
export function removeHistory(id) {
  if (!id) return;
  const target = String(id);
  const all = readAllHistory().filter((it) => it.id !== target);
  writeAllHistory(all);
}

// 本地彻底移除某任务（历史 + 快照 + 当前任务），不调用后端。
export function removeJobLocal(jobId) {
  if (!jobId) return;
  const target = String(jobId);
  removeHistory(target);
  removeJobCache(target);
  clearCurrentJob(target);
}

export { MAX_HISTORY, MAX_CACHE, SNAPSHOT_TTL_MS };
