# 合同避坑审查 — 前端仓库（extension + web）

后端仓库：独立 `contract-guard` 仓库（FastAPI）。
本仓库只放浏览器扩展（MV3，Edge/Chrome 同包）与 Web 页（上传/报告/收银台/隐私政策）。

## API 契约 v1（默认 base `http://localhost:8000`，可用 config 覆盖）
- `GET /api/v1/health` → `{ok: true}`
- `POST /api/v1/auth/pair-code` → `{code, expires_at, token, user_id}`（Web 端生成一次性配对码，配对码为 32 位十六进制/128bit 熵；同时返回 token/user_id，Web 保存后用于后续请求的 `Authorization: Bearer <token>`）
- `POST /api/v1/auth/pair` body `{code}` → `{token, user_id}`（扩展内粘贴配对码换 token）
- `POST /api/v1/jobs`（multipart/form-data）：
  - `text_payload`：扩展 pdf.js 本地抽取的 JSON 字符串 `{blocks:[{page_no, text}], filename}`（扩展主路径）
  - 或 `file`：PDF/图片二进制（Web 上传/扫描件路径）
  → 202 `{job_id, status:"queued"}`
- `GET /api/v1/jobs/{job_id}` → `{id, status: queued|parsing|reviewing|done|failed, error?, report?}`
  - `report = {summary:{total_risks, high, medium, low}, unlocked, risks:[{id, rule_id, level: high|medium|low, title, quote, page_no, reason, fix}]}`
  - 未解锁时后端只返回 1 条高风险完整内容，其余 risk 的 quote/reason/fix 为空并标 `locked:true`（前端据此显示模糊/锁定）
- `POST /api/v1/jobs/{job_id}/redeem` body `{code}` → `{unlocked: true}`
- `DELETE /api/v1/jobs/{job_id}` → `{deleted: true}`
- `POST /api/v1/events`（匿名埋点统一协议，202；核心校验错误 400/413/429）：
  - 请求头可带 `X-CG-Anon-Id`（`anon_<32hex>`，本地随机 128bit、180 天轮换）、`X-CG-Session-Id`（`sess_<24hex>`，会话级）、`X-CG-Client: miniprogram`；不发送 `Authorization` 到事件接口。
  - 事件名白名单：`visit`、`upload_start`、`report_view`、`paywall_view`、`checkout_start`、`error`（旧名 `web_open/upload/report/paywall/pay` 自动映射；`upload_success/report_done/unlock` 仅服务端写入，客户端提交返回 202 `ignored:true`）。
  - 字段：`name`、可选 `event_id`（`[A-Za-z0-9:_-]{8,64}`，不得以 `srv:` 开头）、`anon_id`、`session_id`、`page_path`、`referrer`、顶层 `utm_*`、`occurred_at`、`props`（白名单键，不含 job_id/user_id/filename/token/合同内容）。任务关联用随机 `track_id`（创建任务响应返回，非原始 job_id）。
  - 服务端权威事件 `upload_success`（创建任务）、`report_done`（报告完成）、`unlock`（解锁）自动写入并按任务匿名头 `X-CG-Anon-Id`/`X-CG-Session-Id` 归因。
- 管理员查询：`GET /api/v1/admin/analytics/funnel`、`GET /api/v1/admin/analytics/summary`（`X-Admin-Token`，响应 `Cache-Control: no-store`，写入脱敏查询审计；K=5 小样本及可差集反推总计抑制）。
- 后续可选：`GET /api/v1/jobs/{job_id}/export?format=md|docx`

## 前端要求（MVP）
- 扩展 `extension/`：MV3；权限仅 `storage`、`sidePanel`、`activeTab`；不申请 `<all_urls>` 与 `file://`；pdf.js 本地打包（禁远程代码/CDN）；扩展内置 pdf.js 阅读页（文件选择/拖拽）本地抽文本带 page_no → 发 text_payload；sidePanel 展示风险清单（高/中/低、页码、摘录、理由、改法），免费 1 条+其余锁定；点击条目向阅读页发消息按 quote 归一化匹配→跳页高亮；配对码登录；一键删除；顶部固定「辅助参考，不构成法律意见」。
- Web `web/`：`/upload`（图片/扫描 PDF）、`/report/{id}`（完整报告，可打印）、`/checkout`（收款码+兑换码解锁）、隐私政策页；与扩展共用 token/entitlement；匿名埋点按统一 M2 协议上报 `visit→upload_start→upload_success→report_done→paywall_view→unlock`（`upload_success/report_done/unlock` 由服务端权威写入；详见 [docs/analytics.md](docs/analytics.md)）。
- 文案避免「法律意见/胜诉」；不承诺结果。
- 完成后本地 git commit（不 push），回报：如何加载扩展、如何起 Web、已实现/未实现项。

## 补充（小程序入口，2026-12-18）
- `POST /api/v1/auth/wx-login` body `{code}`（小程序 `wx.login` 的 code）→ `{token, user_id}`。后端配置了 WX_APPID/WX_SECRET 就调微信 code2session；未配置时 dev 回落：任意非空 code 生成/复用测试用户并返回 token。
- 小程序上传用 `POST /api/v1/jobs` multipart `file`（PDF 或图片，可重复多个），轮询 `GET /api/v1/jobs/{id}`，兑换码/删除接口同上。
