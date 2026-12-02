# @dsh-bridge/plugin-notify（DSH 插件 `bridge-notify`）

[English](README.md) · [日本語](README.ja.md) · **简体中文**

业务事件 IM 通知的通用引擎。**接收人、本人的通知设置、免打扰时段（暂缓通知的时间段）以及文案的素材（件数、日期、时刻）都由业务系统决定**
（Bridge 协议 `GET /bridge/v1/notifications/for-event/{eventId}?platforms=…`）。本插件只负责“何时、用哪个机器人、分几条、用什么文案发送”。

## 流程
1. bridge-events 转交通知事件：配置 `notifyTypes`、manifest 的 `events.<type>.notify`、文案模块的 `types`。
2. 该应用的 `notificationRecipients` → 接收人 `{userId, identity:{platform, externalId, teamId?, botId?}, template, params, link, quietHours}`。
   连不上或 5xx 时 throw（由 bridge-events 重试），404 则跳过。
3. 按接收人存入 DSH 的存储服务（domain `bridge_notify`，table `pending`，键 `<eventId>:<userId>`，非默认应用为 `<applicationId>|…`）。重复投递、重复解析按重复项丢弃。
4. flush（收到事件时、到期时刻、每 `flushIntervalSeconds`、启动时）
   - **短时汇总发送**（`digestTypes`）：同一个人、同一种类，在最后一个事件后 `realtimeSettleSeconds`（15 秒）、最迟在第一个事件后
     `realtimeDigestSeconds`（2 分钟）合成 1 条。批次中所有事件的 params 都传给文案（件数、月度汇总）。
   - **定期汇总发送**：`digestWindows.<type>`（分钟；0 = 不汇总）→ 没有则用 manifest 的 `notify.digestMinutes`。
     两者都以 `digestMinutes`（默认 30 分钟）封顶。`digestMinutes: 0` 表示所有种类都不汇总（用于验证）。
   - **即时**：其余情况。
   - **免打扰时段**：如果当前处于接收人的 `quietHours`（本人设置）时间段内，则推迟到时段结束。manifest 中 `notify.quiet: exempt` 的种类不推迟。`honorQuietHours: false` 仅用于验证。
   - 发送（默认 `deliveryMode: card`）：`ctx.dshIm.sendCard({ botId, to: { userId }, card（无按钮）, idempotencyKey: notify:<eventId>:<userId> })`。
     汇总发送时，键中的 eventId 使用批次中最大的 eventId。一旦开始发送，批次的构成就固定下来，重试也使用同一个键（不会重复发送）。`text` 模式向已注册的投递目标 `send` → 遇到 unknown-target 则改用 sendCard。
   - **机器人**：① 关联信息中的 `botId`（仅当它是该应用的机器人时）② `bots` / `applications.<id>.bots` ③ registry 的 `bots` ④ `listBots()` 中
     经 registry 解析为该应用的机器人。不会用其他应用的机器人发送。
   - **投递目标的优先顺序**：默认为 `DEFAULT_PLATFORM_PRIORITY`（@dsh-bridge/dsh-core；dsh-im 的全部平台，email 除外）。超过协议 v1 的上限 10 个时，优先有机器人的平台。
   - **失败**：指数退避，最多 `maxAttempts` 次。`classifyDeliveryError`（dsh-core）能识别原因的情况——WeChat 没有会话上下文
     （立即 `undeliverable`）、iLink 拒绝（`undeliverableRetries` 次后 undeliverable）、收件人无效、机器人未连接（正常重试 → failed）、
     限流 / LINE 月度上限（至少等待 Retry-After，最终 failed）——会附带原因（errorCode）。不会悄悄丢弃。
5. 将结果报告给 `notificationDeliveries`：`{userId, eventIds, status: sent|failed|undeliverable, channel, messageRef?, errorCode?}`。报告失败时留在 `reports` 中重试。

## AI 秘书的文案
每条通知的第 1 行是标签——【ご報告】（报告）、【対応のお願い】（请处理）、【至急】（紧急），以及【承認のお願い】（请审批）、【ご相談】（商量）——和标题，然后是按时段的问候语、事实、▶ 希望对方做的事（或「ご対応は不要です」，即“无需处理”）、
链接、署名「— <アプリ名> AI 秘書」（“— <应用名> AI 秘书”；AI 员工有称呼时为「— <呼び名>（<アプリ名> AI 秘書）」，即“— <称呼>（<应用名> AI 秘书）”。称呼取自业务系统的资料
（bridge-apps 的 `app.aiProfile()`、bridge-persona），会加到通知、自动任务报告、定时报告的固定文案和默认指示中）
（框架是 @dsh-bridge/dsh-core 的 `frameMessage` / `noticeCard`）。这里的标签和文案以日语列出；框架跟随 manifest 的 `system.locale`（ja / en / zh，默认 ja），问候语按 manifest 的 `system.timezone`（默认 Asia/Tokyo）判断时段。
文案的决定方式（`src/templates.js`）：
1. **文案模块**（见下方扩展点）：`render(input)` 或 `templates[<template>]`。
2. **manifest 的 templates**：`templates.<template>.description` 中的 `{param}` 只用数值、日期、时刻填充（其他填“—”），`intent`（info / action / urgent / approval / consult）、
   `action`（希望对方做的事），标题用 `events.<type>.label`。汇总发送时，`{count}` 不小于批次的件数。
3. 两者都没有时使用默认文案（【ご報告】<应用名> / “业务 Web 有新的通知”）。

业务特有的文案（某个应用针对其记录、请款、排班等的文案和意图表）不放进本插件，由各应用以文案模块的形式自行持有。

## 扩展点：文案模块
```js
// my-app-templates.js（templateModules: [{ module: 'my-app/notify-templates', application: my-app }]）
export const types = ['reservation.overdue']            // 即使 manifest 中没有也要通知的种类（也会加入 bridge-events 的订阅）
export const templates = {                               // 只写事实的句子。框架（标签、问候语、署名、链接）由 bridge-notify 添加
  'reservation.overdue': ({ count, params, items }) => ({
    // title：“超过归还期限”，text：“有 N 条预约已超过归还期限。”，ask：“请在业务 Web 的「预约」中确认。”
    title: '返却期限の超過', text: `返却期限を過ぎた予約が ${count} 件あります。`,
    intent: 'action', ask: '業務 Web の「予約」で確認してください。', due: undefined, note: undefined,  // 值，或 ({count, params, items}) => 值
  }),
}
export function render({ template, type, count, params, items, url, now, signature, manifest, appName, nickname }) {
  // signature 为「— <アプリ名> AI 秘書」，AI 员工有称呼时为「— <呼び名>（<アプリ名> AI 秘書）」（nickname 是称呼，没有则为 ''）
  // 想自己组装整条消息时使用（例：定时报告的事件 → frameReport(head, lines, { url, now, signature })）。返回 null 则交给下一个
  return null
}
```
- 加载：配置 `templateModules`（包名、相对 / 绝对路径、file: URL；省略 `application` 表示所有应用），
  或由其他插件调用 `ctx.bridgeNotify.registerTemplates(applicationId | null, module)`。顺序：应用专用 → 通用 → manifest。
- 辅助函数：`frameFact` / `frameReport` / `renderManifestMessage` / `absoluteLink`（`@dsh-bridge/plugin-notify/templates`），
  `safe` / `int` / `mmdd` / `hhmm` / `yearMonth` 等（`@dsh-bridge/plugin-notify/format`：只放行数值和日期格式）。

## 定时报告（AI 员工）引擎（`src/ai-report.js`）
- 具有指定角色（`aiReportRoles`，默认 admin / manager）的员工，在与机器人的单聊中发送「定時報告 オン / オフ / テスト」（“定时报告 开启 / 关闭 / 测试”）（关键词为 `aiReportCommand`。保持默认时，daily report on / off / test、定时报告 开启 / 关闭 / 测试 也可以。回复、默认指示和固定报告使用应用 manifest 的 `system.locale` 的语言，见 `src/messages.js`）
  → 在该会话中创建 dsh-proactive 的 business 闹钟（cron，`respect_quiet_hours: false`，IM 投递目标 `deliver_to`）。本人确认和角色判定使用该应用的 API。
- 时刻：应用有 `paths.reportSettings` 时使用业务系统的设置（`{times: [HH:MM], timeZone}`），否则使用 manifest 的 `reports.*.cron`（每天的那些）。
- **可替换的报告模板**（给 AI 的指示）：`applications.<id>.aiReportPrompt` → `aiReportPrompt` → manifest 中 `reports.*.playbook` 的 instructions →
  默认指示（用 `<namespace>_*` 工具确认，并以【定時のご報告】（“定时报告”）的格式发 1 条）。开头加上 `【定時業務報告】`（用于识别闹钟）。
- `ctx.bridgeNotify.aiReportOwner(sessionId)`：bridge-tools 的 gate 读取它，以便在报告的轮次中使用本人的委托（只读）。
- **收件人保证**（dsh-proactive 有 `setWakeGuard` / `setDeliveryGuard` 时注册。vendor/dsh-proactive FORK #14、#15）：
  - 唤醒之前：本人仍在职且已关联（该应用的 identity；个人机器人只限其所有者）、是同一个 1:1 会话、并拥有 `aiReportRoles` 中的角色。
    否则不唤醒（skipped），并停止该会话的定时报告（取消闹钟、删除本人的记录 → `aiReportOwner` 也变为 null）。业务 API 连不上时只跳过这一次。
  - 发送到 IM 之前：只能发往本人的 1:1 投递目标（`reportTargetId` 和本人的机器人）。正文经过 `aiReportGuard`：`screen`（默认。@dsh-bridge/dsh-core 的
    `screenOutboundText` 发现金额、带敬称的人名、电话号码等联系方式、业务 Web 以外的 URL、过长的文本、健康相关词（`HEALTH_WORDS`）时，整段替换为固定文案）/
    `template`（始终使用固定文案：【定時のご報告】、问候语、请在业务 Web 的仪表盘查看、链接 `aiReportLink`、署名）/ `off`。
  - 定时报告以外的 business 闹钟向 IM 发送：`proactiveDelivery`（默认 `allow` / `deny`）。

## audience 投递（自动任务的报告）
注册 `ctx.autoTasks.setAudienceDelivery`。把 playbook 任务（带 `applicationId` 和 `audience`）的报告，送到触发事件的每位接收人（由该应用
解析出的人；在 domain `bridge_notify_audience` 中保留 7 天）的关联账号，用该应用的机器人、以 AI 秘书的格式（`frameAiText`）发送。
不知道接收人时（cron 触发、不通知的种类）返回 `handled: false`（由 auto-tasks 发往已注册的投递目标）。
`applications.<id>.audienceFallback: none` 时，即使不知道接收人也返回 `handled: true`，什么都不发（不转给固定投递目标；`status().audienceSuppressed`）。
`applications.<id>.audienceText: template` 时，不发送 AI 的 summary，只发送按状态的固定文案（`audienceTemplate`：needsDecision → 【対応のお願い】<任务名>，
failed / done → 【ご報告】<任务名>）和业务 Web 的链接（`audienceLink`，默认 `/`）（因为接收人可能不是发起委托的员工。summary 保留在 DSH 的自动任务报告中）。

## 服务
- 提供：`ctx.bridgeNotify` — `ready`、`handleEvent(event)`、`flushNow()`、`status()`、`deliverAudience(input)`、`registerTemplates(appId, module)`、
  `aiReportOwner(sessionId)`、`aiReport.{enable, disable, status, fire}(source)`。
- inject：`dshIm`（bridge fork：`sendCard` 的 `to.userId` 与 `idempotencyKey`、`claimReplies`、`listTargets` / `createTarget`）、`storageDomain`。
- 可选：`bridgeApps`、`bridgeEvents`、`autoTasks`、`dshProactive`。

## 配置（Config）
`enabled`、`apiUrl` / `serviceToken` / `applicationName`（没有 registry 时）、`notifyTypes`、`platformPriority`、`bots`、`webUrl`（加在相对链接前面）、
`applications.<id>`（`platformPriority` / `bots` / `webUrl` / `aiReportPrompt` / `aiReportRoles` / `aiReportGuard` / `aiReportLink` / `audienceFallback` / `audienceText` / `audienceLink`）、`digestTypes`、`digestWindows`、`digestMinutes`（30）、`realtimeSettleSeconds`（15）、
`realtimeDigestSeconds`（120）、`honorQuietHours`（true）、`flushIntervalSeconds`（30）、`maxAttempts`（8）、`retryBaseSeconds`（30）、`maxRetrySeconds`（3600）、
`undeliverableRetries`（3）、`deliveryMode`（card）、`templateModules`、`aiReport`（true）、`aiReportCommand`（定時報告）、`aiReportPrompt`、`aiReportRoles`、`aiReportGuard`（screen）、`proactiveDelivery`（allow）、
`audienceFallback` / `audienceText`（面向所有应用；`applications.<id>` 中的同名项优先；`applicationOptionsFrom(config)`）。
两处都不写时的默认值：`audienceFallback`（`channels`＝转给 auto-tasks 的固定投递目标）、`audienceText`（`summary`＝AI 的 summary）、
`audienceLink`（`/`）、`aiReportLink`（`/`）。framework 的 profile 模板在顶层写了 `audienceFallback: none`、`audienceText: template`。

产品中的推荐值（收件人保证；`docs/GUIDELINE.zh-CN.md` d.8；即 profile 模板中的值）：`proactiveDelivery: deny`、`audienceFallback: none`・`audienceText: template`、
`aiReportGuard: screen`（或 `template`）。同时配合 dsh-proactive 的 `deliveryGuard: required`・`modelTools: reclaim`、dsh-auto-tasks 的
`restrictDelivery: true`・`mail: false`，以及 dsh-im 的 `forwardPluginSources: []`。

用于沿用既有部署的配置（新部署保持默认即可）：

| 项目 | 默认值 | 说明 |
|---|---|---|
| `stateDomain` | `bridge_notify` | 待发送和发送记录的 domain 名。定时报告为 `<name>_ai_report`，自动任务的报告为 `<name>_audience` |
| `apiErrorPrefix`（可用 `applications.<id>.apiErrorPrefix` 覆盖） | `api` | 因业务 API 错误导致发送失败时的 errorCode：`<prefix>_unreachable` / `<prefix>_<HTTP status>` |
| `applications.<id>.audienceSource` | `notification` | 自动任务报告的接收人：`notification` = 记录并使用该事件通知时解析出的人 / `resolve` = 每次报告时由业务系统解析（业务系统需要判断“排除已通知的人”等情况时） |
| `aiReportMessages` | {} | 覆盖对定时报告命令的回复（`notLinked` / `role` / `direct` / `noTimes` / `unavailable` / `failed` / `noApplication` / `fired`） |
| `aiReportTargetPrefix` | `bridge-report` | 定时报告在 dsh-im 中的投递目标 ID 前缀（`<prefix>-<hash>`） |

## 测试
`node --test --test-isolation=none test/*.test.mjs` — `notify.test.mjs`（即时、短时汇总发送、定期汇总发送、免打扰时段与 exempt、重启、幂等、失败、机器人、平台）、
`report.test.mjs`（无法送达的原因、定时报告引擎）、`templates.test.mjs`（文案模块、卡片）、`multi-app.test.mjs`（2 个应用、audience 投递、定时报告的关联）、`deployment-options.test.mjs`（stateDomain、apiErrorPrefix、audienceSource、定时报告的回复与投递目标 ID）、
`report-guard.test.mjs`（定时报告的唤醒防护、发送防护与正文检查，自动任务报告的固定文案、audienceFallback）、
`nickname.test.mjs`（署名中的 AI 员工称呼：通知、自动任务报告、定时报告，文案模块的 `nickname` / `signature`）。
fixture 是虚构的设备点检 manifest。
