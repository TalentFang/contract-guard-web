# 合同避坑审查 MVP（浏览器扩展 + Web）

本仓库包含浏览器扩展（MV3，Edge / Chrome 同包）与 Web 页（上传 / 报告 / 收银台 / 隐私政策），对接后端 FastAPI API 契约 v1（见 [API.md](API.md)）。本地开发默认后端地址 `http://localhost:8000`；生产环境通过部署期运行时注入/构建配置覆盖，不修改本地默认。

> 页面与扩展顶部固定展示「辅助参考，不构成法律意见」，不承诺审查结果。

## 目录

- `extension/`：MV3 扩展。内置 pdf.js 阅读页（本地抽文本、带页码）、sidePanel 风险清单、配对码登录、解锁、一键删除、最小埋点。pdf.js 全量本地打包，无远程代码 / CDN / eval。
- `web/`：零依赖静态服务与页面。路由 `/`、`/upload`、`/report/{id}`、`/checkout`、`/privacy`。

## 启动 Web

需要 Node.js 18+（零第三方依赖）：

```sh
cd web
npm start
# 等价于 node server.mjs，默认 http://127.0.0.1:5173
```

- 用 `PORT=5174 npm start` 可换端口。
- 配置在 `web/assets/config.js`（本地默认：`API_BASE` 为空串表示同源，`session.js` 在本地静态开发 `localhost:5173` 下自动回退 `http://localhost:8000`；`PAYMENT_QR_URL` 默认空，`checkout.js` 回退占位图 `/assets/payment-qr.svg`；`ANALYTICS_ENDPOINT` 默认空时回退 `${API_BASE}/api/v1/events`（未配置后端地址时仅本地调试记录 + localStorage `cg_events` 最近 50 条）；`LAUNCH_PRICE_CNY` 默认 `9.9`，用于收银台/报告解锁入口展示“首发价 ¥9.9”，可用环境变量覆盖）。生产部署通过 `web/server.mjs` 运行时把 `API_BASE`、`PAYMENT_QR_URL`、`ANALYTICS_ENDPOINT`、`LAUNCH_PRICE_CNY`、`MOCK_DEFAULT` 注入 `window.CG_CONFIG`（等价于在 `config.js` 之前预置该对象）；扩展用 `node extension/scripts/configure.mjs --api https://<生产API域名> --web https://<生产Web域名>` 注入 `extension/lib/config.js` 与 `manifest.json` 主机权限；小程序用不入库的 `miniprogram/config.override.js` 覆盖生产域名（示例见 `config.override.example.js`）。生产域名示例为占位，上线前必须替换。
- 页面右上角「演示模式」可在无后端时切换本地 Mock；也可用 URL 参数 `?mock=1`。演示模式不请求后端，数据保存在浏览器 localStorage。
- 配对码：`/upload` 页点击生成；后端返回 32 位十六进制一次性配对码（128bit 熵），同时返回 `token` / `user_id`，Web 保存到 localStorage，后续上传 / 报告 / 解锁 / 删除请求自动携带 `Authorization: Bearer <token>`。Mock 模式同样生成高熵 32 位十六进制配对码。
- Mock 兑换码：`CG-MOCK`（兑换码统一以 `CG-` 开头，仅用于收银台 / 侧边栏解锁；不要与配对码混用）。

### 配对码与兑换码（区分）

| 类型 | 格式 | 用途 | 获取与使用位置 |
| --- | --- | --- | --- |
| 配对码 | 32 位十六进制（128bit 熵，Mock 同） | 扩展登录配对，一次性、带有效期 | Web `/upload` 生成（同时 Web 自动保存 token）→ 扩展侧边栏「配对码登录」粘贴 |
| 兑换码 | `CG-` 前缀，如 Mock 演示 `CG-MOCK`；真实码由后端/运营发放 | 解锁完整审查报告 | Web `/checkout` 或扩展侧边栏「输入兑换码」 |

## 加载扩展（Edge / Chrome 开发者模式）

1. Edge 打开 `edge://extensions`（Chrome 打开 `chrome://extensions`），开启「开发人员模式 / Developer mode」。
2. 点击「加载解压缩的扩展 / Load unpacked」，选择本仓库的 **`extension/`** 目录（即包含 `manifest.json` 的那层）。
3. 点击工具栏的扩展图标打开侧边栏（side panel），再点「打开阅读页」进入内置 pdf.js 阅读页，选择或拖入合同 PDF。
4. 扩展「设置」中可配置后端地址（默认 `http://localhost:8000`）、Web 地址（默认 `http://127.0.0.1:5173`）和演示模式（Mock）。
5. 配对登录：Web `/upload` 生成 32 位十六进制配对码，并保存后端返回的 `token` / `user_id` → 扩展侧边栏粘贴配对码换 token，token 保存在 `chrome.storage.local`。Mock 模式下扩展接受任意 4 位以上配对码（模拟配对码示例为 32 位 hex）。

权限仅申请 `storage`、`sidePanel`、`activeTab`；`host_permissions` 本地默认仅 `http://localhost:8000/*` 与 `http://127.0.0.1:8000/*`（生产用 `extension/scripts/configure.mjs` 注入 HTTPS 生产 origin，可选 `--prod-only` 去掉 localhost），未申请 `<all_urls>` 或 `file://`。

## 已实现

### 扩展 `extension/`
- MV3 manifest：`permissions: [storage, sidePanel, activeTab]`，严格 CSP `script-src 'self'`，pdf.js 及 cmaps 本地打包。
- 内置阅读页：文件选择 / 拖拽 PDF → 本地 pdf.js 抽文本，按页生成 `{blocks:[{page_no,text}], filename}` → `POST /api/v1/jobs` 的 `text_payload` 字段。扫描件 / 无文本 PDF 会提示改用 Web 上传。
- PDF 文本做 NFKC 归一化后提交，规避部分中文字体把汉字映射为康熙部首（如 `⾦`/`⽅`）导致关键词无法匹配的问题。
- sidePanel：风险清单按高/中/低展示，含页码、原文摘录、风险理由、修改建议；未解锁时仅展示 1 条完整高风险 + 总风险数，其余显示锁定占位；内联兑换码解锁；一键删除（`DELETE /api/v1/jobs/{id}`）。
- 点击风险条目向阅读页发消息，按 quote 归一化匹配（忽略空白/标点/全半角/大小写差异）→ 自动跳页并高亮原文。
- 配对码登录、设置、错误提示、空状态；打开 Web 收银台 / 上传页时通过 URL fragment 传递 token、API 地址与 Mock 开关（与 Web 共用登录态，fragment 不发送到服务端）。
- 最小埋点：按统一 M2 协议上报 `visit`、`upload_start`、`report_view`、`paywall_view`、`checkout_start`、`error` 等白名单事件（`anon_id` 本地随机 128bit、180 天轮换；`session_id` 会话级；不含原始 job_id/user_id/IP/合同原文；本地 `cg_events` 仅保留最近 50 条调试记录）。

### Web `web/`
- `/upload`：图片 / 扫描 PDF 上传（multipart 字段 `file`，≤50MB）、Mock 开关、配对码生成（保存后端返回的 `token` / `user_id`，后续请求携带 `Authorization: Bearer <token>`）、继续上次审查入口、历史报告列表（按用户过滤，支持刷新校验、状态/风险数/解锁态展示与删除本地及远端任务）。
- `/report/{id}`：轮询 `GET /api/v1/jobs/{id}`，未解锁显示 1 条完整高风险 + 其余锁定 + 总风险数；解锁后按高/中/低分组显示完整风险清单、原文摘录、理由与改法；支持浏览器打印（含打印样式）；可一键删除任务。
- 状态持久化：当前任务、token、历史列表与最近一次 done 报告快照保存在 localStorage；刷新或切换页面后自动恢复并重新校验解锁态；遇到 401/404/网络失败时给出明确提示并保留可用的本地数据（不破坏现有 `cg_token` 等 key 与配对码逻辑）。
- `/checkout`：按任务展示收款码（默认占位图）、输入 `CG-` 前缀兑换码并调用 `POST /api/v1/jobs/{id}/redeem` 解锁，成功后跳回报告；也支持在页内直接进入报告页兑换。
- `/privacy`：隐私政策页（说明数据用途与最小化收集）。

#### Web 测试

```sh
cd web
npm test                 # 自动化单元/集成测试（零依赖，Mock + 假后端）
node tests/real-backend.mjs  # 可选：对真实后端 http://127.0.0.1:8000 做上传→恢复→401→删除联调
node tests/real-analytics-e2e.mjs  # 真实浏览器埋点端到端：headless Chrome 真实 /upload 页选文件并用鼠标点击“开始审查”按钮→报告→解锁→漏斗六步=1（自动起临时后端）
```
- 埋点：统一 M2 事件协议（旧名 `web_open/upload/report/paywall/pay` 仅本地映射为 `visit/upload_start/report_view/paywall_view/checkout_start` 后上报）；`anon_id` 本地随机 128bit、180 天轮换；`upload_start` 在创建任务请求前上报，服务端权威 `upload_success/report_done/unlock` 自动归因；不发送原始 job_id/user_id/IP/合同原文；本地 `cg_events` 仅保留最近 50 条；上报地址 `${API_BASE}/api/v1/events`，可用 `ANALYTICS_ENDPOINT` 覆盖。详见 [docs/analytics.md](docs/analytics.md)。
- 所有页面顶部固定免责声明；文案避免「胜诉」及结果承诺。

## 本地自测

已用本地 Mock 走通并自动化验证：
- Web：上传 → 报告（未解锁 1 条完整 + 4 条锁定）→ 打印 → 收银台（二维码占位图加载 / 无效兑换码报错 / 有效兑换码 `CG-MOCK` 解锁）→ 完整报告；32 位十六进制配对码生成并保存 token/user_id、隐私页、埋点事件、匿名头与事件顺序均通过（`cd web && node tests/run.js`，23 项检查）；`web/tests/server-runtime.test.mjs` 12/12 检查（运行时配置注入、首发价规范化、私有收款码、路径/编码校验与占位图回退）；`node web/tests/browser-order.test.mjs` 通过 headless Chrome 验证桌面/移动端收银台与报告页的退款/联系邮箱披露在付款/解锁操作之前且字号 ≥14px。
- 真实 fetch 鉴权（本地 stub 后端 + 非 Mock 模式）：配对码接口返回并保存 token/user_id → 后续 upload / report / redeem / delete 请求均携带 `Authorization: Bearer <token>`（6/6 检查）。
- 扩展：配对码登录并写入 `chrome.storage.local` → 内置阅读页本地抽取中文 PDF 文本（带 `page_no`）→ 提交任务 → 侧边栏锁定态（1 条完整 + 锁定占位）→ 点击条目跳页高亮 → 内联兑换解锁（`CG-MOCK`）→ 埋点 → 一键删除；含第二个阅读页从存储恢复文本；`trackAsync` 等待上报完成/超时静默与 upload_start 先于创建任务（`node extension/tests/run.js`，4 项通过；小程序 `node miniprogram/tests/run.js`，26 项通过）。
- 真实 FastAPI 后端未在本次自测中启动；功能流程通过内置 Mock 验证，Bearer 头传递另用本地 stub 后端验证，Mock 字段与 API.md v1 保持一致。

## 未实现 / 需要后端或运营配合

- **真实收款码**：仓库仅保留 `web/assets/payment-qr.svg` 占位图，不可扫码支付（真实 `payment-qr.jpg` 已从仓库移除）。上线前由部署层通过 `PAYMENT_QR_URL` + `PAYMENT_QR_FILE` 注入真实收款码，私有文件只按配置的单一 URL 提供且回退占位图；当前未接入支付下单 / 回调 / 订单查询接口，解锁仅依赖兑换码校验。
- **兑换码发行与风控**：由后端或运营侧以 `CG-` 前缀生成并下发；前端只负责提交兑换码并处理成功 / 失败。
- **扩展 OCR**：扩展只处理可提取文本的 PDF；图片与扫描件按提示到 Web 上传，由后端 OCR / 解析。
- **真实后端联调**：需确认后端 CORS、鉴权与字段细节（见下节）；后端整改在独立 `contract-guard` 仓库进行。
- **可选导出**：`GET /api/v1/jobs/{id}/export?format=md|docx` 为 API.md 后续可选，未实现。
- **小程序 / `wx-login`**：不在本 worker 范围内，前端未实现小程序；Web 页不使用 `wx-login`。

## 与 API.md 的对应关系 / 后端配合事项

### 已对接接口
- `GET /api/v1/health`：两端 API 客户端均已封装，供后续联调探活使用（当前页面未主动调用）。
- `POST /api/v1/auth/pair-code`：`{code, expires_at, token, user_id}`；`code` 为 32 位十六进制一次性配对码（128bit 熵，旧 8 位码已由后端迁移作废），`token` / `user_id` 用于 Web 保存登录态；`expires_at` 需为可被 JS `Date` 解析的 ISO 8601 字符串（缺省时前端按 5 分钟倒计时兜底）。
- `POST /api/v1/auth/pair`：请求 `{code}`，响应 `{token, user_id}`。
- `POST /api/v1/jobs`：Web 传 multipart `file`；扩展传 multipart `text_payload`（JSON 字符串 `{"blocks":[{"page_no":1,"text":"..."}],"filename":"..."}`）。期望 `202` 且响应含 `job_id`。
- `GET /api/v1/jobs/{job_id}`：状态 `queued|parsing|reviewing|done|failed`；`report = {summary:{total_risks,high,medium,low}, unlocked, risks:[{id,rule_id,level,title,quote,page_no,reason,fix,locked?}]}`。扩展和 Web 都依赖 `report.summary.total_risks` 显示总风险数、`report.unlocked` 判断解锁状态；未解锁时请按契约仅返回 1 条完整高风险，其余条目 `quote/reason/fix` 为空并置 `locked:true`（前端也兼容只返回 1 条完整条目、其余锁定占位由前端生成）。
- `POST /api/v1/jobs/{job_id}/redeem`：请求 `{code}`，响应 `{unlocked:true}`；非 2xx 的 `detail/message/error` 会作为错误文案显示。
- `DELETE /api/v1/jobs/{job_id}`：响应 `{deleted:true}`（任意 2xx 视为成功）。

### 鉴权与 CORS 注意事项
- 前端在存在 token 时统一带 `Authorization: Bearer <token>`；`/upload`、`/report/{id}`、`/redeem`、`DELETE` 的请求均由统一的 API 封装附带 Bearer token（Web 的 token 来自配对码接口返回值或扩展通过 URL fragment 传入，扩展的 token 来自 `/auth/pair`）。配对 / 生成配对码接口不应强制要求 Bearer。扩展与 Web 通过同一个 token 共享登录态与已解锁权益，请后端保证 `/pair-code` 返回的 token 与 `/auth/pair` 用同一配对码换到的 token 属于同一用户，可在两端通用。
- 扩展本地默认仅声明 `http://localhost:8000/*` 与 `http://127.0.0.1:8000/*` host 权限；生产部署用 `extension/scripts/configure.mjs` 注入生产 API origin 并同步 `host_permissions`（不申请 `<all_urls>`）。若后端地址变化未重新注入权限，浏览器会拦截跨域请求；同时需后端 CORS 允许扩展来源（`chrome-extension://<扩展ID>`；生产禁止 `*`；请求不使用 Cookie，仅 Bearer）。
- Web 由 `http://127.0.0.1:5173` 或 `http://localhost:5173` 提供，跨源调用 `http://localhost:8000` 需要后端在 CORS 白名单中允许对应 Web Origin（生产禁止 `*`，同样仅 Bearer）。
- 建议后端对 `/api/v1/jobs`、`/api/v1/jobs/{id}`、`/redeem`、`DELETE` 做任务归属校验；前端未额外传递用户 ID，仅依赖 Bearer token。

### 其他实现说明
- PDF 文本抽取后做 NFKC 归一化再作为 `text_payload` 提交；后端若自建关键词 / 规则匹配，建议也对文本做 NFKC 归一化以兼容包含康熙部首映射的 PDF 字体。
- `page_no` 前端按 1 起始整数处理。
- 上传 / 轮询超时：上传 90–120 秒，轮询间隔约 1.2 秒（Web 最长约 3 分钟；超时会提示失败并可重试）。
- 扩展与 Web 的 Mock 数据互不相通（分别存于 `chrome.storage.local` 与 localStorage）；Mock 仅用于离线演示，不代表后端已联通。
- 扩展 `manifest.json` 已通过静态检查；加载后请以 Edge / Chrome 扩展页面显示的实际权限为准（`storage`、`sidePanel`、`activeTab` 与配置注入的 API host 权限）。
