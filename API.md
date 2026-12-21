# 合同避坑审查 — 前端仓库（extension + web）

后端仓库：<https://github.com/TalentFang/contract-guard>（FastAPI）。
本仓库只放浏览器扩展（MV3，Edge/Chrome 同包）与 Web 页（上传/报告/收银台/隐私政策）。

## API 契约 v1（默认 base `http://localhost:8000`，可用 config 覆盖）
- `GET /api/v1/health` → `{ok: true}`
- `POST /api/v1/auth/pair-code` → `{code, expires_at, token, user_id}`（Web 端生成一次性配对码，128bit / 22 字符 base64url（`secrets.token_urlsafe(16)`）；同时返回 token/user_id，Web 保存后用于后续请求的 `Authorization: Bearer <token>`）
- `POST /api/v1/auth/pair` body `{code}` → `{token, user_id}`（扩展内粘贴配对码换 token）
- `POST /api/v1/jobs`（multipart/form-data）：
  - `text_payload`：扩展 pdf.js 本地抽取的 JSON 字符串 `{blocks:[{page_no, text}], filename}`（扩展主路径）
  - 或 `file`：PDF/图片二进制（Web 上传/扫描件路径）
  → 202 `{job_id, status:"queued", access_token?}`（匿名创建返回 `access_token`，后续该任务查询/报告/导出/兑换/删除须带 `X-Job-Token` 请求头，缺失或错误 403；登录用户 Bearer token 也可访问）
- `GET /api/v1/jobs/{job_id}` → `{id, status: queued|parsing|reviewing|done|failed, error?, report?}`
  - `report = {summary:{total_risks, high, medium, low}, unlocked, risks:[{id, rule_id, level: high|medium|low, title, quote, page_no, reason, fix}]}`
  - 未解锁时后端只返回 1 条高风险完整内容，其余 risk 的 quote/reason/fix 为空并标 `locked:true`（前端据此显示模糊/锁定）
- `POST /api/v1/jobs/{job_id}/redeem` body `{code}` → `{unlocked: true}`；按 IP 每小时 10 次尝试并额外按任务维度限流，超限返回 `429`，失败统一文案（不区分不存在/已使用/已过期等细节）。
- `POST /api/v1/events`：最小化埋点上报（限流每 IP 每分钟 60 次，超限 429；需携带任务时校验任务归属）。
- `DELETE /api/v1/jobs/{job_id}` → `{deleted: true}`（匿名任务需带 `X-Job-Token`）
- 后续可选：`GET /api/v1/jobs/{job_id}/export?format=md|docx`

## 前端要求（MVP）
- 扩展 `extension/`：MV3；权限仅 `storage`、`sidePanel`、`activeTab`；不申请 `<all_urls>` 与 `file://`；pdf.js 本地打包（禁远程代码/CDN）；扩展内置 pdf.js 阅读页（文件选择/拖拽）本地抽文本带 page_no → 发 text_payload；sidePanel 展示风险清单（高/中/低、页码、摘录、理由、改法），免费 1 条+其余锁定；点击条目向阅读页发消息按 quote 归一化匹配→跳页高亮；配对码登录；一键删除；顶部固定「辅助参考，不构成法律意见」。
- Web `web/`：`/upload`（图片/扫描 PDF）、`/report/{id}`（完整报告，可打印）、`/checkout`（收款码+兑换码解锁）、隐私政策页；与扩展共用 token/entitlement；UTM 记录 `install→web_open→upload→report→paywall→pay` 事件（最小化，先控制台/后端打点）。
- 文案避免「法律意见/胜诉」；不承诺结果。
- 完成后本地 git commit（不 push），回报：如何加载扩展、如何起 Web、已实现/未实现项。

## 补充（小程序入口，2026-12-18）
- `POST /api/v1/auth/wx-login` body `{code}`（小程序 `wx.login` 的 code）→ `{token, user_id}`。后端配置了 WX_APPID/WX_SECRET 就调微信 code2session；未配置时仅当 `DEV_AUTH_ENABLED=true` 才回落到 dev 登录（任意非空 code 生成/复用测试用户并返回 token），否则返回 `503`。
- 小程序上传用 `POST /api/v1/jobs` multipart `file`（PDF 或图片，可重复多个），轮询 `GET /api/v1/jobs/{id}`，兑换码/删除接口同上。
