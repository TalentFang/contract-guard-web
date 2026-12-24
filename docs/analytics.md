# 前端埋点与隐私口径（M2 B 线）

## 统一事件协议

- 上报端点：`POST ${API_BASE}/api/v1/events`（可用 `window.CG_CONFIG.ANALYTICS_ENDPOINT` 覆盖）。
- 请求体：`name`、`event_id`、`anon_id`、`session_id`、`page_path`、`referrer`、顶层 `utm_source/utm_medium/utm_campaign/utm_term/utm_content`、`occurred_at`、`props`、可选 `track_id`（32 hex 随机任务关联键，不是原始 job_id）。
- 客户端白名单：`visit`、`upload_start`、`report_view`、`paywall_view`、`checkout_start`、`error`。旧事件名在本地映射：`web_open→visit`、`upload→upload_start`、`report→report_view`、`paywall→paywall_view`、`pay→checkout_start`。
- 服务端权威事件：`upload_success`（创建任务成功）、`report_done`（报告完成）、`unlock`（兑换/mock 支付解锁）由后端写入并绑定任务 `anon_id`；客户端不得上报这些名称，也不得使用 `srv:` 前缀的 `event_id`。
- 真实 Web 顺序：`visit`（会话首次）→ `upload_start`（`web/assets/upload.js` 实际导入并 `await trackAsync` 等待上报完成）→ 服务端 `upload_success/report_done` → `paywall_view` → 服务端 `unlock`。漏斗时间基准一律为服务端 `created_at`，客户端 `occurred_at` 仅参考不参与排序/日期/窗口计算；`tests/real-analytics-e2e.mjs` 通过 CDP 在真实 `/upload` 页设置文件并用真实鼠标点击“开始审查”按钮验证六步漏斗均为 1（不绕过 upload.js）。
- 匿名标识：`anon_id = anon_<32hex>`，浏览器本地随机生成、无设备指纹，180 天轮换；`session_id = sess_<24hex>`，sessionStorage 会话级。任务相关 API 请求附带 `X-CG-Anon-Id` / `X-CG-Session-Id`，供服务端权威事件归因。
- 隐私底线：事件请求不发送 `Authorization`；不存原始 `job_id`、`user_id`、IP、文件名、合同原文、token；`page_path` 去掉 query/hash，`referrer` 仅保留 `scheme://host`；`props` 仅白名单键；本地 `cg_events` 仅保留最近 50 条调试记录。

## 三端接入

- Web：`web/assets/analytics.js`、`api.js`、`upload.js`、`report.js`、`checkout.js`、`session.js`。
- 扩展：`extension/lib/analytics.js`（`chrome.storage.local` 保存匿名标识；提供 `track` fire-and-forget 与 `trackAsync` 等待/超时静默；sidepanel/reader 在创建任务前 `await trackAsync('upload_start')` 保证服务端时间顺序）。
- 小程序：`miniprogram/utils/tracker.js`（`miniprogram/config.js` 的 `trackUrl` 可配置，默认 `http://localhost:8000/api/v1/events`；上传/报告/兑换页接入；`randomHex` 仅使用 CSPRNG，无安全随机源时 fail-closed 抛错，不回退 `Math.random`）。

## 测试命令

```sh
cd web && node tests/run.js                     # Web 单测（含匿名头、事件顺序、隐私披露）
cd web && node tests/real-analytics-e2e.mjs     # 真实浏览器端到端（headless Chrome + 真实后端 + 漏斗六步=1）
cd .. && node extension/tests/run.js            # 扩展单测
node --test web/tests/server-runtime.test.mjs   # 静态服务运行时配置测试
```

## 隐私披露与待 owner 项

- 小样本抑制（PM 最终 K=5 口径）：K=5 只作用于分组/分桶 cell（summary 的 by_name/by_source/top_utm 与 funnel daily）；任一维度出现 1..4 人的非零小桶时隐藏该维度全部分解（整维置空，`suppressed_dimensions` 标明维度），整体漏斗 steps 与 summary 总计数始终精确可见；不返回任何被抑制小样本人数（无 `suppressed_users`/`suppressed_visit_users`），`suppressed_cells` 仅表示隐藏 cell 数量。后端 summary 返回全部 UTM 桶（不做 top10 截断），尾部小桶计入该维度抑制判断。
- `web/privacy.html` 已说明匿名统计范围、180 天轮换、K=5 小样本抑制与任务删除/过期清除 `job_ref`。
- 隐私页/收银台文案已回写正式信息：运营主体“硅基小馆”、联系邮箱 `904475094@qq.com`、“本服务为虚拟数字服务，仅已解锁的完整报告数字内容不支持退款；购买前请确认需求。本服务由硅基小馆运营；如因我方原因未能交付解锁权益，请通过 904475094@qq.com 联系处理”；后续若调整主体或联系方式需同步更新 Web 与小程序文案。
