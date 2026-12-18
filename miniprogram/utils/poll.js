// 任务状态轮询：立即查一次，未结束则 setTimeout 继续，直到 done/failed/超时
// 返回 { promise, stop }
function pollJob(fetcher, jobId, opts) {
  const options = opts || {};
  const interval = options.interval || 1500;
  const timeout = options.timeout || 120000;
  const now = options.now || (() => Date.now());
  const start = now();
  let stopped = false;
  let timer = null;

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const promise = new Promise((resolve, reject) => {
    const tick = () => {
      if (stopped) return;
      Promise.resolve()
        .then(() => fetcher(jobId))
        .then(job => {
          if (stopped) return;
          if (options.onUpdate) {
            try { options.onUpdate(job); } catch (e) { /* 忽略 UI 回调异常 */ }
          }
          if (job && (job.status === 'done' || job.status === 'failed')) {
            stop();
            resolve(job);
            return;
          }
          if (now() - start > timeout) {
            stop();
            const err = new Error('等待超时，可稍后在报告页重试或重新上传');
            err.code = 'POLL_TIMEOUT';
            reject(err);
            return;
          }
          timer = setTimeout(tick, interval);
        })
        .catch(err => {
          if (stopped) return;
          stop();
          reject(err);
        });
    };
    tick();
  });

  return { promise, stop };
}

module.exports = { pollJob };
