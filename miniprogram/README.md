# 合同避坑审查 · 微信小程序（MVP）

原生微信小程序（WXML / WXSS / JS，无框架、无构建步骤），个人主体工具类目，最小可用流程：
首页 → 上传（PDF/图片，可多图）→ 轮询解析/审查 → 报告（免费 1 条高风险完整 + 其余锁定）→ 兑换码解锁 → 一键删除。
所有接口调用集中在 `utils/api.js`，API 地址在 `config.js` 配置。

## 一、微信开发者工具导入步骤

1. 打开「微信开发者工具」→ 导入项目。
2. **导入目录选择本仓库的 `miniprogram/`**（即包含 `project.config.json`、`app.json` 的那一层，不是仓库根目录）。
3. AppID 替换：`miniprogram/project.config.json` 中 `"appid": "touristappid"` 是占位值。
   - 仅本地界面/Mock 演示：保留 `touristappid`（游客模式）即可。
   - 真实 `wx.login` 与真机调试：在开发者工具导入界面或 `project.config.json` 中替换成你自己的小程序 AppID。
4. 本地编译时在「详情 → 本地设置」勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」（`project.config.json` 已设 `urlCheck: false`）。
5. 真机 / 体验版 / 正式版：`miniprogram/config.js` 的 `apiBase` 必须换成 **微信公众平台已配置的 HTTPS 合法域名**（如 `https://api.example.com`），不能是 `http://localhost:8000`。
6. 后端服务默认 `http://localhost:8000`（见仓库根目录 `API.md`）。无后端时把 `config.js` 的 `useMock` 改为 `true`，或在首页底部点击「演示模式」切换，无需改代码。

## 二、目录结构

```
miniprogram/
├── app.js / app.json / app.wxss     # 入口：来源参数采集、静默登录、全局样式
├── config.js                        # API base、Mock 开关、轮询参数、客服微信、埋点地址
├── project.config.json              # 开发者工具项目配置（appid 占位 touristappid）
├── sitemap.json
├── utils/
│   ├── api.js                       # 业务 API 封装（createJob/getJob/redeemJob/deleteJob/health）
│   ├── http.js                      # wx.request / wx.uploadFile、统一错误解析
│   ├── auth.js                      # wx.login → /api/v1/auth/wx-login 换 token，存 storage
│   ├── mock.js                      # Mock 数据与任务状态机（离线演示）
│   ├── env.js                       # Mock 开关（本地覆盖 > config.useMock）
│   ├── storage.js                   # 本地存储安全封装
│   ├── report.js                    # 报告视图转换（未解锁仅 1 条完整 + 锁定数）
│   ├── poll.js                      # 任务状态轮询
│   └── tracker.js                   # scene / UTM 来源采集 + 埋点（console / trackUrl）
├── pages/
│   ├── index/                       # 首页：用途、免费额度、免责声明、上传/兑换码/隐私入口
│   ├── upload/                      # 上传：选择文件/图片、隐私确认、上传进度、状态轮询
│   ├── report/                      # 报告：summary、风险清单、锁定占位、兑换解锁、删除
│   ├── redeem/                      # 兑换码入口（可填写报告编号直接兑换，或暂存后上传自动预填）
│   └── privacy/                     # 隐私政策
└── tests/
    ├── run.js                       # 纯 JS 单测（node miniprogram/tests/run.js）
    └── real_server.js               # 真实异步后端集成验证（需启动 uvicorn，见下）
```

## 三、每页手动验证步骤（Mock 模式，无需后端）

先在首页底部点击「当前：连接后端 · 点击切换」切到「演示模式（Mock）」；或直接设置 `config.js` `useMock: true`。

1. **首页 `pages/index/index`**
   - 检查展示：用途说明 3 步、免费额度提示（1 条高风险）、黄色隐私提醒（涂黑证件/电话/门牌/签名）、免责声明「AI 辅助参考，不构成法律意见」、上传/输入兑换码/隐私政策入口。
   - 点击「隐私政策」能进入隐私政策页并返回；点击底部 Mock 开关能切换并重启。
2. **上传页 `pages/upload/upload`**
   - 点击「选择 PDF / 文件」或「拍照 / 选图片」，选择 PDF/图片（最多 9 个，单个超过 20MB 会被忽略并提示）；列表可预览图片、可移除。
   - 未勾选隐私确认时点「开始审查」应弹出涂黑敏感信息确认框；取消不提交，确认后继续。
   - 点「开始审查」：Mock 下显示上传进度 → 状态依次显示 排队中/解析中/审查中 → 约 4 秒后自动 `redirectTo` 报告页。
   - 真实后端：`wx.uploadFile` POST `/api/v1/jobs`（字段名 `file`），随后轮询 GET `/api/v1/jobs/{job_id}`。停掉后端时选文件上传应提示网络错误。
3. **报告页 `pages/report/report?id=...`**
   - 未解锁：风险总览显示 总 4 / 高 2 / 中 1 / 低 1；只展示 1 条高风险完整卡片（等级徽章、页码、原文摘录、风险理由、修改建议）；其余为 🔒 锁定占位，底部提示还有 N 条锁定；页脚固定免责声明。
   - 解锁：点「输入兑换码解锁」→ 输入任意非空兑换码（真实后端用有效码）→ 提示「解锁成功」→ 自动刷新为 4 条完整风险。
   - 没有兑换码：点「复制客服微信 / 查看收款说明」弹窗展示收款说明，确认后复制客服微信号。
   - 一键删除：点「一键删除本次记录」→ 确认 → 提示已删除并回到首页；再次访问旧报告 id 会提示任务不存在（真实后端为 404）。
   - 直接打开未完成 job（例如审核中）：页面显示解析/审查中并自动轮询，完成后自动展示报告。
4. **兑换码页 `pages/redeem/redeem`**
   - 填兑换码与报告编号：调用 `POST /api/v1/jobs/{id}/redeem`，成功后跳报告页。
   - 只填兑换码不填报告编号：提示已保存兑换码并引导上传；上传完成后进入报告页，兑换码自动预填、解锁区自动展开。
5. **隐私页 `pages/privacy/privacy`**
   - 检查收集范围、用途、涂黑提示、一键删除说明、免责声明、客服微信复制。
6. **来源参数埋点**
   - 编译模式新增自定义参数如 `scene=1047&utm_source=test`，或从带 `scene` 的小程序码进入；控制台应打印 `[track] app_launch` / `page_view` 等，payload 携带 `scene`/`utm_source`；后续 `upload_click`、`upload_submit`、`report_view_locked`、`paywall_view`、`redeem_success`、`report_deleted` 等事件都会带上来源参数。

## 四、纯 JS 单元测试

不需要安装依赖，Node 18+ 直接运行：

```sh
node miniprogram/tests/run.js
```

覆盖：未解锁/已解锁报告视图裁剪与排序、summary 兜底、锁定占位、scene/UTM 解析与合并、Mock 开关、HTTP body 解析与错误抛出、Mock 状态机与解锁/删除流程、轮询 done/failed/超时/stop，以及 `api.createJob` 多文件追加遇 409 → 轮询到 done → 退避重试成功、409 重试超限抛错、最终任务 failed 返回。

### 真实异步服务器集成验证（可选）

单测用假后端驱动；`miniprogram/tests/real_server.js` 用 Node fetch 模拟 `wx.request/wx.uploadFile/wx.login`，直接驱动小程序 `utils/api.js` 请求真实 uvicorn：

```sh
# 在 contract-guard 后端仓库启动（不修改后端代码；使用独立临时库与上传目录）
DEV_AUTH_ENABLED=true ALLOW_MOCK_PAYMENT=true WORKER_INLINE=true OCR_ENABLED=false \
DATABASE_URL='sqlite+pysqlite:////tmp/cg-itest/test.db' UPLOAD_DIR='/tmp/cg-itest/uploads' \
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8137

# 在小程序 worker 目录运行（传入 3 个 PDF 以验证多文件追加）
API_BASE=http://127.0.0.1:8137 node miniprogram/tests/real_server.js a.pdf b.pdf c.pdf
```

脚本跑两个场景：A 正常路径（每次追加前先等上一轮 done）上传 3 个文件并断言最终 `done`、报告可查、可删除；B 用测试钩子跳过追加前等待（可配合后端慢 LLM 让任务停留在 reviewing），强制撞上真实 `409 任务正在处理`，验证自动轮询 + 退避重试后仍合并为同一任务并 `done`（日志会打印 `conflicts`）。

## 五、与 API.md 的对应关系 / 需后端配合点

已按 `API.md` 契约实现，以下 4 点需后端确认或配合：

1. **鉴权头约定**：契约只说明登录返回 `token`，未写明携带方式。小程序默认发送 `Authorization: Bearer <token>`（`utils/http.js`），401 时自动重新 `wx-login` 并重试一次。若后端使用其他头/字段请告知。
2. **多文件上传（逐张追加）**：`wx.uploadFile` 一次只能带一个 `file`，无法在单个 multipart 请求里放多个文件。当前实现与后端一致：第 1 个文件 `POST /api/v1/jobs` 拿到 `job_id`；后续文件复用同一端点并带 `formData.job_id` 追加到同一任务。因后端在 `parsing/reviewing` 阶段会对追加返回 `409 任务正在处理，请稍后再追加文件`（或并发 revision 冲突 `409 任务状态已变化`），`utils/api.js` 的 `createJob` 会：
   - 每次追加前先轮询 `GET /api/v1/jobs/{id}` 直到 `done/failed`（上一轮处理完成）；
   - 追加请求若仍遇 409，则继续轮询到 `done/failed` 后按指数退避重试（`config.js` 可调 `appendPollIntervalMs`、`appendMaxAttempts`、`appendBackoffBaseMs`、`appendBackoffMaxMs`）；超过重试上限抛出带 `statusCode=409` 与 `jobId` 的错误；
   - 全部文件合并完成后再次轮询直到 `done/failed` 才返回：`done` 返回 `{job_id, status:'done', job}`；`failed` 返回 `{job_id, status:'failed', error, job}`；轮询超时抛出 `code='POLL_TIMEOUT'` 且带 `jobId`，上传页会用该 id 允许继续到报告页查看。
3. **未解锁报告字段**：前端按「`locked:true` 的条目隐藏，且最多只展示 1 条完整内容」做双重限制；即便后端未标 `locked` 也只展示 1 条。锁定条目的 `title` 建议留空或返回可展示的规则名，前端占位统一显示「锁定内容 #n」。
4. **登录/环境**：`wx.login` 在游客 appid 下会失败，`config.allowDevLoginFallback` 默认关闭（`false`）；本地开发需要时请在 `config.override.js` 显式设为 `true`，此时会用 `dev_<时间戳>` 作为 code 调 `/api/v1/auth/wx-login`（依赖后端 `DEV_AUTH_ENABLED=true` 的 dev 回落接受任意非空 code）。生产环境不要开启该兜底，应替换真实 AppID 并在 `config.override.js` 配置生产 API 域名。
5. **未实现（超出 MVP）**：`GET /api/v1/jobs/{id}/export` 导出、历史报告列表、微信支付、web-view 外链隐私政策（当前为小程序内置页）、真实收款码图片（以客服微信 + 文案引导替代）。
