// 真实后端联调脚本（可选手工执行，不纳入 npm test）
// 用法：node tests/real-backend.mjs   （默认 API_BASE=http://127.0.0.1:8000）

// ---- 最小浏览器环境 shim（复用前端 session/store/api/restore 模块）----
const storeMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
  setItem: (k, v) => storeMap.set(k, String(v)),
  removeItem: (k) => storeMap.delete(k),
};
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.location = { hash: '', search: '', pathname: '/', href: 'http://127.0.0.1:5173/' };
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };

const base = process.env.CG_API_BASE || 'http://127.0.0.1:8000';
const session = await import('../assets/session.js');
const store = await import('../assets/store.js');
const api = await import('../assets/api.js');
const restore = await import('../assets/restore.js');

const assert = (cond, msg) => { if (!cond) throw new Error('断言失败: ' + msg); console.log('  ✓ ' + msg); };

session.setApiBase(base);
session.setMockMode(false);
session.clearToken();

console.log('1) 配对码换取 token');
const pair = await api.createPairCode();
assert(pair && /^[A-F0-9]{32}$/.test(pair.code || ''), `配对码格式正确 (${pair.code})`);
session.setToken(pair.token, pair.user_id);
assert(session.getToken() === pair.token, 'token 存入现有 cg_token key');

console.log('2) 上传 PDF 并轮询真实审查任务');
// 现场生成最小可解析 PDF（含单方解约/违约金文本，便于后端产出风险项）
const content = 'BT /F1 12 Tf 72 720 Td (This agreement includes a penalty clause and unilateral termination right.) Tj ET';
const objs = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
];
let pdf = '%PDF-1.4\n';
const offsets = [];
objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
const xref = pdf.length;
pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
for (const off of offsets) pdf += String(off).padStart(10, '0') + ' 00000 n \n';
pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
const file = new File([pdf], 'real-check.pdf', { type: 'application/pdf' });
const created = await api.createJobFromFile(file, session.getToken());
assert(created.job_id, `创建任务成功 (${created.job_id})`);
store.upsertHistory({ id: created.job_id, filename: 'real-check.pdf', title: 'real-check.pdf', status: 'queued' });
store.setCurrentJob({ id: created.job_id, filename: 'real-check.pdf' });

let meta = null, lastStatus = '';
for (let i = 0; i < 90; i++) {
  const res = await restore.fetchAndApplyJob(created.job_id);
  if (!res.ok) throw new Error('轮询失败: ' + res.kind + ' ' + res.message);
  lastStatus = res.job.status;
  if (lastStatus === 'done') { meta = res.meta; break; }
  if (lastStatus === 'failed' || lastStatus === 'error') throw new Error('任务失败: ' + (res.job.error || '' ));
  await new Promise((r) => setTimeout(r, 1500));
}
assert(lastStatus === 'done', '任务轮询到 done');
assert(typeof meta.total_risks === 'number' && meta.unlocked === false, `报告摘要已写入历史 (风险数=${meta.total_risks}, high=${meta.high}, medium=${meta.medium}, low=${meta.low})`);
assert(!!store.getJobSnapshot(created.job_id), 'done 报告快照已缓存，供断网/刷新展示');

console.log('3) 模拟刷新后按已持久化 token + 当前任务恢复');
const savedJobId = store.getCurrentJob().id;
const savedToken = session.getToken();
assert(savedJobId === created.job_id && savedToken === pair.token, '刷新后仍能从 localStorage 取到任务与 token');
const restored = await restore.fetchAndApplyJob(savedJobId);
assert(restored.ok && restored.job.status === 'done', '刷新后调用 GET /jobs/{id} 恢复状态与解锁态');
assert(store.getHistory().some((x) => x.id === savedJobId && x.status === 'done'), '历史记录保留');

console.log('4) 失效 token 降级（真实 401）与身份隔离');
session.setToken('invalid-token-for-test');
const badAuth = await restore.fetchAndApplyJob(savedJobId);
assert(!badAuth.ok && badAuth.kind === 'unauthorized', `无效 token 识别为 unauthorized: ${badAuth.message}`);
assert(store.getJobSnapshot(savedJobId) === null, '身份变化后旧账号快照不可见（不泄露已解锁全文）');
assert(store.getHistory(pair.user_id).some((x) => x.id === savedJobId), '401 不误删该用户本地历史（仅匿名/新账号不可见）');
assert(!store.getHistory().some((x) => x.id === savedJobId), '未登录状态不返回他人历史记录');
session.setToken(savedToken, pair.user_id);

console.log('5) 删除任务（真实 DELETE 后 404 降级）');
const del = await restore.deleteJobAndLocal(savedJobId);
assert(del.ok, 'DELETE 调用成功并清理本地');
assert(!store.getHistory().some((x) => x.id === savedJobId), '历史项已移除');
const gone = await restore.fetchAndApplyJob(savedJobId);
assert(!gone.ok && gone.kind === 'not_found', `删除后再查返回 404 降级提示: ${gone.message}`);

console.log('\n真实后端联调全部通过');
