# 小程序个人健康数据契约

适用版本 **0.6.0**　·　2026-12-14　·　[项目入口](README.md)　·　[前端架构](docs/diagrams/miniprogram-frontend-architecture.html)

小程序负责查看连接状态、展示记录和提交用户录入的事实。设备数据采集、去重、整理和统计由服务端执行。测量值为 `0` 时保留零，缺失值显示为未知或暂无记录。只记录了部分餐食时，不能把已记录摄入量当作全天总量。

## 页面与读取方式

[页面配置](app.json)把以下三页放在 `packageResearch` 分包。进入设置时可在 Wi-Fi 下预载分包。用户点开页面且已有登录会话时，[导航逻辑](utils/research.js)会在跳转期间发起相应的只读请求。预载代码不会发起授权、同步或写入。

| 页面 | 首屏数据 | 刷新行为 |
| --- | --- | --- |
| [数据来源](packageResearch/data-sources/data-sources.js) | `GET /api/v1/research/catalog?view=sources` 与 `GET /api/v1/oura/status` 并行 | 目录与实时状态分别处理，某一路失败时保留另一路结果 |
| [数据质量](packageResearch/data-quality/data-quality.js) | `GET /api/v1/research/catalog?view=quality` 和最近 7 天的每日状态分开读取 | 下拉刷新目录时带 `fresh=true`。只刷新每日状态时无需重读目录。指标解释和覆盖详情按需展开 |
| [健康记录](packageResearch/health-journal/health-journal.js) | `GET /api/v1/research/records/journal`，默认最近 30 天，首批 50 条 | 按服务端 `next_offset` 追加新行，换日期清空旧分页，手动刷新重读首批 |

[公共请求层](utils/request.js)按登录会话和请求日期隔离缓存。同一请求在途时共享结果，导航完成后有 5 秒的一次性交接窗口。来源和质量目录、轻量每日状态、日志列表首批可复用 30 秒。后续分页和 Oura 实时状态不使用这段复用期。手动刷新跳过已完成的缓存结果。

## 设备连接与同步

- [设置](pages/settings/settings.js)先显示个人资料。已保存的 Polar 授权与实时连接分开显示。设备区域接近视口、用户主动检查或下拉刷新时再做实时检查。
- Oura 状态要求 `connected` 为布尔值。明确未连接时提示重新授权。网络错误、响应格式异常或服务端提示检查失败时显示待检查，避免误判为解绑。
- 用户点击授权后才请求 `GET /api/v1/oura/auth-url`。复制 HTTPS 链接后在手机浏览器完成授权，返回页面重新检查。复制成功只表示链接已写入剪贴板。
- 用户可手动同步 7 天或 30 天，调用 `POST /api/v1/oura/sync?days=…&force=false`。避免并发提交。若响应超时，先检查服务端结果。同步完成时仅在页面可见的情况下刷新来源、当天整理状态和实时连接，离开页面后保留结果提示。

## 每日状态与历史兼容

[研究日期](utils/date.js)使用 UTC+8。轻量查询为 `GET /api/v1/research/days`，参数为 `start`、`end` 和 `quality_only=true`。数据质量页查询当天及此前六天，保存日志后单独查询保存日。

- `materialized=false` 表示尚未整理，`stale=true` 表示已有结果正在更新。出现这两种状态之一时，可见页面每 5 秒检查一次，观察窗口最长 60 秒。隐藏、卸载、读取失败或达到时限时停止自动检查，保留手动刷新。
- `quality.partial_day=true` 表示当天尚未结束。[展示逻辑](utils/research-view.js)分别保留缺失来源和质量提醒。
- 自 [0.4.3](docs/releases/2026-11-01-v0.4.3.md) 起，已移除全天摄入确认与撤销入口。历史 `nutrition_coverage` 记录仍可读，无需重写。旧方案中的档案和模式分析不在当前九个页面内。

## 录入、重试和修正

[表单定义](packageResearch/journal.js)支持体重、血压、饮水、咖啡因、疲劳、症状、用药、补剂和生活事件。日期范围含首尾最多 366 天。血压包含收缩压和舒张压两项。备注保留在本页草稿中，提交时读取最新内容。

1. 保存前校验内容，并在本地记录本次操作的 `external_id` 和待发内容，再调用 `POST /api/v1/research/journal`。
2. 同一内容的并发提交共用同一次保存。结果未知时，保持内容不变再试可复用原操作号。修改内容会生成新操作号。
3. 成功后移除待确认操作、清空已提交表单，失效研究与今日相关缓存。整理仍在排队时只查询进度，避免重发记录。
4. 修正可编辑记录时用 `supersedes_id` 指向上一版。遇到 HTTP 409 时刷新列表，从最新记录重新修正。

## 验证

从项目根目录运行 `node --test tests/research-contract.test.js tests/navigation-performance.test.js`。使用模拟数据检查登录切换、跨日、零与缺失值、分页、超时重试、版本冲突和离开页面。实机授权与真实写入需单独确认。文档、截图及测试记录中不要保存授权链接、个人健康数据或凭证。
