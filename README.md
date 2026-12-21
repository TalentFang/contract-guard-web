# 合同避坑审查 MVP（浏览器扩展 + Web）

本仓库包含浏览器扩展（MV3，Edge / Chrome 同包）与 Web 页（上传 / 报告 / 收银台 / 隐私政策），对接后端 FastAPI API 契约 v1（见 [API.md](API.md)）。默认后端地址 `http://localhost:8000`，可在扩展设置或 Web 配置中修改。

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
- 配置在 `web/assets/config.js`：`API_BASE`（默认 `http://localhost:8000`）、`PAYMENT_QR_URL`（仓库默认空，由 `server.mjs` 在运行时从环境变量 `PAYMENT_QR_URL` 注入；未配置时回退占位图 `/assets/payment-qr.svg`）、`ANALYTICS_ENDPOINT`（默认空，事件只记录控制台 + localStorage `cg_events`）。真实收款码不得提交到仓库，部署示例：`PAYMENT_QR_URL='https://cdn.example.com/pay-qr.png' npm start`。
- 页面右上角「演示模式」可在无后端时切换本地 Mock；也可用 URL 参数 `?mock=1`。演示模式不请求后端，数据保存在浏览器 localStorage。
- 配对码：`/upload` 页点击生成；后端返回 128bit 一次性配对码（`secrets.token_urlsafe(16)`，22 字符，如 `3f9a2c7eQx...`），同时返回 `token` / `user_id`，Web 保存到 localStorage，后续上传 / 报告 / 解锁 / 删除请求自动携带 `Authorization: Bearer <token>`。Mock 模式同样生成 22 字符 base64url 配对码。
- 匿名任务访问令牌：匿名创建任务响应返回 `access_token`，Web 与扩展保存到本地并按 jobId 关联；后续查询 / 报告 / 导出 / 兑换 / 删除统一携带 `X-Job-Token` 请求头（缺失或错误 403）。扩展跳转 Web 收银台时通过 URL fragment 传递 `job_id` / `job_token`。
- Mock 兑换码：`CG-MOCK`（兑换码统一以 `CG-` 开头，仅用于收银台 / 侧边栏解锁；不要与配对码混用）。

### 配对码与兑换码（区分）

| 类型 | 格式 | 用途 | 获取与使用位置 |
| --- | --- | --- | --- |
| 配对码 | 128bit / 22 字符 base64url，如 `3f9a2c7eQx...`（Mock 同） | 扩展登录配对，一次性、带有效期 | Web `/upload` 生成（同时 Web 自动保存 token）→ 扩展侧边栏「配对码登录」粘贴 |
| 兑换码 | `CG-` 前缀，如 Mock 演示 `CG-MOCK`；真实码由后端/运营发放 | 解锁完整审查报告 | Web `/checkout` 或扩展侧边栏「输入兑换码」 |

## 加载扩展（Edge / Chrome 开发者模式）

1. Edge 打开 `edge://extensions`（Chrome 打开 `chrome://extensions`），开启「开发人员模式 / Developer mode」。
2. 点击「加载解压缩的扩展 / Load unpacked」，选择本仓库的 **`extension/`** 目录（即包含 `manifest.json` 的那层）。
3. 点击工具栏的扩展图标打开侧边栏（side panel），再点「打开阅读页」进入内置 pdf.js 阅读页，选择或拖入合同 PDF。
4. 扩展「设置」中可配置后端地址（默认 `http://localhost:8000`）、Web 地址（默认 `http://127.0.0.1:5173`）和演示模式（Mock）。
5. 配对登录：Web `/upload` 生成 128bit / 22 字符配对码，并保存后端返回的 `token` / `user_id` → 扩展侧边栏粘贴配对码换 token，token 保存在 `chrome.storage.local`。Mock 模式下扩展同样生成 / 接受 22 字符 base64url 配对码。

权限仅申请 `storage`、`sidePanel`、`activeTab`；`host_permissions` 仅 `http://localhost:8000/*` 与 `http://127.0.0.1:8000/*`，未申请 `<all_urls>` 或 `file://`。

## 已实现

### 扩展 `extension/`
- MV3 manifest：`permissions: [storage, sidePanel, activeTab]`，严格 CSP `script-src 'self'`，pdf.js 及 cmaps 本地打包。
- 内置阅读页：文件选择 / 拖拽 PDF → 本地 pdf.js 抽文本，按页生成 `{blocks:[{page_no,text}], filename}` → `POST /api/v1/jobs` 的 `text_payload` 字段。扫描件 / 无文本 PDF 会提示改用 Web 上传。
- PDF 文本做 NFKC 归一化后提交，规避部分中文字体把汉字映射为康熙部首（如 `⾦`/`⽅`）导致关键词无法匹配的问题。
- sidePanel：风险清单按高/中/低展示，含页码、原文摘录、风险理由、修改建议；未解锁时仅展示 1 条完整高风险 + 总风险数，其余显示锁定占位；内联兑换码解锁；一键删除（`DELETE /api/v1/jobs/{id}`）。
- 点击风险条目向阅读页发消息，按 quote 归一化匹配（忽略空白/标点/全半角/大小写差异）→ 自动跳页并高亮原文。
- 配对码登录、设置、错误提示、空状态；打开 Web 收银台 / 上传页时通过 URL fragment 传递 token、API 地址、Mock 开关与当前匿名任务的 `job_id` / `job_token`（与 Web 共用登录态且匿名任务可继续访问，fragment 不发送到服务端）。
- 最小埋点：`install`、`pair`、`upload`、`report`、`paywall`、`pay`（控制台 + `chrome.storage.local` 的 `cg_events`，最多 100 条，不采集合同原文）。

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
```
- 埋点：`web_open`、`upload`、`report`、`paywall`、`pay`（控制台 + localStorage `cg_events`，最多 200 条，可选 `ANALYTICS_ENDPOINT` 上报）。
- 所有页面顶部固定免责声明；文案避免「胜诉」及结果承诺。

## 本地自测

已用本地 Mock 走通并自动化验证：
- Web：上传 → 报告（未解锁 1 条完整 + 4 条锁定）→ 打印 → 收银台（二维码占位图加载 / 无效兑换码报错 / 有效兑换码 `CG-MOCK` 解锁）→ 完整报告；128bit 配对码生成并保存 token/user_id、匿名任务令牌同步、隐私页、埋点事件、运行时收款码注入与回退均通过自动化测试（`npm test`，17/17 检查）。
- 真实 fetch 鉴权（本地 stub 后端 + 非 Mock 模式）：配对码接口返回并保存 token/user_id → 后续 upload / report / redeem / delete 请求均携带 `Authorization: Bearer <token>`（6/6 检查）。
- 扩展：配对码登录并写入 `chrome.storage.local` → 内置阅读页本地抽取中文 PDF 文本（带 `page_no`）→ 提交任务 → 侧边栏锁定态（1 条完整 + 锁定占位）→ 点击条目跳页高亮 → 内联兑换解锁（`CG-MOCK`）→ 埋点 → 一键删除；含第二个阅读页从存储恢复文本（20/20 检查）。
- 真实 FastAPI 后端未在本次自测中启动；功能流程通过内置 Mock 验证，Bearer 头传递另用本地 stub 后端验证，Mock 字段与 API.md v1 保持一致。

## 未实现 / 需要后端或运营配合

- **真实收款码**：`web/assets/payment-qr.svg` 仅为占位图，不可扫码支付；仓库不保存真实收款码。部署时通过环境变量 `PAYMENT_QR_URL` 注入（`server.mjs` 在 `/assets/config.js` 运行时注入），也可使用后端受鉴权接口返回动态码；当前未接入支付下单 / 回调 / 订单查询接口，解锁仅依赖兑换码校验。注意：历史提交中曾包含真实收款码，需按清理方案处理 git 历史。
- **兑换码发行与风控**：由后端或运营侧以 `CG-` 前缀生成并下发；前端只负责提交兑换码并处理成功 / 失败。
- **扩展 OCR**：扩展只处理可提取文本的 PDF；图片与扫描件按提示到 Web 上传，由后端 OCR / 解析。
- **真实后端联调**：需确认后端 CORS、鉴权与字段细节（见下节）。本次未修改后端仓库。
- **可选导出**：`GET /api/v1/jobs/{id}/export?format=md|docx` 为 API.md 后续可选，未实现。
- **小程序 / `wx-login`**：`miniprogram/` 已包含完整小程序入口；默认配置不含真实客服微信与生产域名，部署时使用 `miniprogram/config.override.js`（不入库，参考 `config.override.example.js`）覆盖 `customerWechat`、`apiBase` 等字段，并在微信公众平台配置 HTTPS 合法域名、生产关闭 `allowDevLoginFallback`。

## 与 API.md 的对应关系 / 后端配合事项

### 已对接接口
- `GET /api/v1/health`：两端 API 客户端均已封装，供后续联调探活使用（当前页面未主动调用）。
- `POST /api/v1/auth/pair-code`：`{code, expires_at, token, user_id}`；`code` 为 128bit / 22 字符 base64url 一次性配对码（`secrets.token_urlsafe(16)`），`token` / `user_id` 用于 Web 保存登录态；`expires_at` 需为可被 JS `Date` 解析的 ISO 8601 字符串（缺省时前端按 5 分钟倒计时兜底）。
- `POST /api/v1/auth/pair`：请求 `{code}`，响应 `{token, user_id}`。
- `POST /api/v1/jobs`：Web 传 multipart `file`；扩展传 multipart `text_payload`（JSON 字符串 `{"blocks":[{"page_no":1,"text":"..."}],"filename":"..."}`）。期望 `202` 且响应含 `job_id`。
- `GET /api/v1/jobs/{job_id}`：状态 `queued|parsing|reviewing|done|failed`；`report = {summary:{total_risks,high,medium,low}, unlocked, risks:[{id,rule_id,level,title,quote,page_no,reason,fix,locked?}]}`。扩展和 Web 都依赖 `report.summary.total_risks` 显示总风险数、`report.unlocked` 判断解锁状态；未解锁时请按契约仅返回 1 条完整高风险，其余条目 `quote/reason/fix` 为空并置 `locked:true`（前端也兼容只返回 1 条完整条目、其余锁定占位由前端生成）。
- `POST /api/v1/jobs/{job_id}/redeem`：请求 `{code}`，响应 `{unlocked:true}`；非 2xx 的 `detail/message/error` 会作为错误文案显示。
- `DELETE /api/v1/jobs/{job_id}`：响应 `{deleted:true}`（任意 2xx 视为成功）。

### 鉴权与 CORS 注意事项
- 前端在存在 token 时统一带 `Authorization: Bearer <token>`；`/upload`、`/report/{id}`、`/redeem`、`DELETE` 的请求均由统一的 API 封装附带 Bearer token（Web 的 token 来自配对码接口返回值或扩展通过 URL fragment 传入，扩展的 token 来自 `/auth/pair`）。匿名任务创建响应返回 `access_token`，前端按 jobId 持久化并在 `/jobs/{id}` 查询/报告、导出、`/redeem`、`DELETE` 上附带 `X-Job-Token`。配对 / 生成配对码接口不应强制要求 Bearer。扩展与 Web 通过同一个 token 共享登录态与已解锁权益，请后端保证 `/pair-code` 返回的 token 与 `/auth/pair` 用同一配对码换到的 token 属于同一用户，可在两端通用。
- 扩展仅声明了 `http://localhost:8000/*` 和 `http://127.0.0.1:8000/*` 两个 host 权限（按任务约束不申请额外 host 权限）。如果后端部署到其他地址并在扩展「设置」里修改 API 地址，需要后端 CORS 允许扩展来源（`chrome-extension://<扩展ID>`，或允许 `*`；请求不使用 Cookie，仅 Bearer），否则浏览器会拦截扩展的跨域请求；若后端无法放行 CORS，则需协调是否允许新增该地址的 host 权限。
- Web 由 `http://127.0.0.1:5173` 或 `http://localhost:5173` 提供，跨源调用 `http://localhost:8000` 需要后端在 CORS 白名单中允许对应 Web Origin（或允许 `*`，同样仅 Bearer）。
- 建议后端对 `/api/v1/jobs`、`/api/v1/jobs/{id}`、`/redeem`、`DELETE` 做任务归属校验；前端未额外传递用户 ID，仅依赖 Bearer token。

### 其他实现说明
- PDF 文本抽取后做 NFKC 归一化再作为 `text_payload` 提交；后端若自建关键词 / 规则匹配，建议也对文本做 NFKC 归一化以兼容包含康熙部首映射的 PDF 字体。
- `page_no` 前端按 1 起始整数处理。
- 上传 / 轮询超时：上传 90–120 秒，轮询间隔约 1.2 秒（Web 最长约 3 分钟；超时会提示失败并可重试）。
- 扩展与 Web 的 Mock 数据互不相通（分别存于 `chrome.storage.local` 与 localStorage）；Mock 仅用于离线演示，不代表后端已联通。
- 扩展 `manifest.json` 已通过静态检查；加载后请以 Edge / Chrome 扩展页面显示的实际权限为准（仅 `storage`、`sidePanel`、`activeTab` 与上述两个 localhost host 权限）。
