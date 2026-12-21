// 任务状态恢复/同步：后端校验 + 本地历史/快照降级，供报告页、上传页历史、收银台复用。
import { getJob as apiGetJob, deleteJob as apiDeleteJob } from './api.js';
import * as store from './store.js';
import { getUserId } from './session.js';

export const JOB_MESSAGES = {
  invalid: '缺少任务编号，请先上传合同。',
  not_found: '报告不存在、已过期或已被删除；可移除本地历史记录后重新上传。',
  unauthorized: '登录状态已失效或无权访问该任务，请返回上传页重新生成配对码（登录）后再试。',
  network: '无法连接后端，请检查网络后重试。',
  failed: '加载审查结果失败，请稍后重试。',
};

// 把接口错误归类，便于页面展示明确提示与降级逻辑。
export function errorKind(err) {
  const status = Number(err && err.status) || 0;
  if (status === 404 || status === 410) return 'not_found';
  if (status === 401 || status === 403) return 'unauthorized';
  if (!status) return 'network';
  return 'error';
}

export function messageFor(kind, err) {
  if (kind === 'not_found') return JOB_MESSAGES.not_found;
  if (kind === 'unauthorized') return JOB_MESSAGES.unauthorized;
  if (kind === 'network') return (err && err.message) || JOB_MESSAGES.network;
  return (err && err.message) || JOB_MESSAGES.failed;
}

// 将后端 job 结果转换为历史索引字段（保留本地已有文件名等）。
export function metaFromJob(job, prev) {
  const report = (job && job.report) || {};
  const summary = report.summary || {};
  const done = job && job.status === 'done';
  const total = Number(summary.total_risks ?? prev?.total_risks ?? 0) || 0;
  return {
    id: String(job.id || prev?.id || ''),
    filename: job.filename || job.title || prev?.filename || '',
    title: job.title || prev?.title || '',
    status: String(job.status || prev?.status || 'unknown'),
    total_risks: done ? total : (Number(prev?.total_risks) || 0),
    high: done ? Number(summary.high || 0) : Number(prev?.high || 0),
    medium: done ? Number(summary.medium || 0) : Number(prev?.medium || 0),
    low: done ? Number(summary.low || 0) : Number(prev?.low || 0),
    unlocked: done ? Boolean(report.unlocked) : Boolean(prev?.unlocked),
    // 随机 128bit 任务关联键（非原始 job_id）；保留以便恢复后 report/paywall 事件仍能关联任务
    track_id: (typeof job?.track_id === 'string' && job.track_id) || prev?.track_id || '',
    owner: prev?.owner || getUserId(),
    mock: prev?.mock,
    createdAt: prev?.createdAt,
    updatedAt: Date.now(),
  };
}

// 应用一次 job 结果：更新历史、快照与当前任务。
export function applyJob(job, { setCurrent = true, extra = {} } = {}) {
  if (!job || !job.id) return null;
  const prev = store.getHistory().find((it) => it.id === String(job.id)) || null;
  const meta = metaFromJob(job, prev);
  if (extra.filename && !meta.filename) meta.filename = extra.filename;
  const saved = store.upsertHistory(meta);
  if (job.status === 'done') {
    store.cacheJobSnapshot({ ...job, owner: meta.owner, filename: meta.filename || job.filename });
  }
  if (setCurrent) store.setCurrentJob({ ...meta, id: String(job.id) });
  return saved || meta;
}

// 后端校验单个任务；失败时返回分类与本地快照，404 会标记本地历史为 expired 并清理过期快照。
export async function fetchAndApplyJob(jobId, { getJobFn = apiGetJob, setCurrent = true, extra = {}, timeoutMs = 15000 } = {}) {
  if (!jobId) return { ok: false, kind: 'invalid', message: JOB_MESSAGES.invalid, cached: null };
  try {
    const job = await getJobFn(jobId, { timeoutMs });
    if (!job) throw Object.assign(new Error('后端未返回任务数据'), { status: 0 });
    const meta = applyJob({ ...job, id: job.id || jobId }, { setCurrent, extra });
    return { ok: true, job, meta };
  } catch (err) {
    const kind = errorKind(err);
    if (kind === 'not_found') {
      // 报告已不存在/过期：标记历史并按任务清理本地快照
      store.markHistoryStatus(jobId, 'expired');
      store.removeJobCache(jobId);
    }
    return {
      ok: false,
      kind,
      status: Number(err && err.status) || 0,
      message: messageFor(kind, err),
      cached: kind === 'not_found' ? null : store.getJobSnapshot(jobId),
    };
  }
}

// 删除任务：调用现有 DELETE，成功后清理本地；404 视为已删除并清理本地；
// 401/403 时返回 canRemoveLocal 标记，调用方可确认后传 localOnly 仅移除本地记录。
export async function deleteJobAndLocal(jobId, { deleteJobFn = apiDeleteJob, localOnly = false, timeoutMs } = {}) {
  if (!jobId) return { ok: false, kind: 'invalid', message: JOB_MESSAGES.invalid };
  if (localOnly) {
    store.removeJobLocal(jobId);
    return { ok: true, alreadyGone: false, localOnly: true };
  }
  try {
    await deleteJobFn(jobId, { timeoutMs });
    store.removeJobLocal(jobId);
    return { ok: true, alreadyGone: false };
  } catch (err) {
    const kind = errorKind(err);
    if (kind === 'not_found') {
      store.removeJobLocal(jobId);
      return { ok: true, alreadyGone: true };
    }
    return {
      ok: false,
      kind,
      status: Number(err && err.status) || 0,
      message: messageFor(kind, err),
      canRemoveLocal: kind === 'unauthorized',
    };
  }
}

// 批量刷新本地历史（逐个调用 GET /jobs/{id} 校验/更新状态）。
export async function syncHistory({ getJobFn = apiGetJob, owner, batchSize = 3 } = {}) {
  // 已标记失效(expired)的条目不再重复请求后端，保留在结果中供用户手动清理
  const items = store.getHistory(owner).filter((it) => it.status !== 'expired');
  let authExpired = false;
  let networkError = false;
  let notFoundCount = 0;
  for (let i = 0; i < items.length; i += batchSize) {
    // 每批并发校验，避免历史较多时串行过慢
    const batch = items.slice(i, i + batchSize);
    await Promise.all(batch.map(async (item) => {
      const res = await fetchAndApplyJob(item.id, { getJobFn, setCurrent: false, extra: { filename: item.filename } });
      if (!res.ok) {
        if (res.kind === 'unauthorized') authExpired = true;
        else if (res.kind === 'network') networkError = true;
        else if (res.kind === 'not_found') notFoundCount += 1;
      }
    }));
    // 登录彻底失效时不再继续请求其余条目
    if (authExpired) break;
  }
  return { items: store.getHistory(owner), authExpired, networkError, notFoundCount };
}

// 历史项状态文案/样式辅助。
export function statusInfo(item) {
  const status = item && item.status;
  if (status === 'expired') return { label: '已失效', cls: 'expired' };
  if (status === 'failed') return { label: '审查失败', cls: 'failed' };
  if (status === 'done') return item.unlocked
    ? { label: '已解锁', cls: 'unlocked' }
    : { label: '待解锁', cls: 'locked' };
  if (status === 'queued') return { label: '排队中', cls: 'processing' };
  if (status === 'parsing') return { label: '解析中', cls: 'processing' };
  if (status === 'reviewing') return { label: '识别中', cls: 'processing' };
  return { label: '处理中', cls: 'processing' };
}
