# @dsh-bridge/plugin-notify (DSH plugin `bridge-notify`)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

A generic engine for IM notifications of business events. **The recipients, each person's notification settings, quiet hours (the hours when notifications are held back) and the material for the text (counts, dates, times) are decided by the business system**
(Bridge protocol `GET /bridge/v1/notifications/for-event/{eventId}?platforms=…`). This plugin decides only "when, from which bot, in how many messages and with what text to send".

## Flow
1. bridge-events hands over notification events: the `notifyTypes` setting, the manifest's `events.<type>.notify`, and the `types` of template modules.
2. The application's `notificationRecipients` → recipients `{userId, identity:{platform, externalId, teamId?, botId?}, template, params, link, quietHours}`.
   Unreachable or 5xx throws (bridge-events retries); 404 is skipped.
3. Per recipient, the DSH storage service (domain `bridge_notify`, table `pending`, key `<eventId>:<userId>`; `<applicationId>|…` for applications other than the default). Redeliveries and re-resolutions are dropped as duplicates.
4. flush (on receipt, at the due time, every `flushIntervalSeconds`, at start-up)
   - **Short digest** (`digestTypes`): the same person and the same type are combined into one message `realtimeSettleSeconds` (15 s) after the last event, or at the latest
     `realtimeDigestSeconds` (2 min) after the first. The params of every event in the batch are passed to the text (counts, monthly totals).
   - **Periodic digest**: `digestWindows.<type>` (minutes; 0 = no digest) → otherwise the manifest's `notify.digestMinutes`.
     Both are capped by `digestMinutes` (default 30 min). `digestMinutes: 0` turns digests off for every type (for testing).
   - **Immediate**: everything else.
   - **Quiet hours**: if the recipient's `quietHours` (their own setting) covers the current time, delivery is postponed until it ends. Types with the manifest's `notify.quiet: exempt` are not postponed. `honorQuietHours: false` is for testing only.
   - Sending (default `deliveryMode: card`): `ctx.dshIm.sendCard({ botId, to: { userId }, card (no buttons), idempotencyKey: notify:<eventId>:<userId> })`.
     A digest uses the largest eventId in the batch for the key. Once a batch has started sending its contents are fixed, and retries use the same key (no double sends). `text` uses `send` to a registered target → sendCard on unknown-target.
   - **Bot**: ① the link's `botId` (only if it is a bot of that application) ② `bots` / `applications.<id>.bots` ③ the registry's `bots` ④ those of `listBots()` that
     the registry resolves to that application. Never sends from another application's bot.
   - **Delivery target priority**: default `DEFAULT_PLATFORM_PRIORITY` (@dsh-bridge/dsh-core: every dsh-im platform except email). Beyond protocol v1's limit of 10, platforms that have a bot come first.
   - **Failures**: exponential backoff, `maxAttempts` times. Where `classifyDeliveryError` (dsh-core) knows the reason — no WeChat conversation context
     (`undeliverable` at once), iLink refusal (undeliverable after `undeliverableRetries` attempts), invalid recipient, bot not connected (normal retries → failed),
     rate limit / LINE monthly cap (waits at least Retry-After, failed in the end) — the result carries the reason (errorCode). Nothing is dropped silently.
5. Results are reported to `notificationDeliveries` as `{userId, eventIds, status: sent|failed|undeliverable, channel, messageRef?, errorCode?}`. Failed reports stay in `reports` and are retried.

## AI secretary text
Every notification has, on line 1, a label — 【ご報告】 (report), 【対応のお願い】 (action requested), 【至急】 (urgent), also 【承認のお願い】 (approval requested) and 【ご相談】 (consultation) — and a subject; then a greeting for the time of day, the facts, ▶ what we ask of you (or 「ご対応は不要です」, "no action needed"),
the link, and the signature 「— <アプリ名> AI 秘書」 ("— <app name> AI secretary"; if the AI employee has a nickname, 「— <呼び名>（<アプリ名> AI 秘書）」, "— <nickname> (<app name> AI secretary)". The nickname comes from the business system's profile
(bridge-apps' `app.aiProfile()`, bridge-persona) and is added to the fixed texts and default instructions of notifications, automatic-task reports and daily reports)
(the frame is @dsh-bridge/dsh-core's `frameMessage` / `noticeCard`). The labels and texts are shown here in Japanese; the frame follows the manifest's `system.locale` (ja / en / zh, default ja), and the greeting uses the manifest's `system.timezone` (default Asia/Tokyo).
How the text is chosen (`src/templates.js`):
1. **Template module** (extension point below): `render(input)` or `templates[<template>]`.
2. **The manifest's templates**: `templates.<template>.description` with `{param}` filled only with numbers, dates and times (anything else becomes "—"), `intent` (info / action / urgent / approval / consult),
   `action` (what we ask of you), and the subject is `events.<type>.label`. In a digest, `{count}` is at least the number of events in the batch.
3. If neither has it, the default (【ご報告】<app name> / "there is a new notice on the business web app").

Business-specific texts (an application's own texts and intent table for its records, invoices, shifts, …) do not go into this plugin. Each application keeps them as a template module.

## Extension point: template modules
```js
// my-app-templates.js (templateModules: [{ module: 'my-app/notify-templates', application: my-app }])
export const types = ['reservation.overdue']            // types to notify even if not in the manifest (also added to the bridge-events subscription)
export const templates = {                               // only the sentence of facts; bridge-notify adds the frame (label, greeting, signature, link)
  'reservation.overdue': ({ count, params, items }) => ({
    // title: "Return deadline passed", text: "There are N reservations past their return deadline.", ask: "Please check under 'Reservations' on the business web app."
    title: '返却期限の超過', text: `返却期限を過ぎた予約が ${count} 件あります。`,
    intent: 'action', ask: '業務 Web の「予約」で確認してください。', due: undefined, note: undefined,  // a value or ({count, params, items}) => value
  }),
}
export function render({ template, type, count, params, items, url, now, signature, manifest, appName, nickname }) {
  // signature is "— <app name> AI 秘書", or "— <nickname>（<app name> AI 秘書）" if the AI employee has a nickname (nickname is the nickname, else '')
  // When you want to build the whole message yourself (e.g. a daily-report event → frameReport(head, lines, { url, now, signature })). Return null to fall through
  return null
}
```
- Loading: the `templateModules` setting (package name, relative / absolute path, file: URL; omit `application` for all applications),
  or `ctx.bridgeNotify.registerTemplates(applicationId | null, module)` from another plugin. Order: application-specific → shared → manifest.
- Helpers: `frameFact` / `frameReport` / `renderManifestMessage` / `absoluteLink` (`@dsh-bridge/plugin-notify/templates`),
  `safe` / `int` / `mmdd` / `hhmm` / `yearMonth` etc. (`@dsh-bridge/plugin-notify/format`: lets through nothing but numbers and date formats).

## The daily report (AI employee) engine (`src/ai-report.js`)
- An employee with a configured role (`aiReportRoles`, default admin / manager) sends 「定時報告 オン / オフ / テスト」 ("daily report on / off / test") in a one-to-one chat with the bot (the keyword is `aiReportCommand`; when left at its default, daily report on / off / test and 定时报告 开启 / 关闭 / 测试 also work. Replies, the default instructions and the fixed report use the language of the application manifest's `system.locale`, `src/messages.js`)
  → a dsh-proactive business alarm in that conversation (cron, `respect_quiet_hours: false`, IM delivery target `deliver_to`). Identity and role checks use that application's API.
- Times: the business system's settings (`{times: [HH:MM], timeZone}`) if the application has `paths.reportSettings`; otherwise the manifest's `reports.*.cron` (the daily ones).
- **Replaceable report template** (the instruction to the AI): `applications.<id>.aiReportPrompt` → `aiReportPrompt` → the instructions of the manifest's `reports.*.playbook` →
  the default instruction (check with the `<namespace>_*` tools and send one message in the 【定時のご報告】 ("scheduled report") form). It is prefixed with `【定時業務報告】` (identifies the alarm).
- `ctx.bridgeNotify.aiReportOwner(sessionId)`: read by bridge-tools' gate so that a report turn uses the person's own delegation (read-only).
- **Recipient guarantees** (registered if dsh-proactive has `setWakeGuard` / `setDeliveryGuard`; vendor/dsh-proactive FORK #14, #15):
  - Right before waking: the person is still employed and linked (that application's identity; for a personal bot, only its owner), it is the same 1:1 conversation, and they hold an `aiReportRoles` role.
    If not, it does not wake (skipped) and stops that conversation's daily report (cancels the alarm and deletes the person's record → `aiReportOwner` becomes null too). If the business API is unreachable, only that run is skipped.
  - Right before sending to IM: the only allowed target is the person's own 1:1 delivery target (`reportTargetId` and the person's bot). The text goes through `aiReportGuard`: `screen` (default; if @dsh-bridge/dsh-core's
    `screenOutboundText` finds amounts, person names with honorifics, contact details such as phone numbers, URLs other than the business web app, overly long text, or health words (`HEALTH_WORDS`), the whole text is replaced with the fixed text) /
    `template` (always the fixed text: 【定時のご報告】, greeting, check it on the business web app's dashboard, link `aiReportLink`, signature) / `off`.
  - IM sends from business alarms other than the daily report: `proactiveDelivery` (`allow` default / `deny`).

## Audience delivery (automatic-task reports)
Registers `ctx.autoTasks.setAudienceDelivery`. The reports of playbook tasks (with `applicationId` and `audience`) are delivered to each recipient of the triggering event (the people that application
resolved; kept 7 days in domain `bridge_notify_audience`) at their linked accounts, from that application's bot, in the AI secretary form (`frameAiText`).
When the recipients are unknown (cron-triggered, or a type that does not notify), it returns `handled: false` (auto-tasks sends to its registered delivery targets).
With `applications.<id>.audienceFallback: none` it returns `handled: true` and sends nothing even when the recipients are unknown (no fallback to fixed delivery targets; `status().audienceSuppressed`).
With `applications.<id>.audienceText: template` the AI's summary is not sent; only a fixed text per state (`audienceTemplate`: needsDecision → 【対応のお願い】<task name>,
failed / done → 【ご報告】<task name>) and the business web app link (`audienceLink`, default `/`) are sent (the recipient may be someone other than the employee who delegated; the summary stays in the DSH automatic-task report).

## Service
- Provides: `ctx.bridgeNotify` — `ready`, `handleEvent(event)`, `flushNow()`, `status()`, `deliverAudience(input)`, `registerTemplates(appId, module)`,
  `aiReportOwner(sessionId)`, `aiReport.{enable, disable, status, fire}(source)`.
- inject: `dshIm` (bridge fork: `to.userId` and `idempotencyKey` for `sendCard`, `claimReplies`, `listTargets` / `createTarget`), `storageDomain`.
- Optional: `bridgeApps`, `bridgeEvents`, `autoTasks`, `dshProactive`.

## Configuration (Config)
`enabled`, `apiUrl` / `serviceToken` / `applicationName` (when there is no registry), `notifyTypes`, `platformPriority`, `bots`, `webUrl` (prefixed to relative links),
`applications.<id>` (`platformPriority` / `bots` / `webUrl` / `aiReportPrompt` / `aiReportRoles` / `aiReportGuard` / `aiReportLink` / `audienceFallback` / `audienceText` / `audienceLink`), `digestTypes`, `digestWindows`, `digestMinutes` (30), `realtimeSettleSeconds` (15),
`realtimeDigestSeconds` (120), `honorQuietHours` (true), `flushIntervalSeconds` (30), `maxAttempts` (8), `retryBaseSeconds` (30), `maxRetrySeconds` (3600),
`undeliverableRetries` (3), `deliveryMode` (card), `templateModules`, `aiReport` (true), `aiReportCommand` (定時報告), `aiReportPrompt`, `aiReportRoles`, `aiReportGuard` (screen), `proactiveDelivery` (allow),
`audienceFallback` / `audienceText` (for all applications; the same keys under `applications.<id>` take precedence; `applicationOptionsFrom(config)`).
Defaults when neither is set: `audienceFallback` (`channels` = fall back to auto-tasks' fixed delivery targets), `audienceText` (`summary` = the AI's summary),
`audienceLink` (`/`), `aiReportLink` (`/`). The framework's profile template sets `audienceFallback: none` and `audienceText: template` at the top level.

Recommended for products (recipient guarantees; `docs/GUIDELINE.en.md` d.8; the values in the profile template): `proactiveDelivery: deny`, `audienceFallback: none` and `audienceText: template`,
`aiReportGuard: screen` (or `template`). Together with dsh-proactive's `deliveryGuard: required` and `modelTools: reclaim`, dsh-auto-tasks'
`restrictDelivery: true` and `mail: false`, and dsh-im's `forwardPluginSources: []`.

Settings for carrying over existing deployments (leave them at the defaults for new deployments):

| Key | Default | Description |
|---|---|---|
| `stateDomain` | `bridge_notify` | Domain name for pending and sent records. Daily reports use `<name>_ai_report`, automatic-task reports `<name>_audience` |
| `apiErrorPrefix` (overridden by `applications.<id>.apiErrorPrefix`) | `api` | errorCode when a send failed on a business API error: `<prefix>_unreachable` / `<prefix>_<HTTP status>` |
| `applications.<id>.audienceSource` | `notification` | Recipients of automatic-task reports: `notification` = record and use the people resolved for that event's notification / `resolve` = have the business system resolve them for each report (when the business system decides things like "exclude people already notified") |
| `aiReportMessages` | {} | Overrides for the replies to daily-report commands (`notLinked` / `role` / `direct` / `noTimes` / `unavailable` / `failed` / `noApplication` / `fired`) |
| `aiReportTargetPrefix` | `bridge-report` | Prefix of the dsh-im delivery target ID for daily reports (`<prefix>-<hash>`) |

## Tests
`node --test --test-isolation=none test/*.test.mjs` — `notify.test.mjs` (immediate, short digest, periodic digest, quiet hours and exempt, restart, idempotency, failures, bots, platforms),
`report.test.mjs` (reasons for non-delivery, the daily report engine), `templates.test.mjs` (template modules, cards), `multi-app.test.mjs` (2 apps, audience delivery, binding of daily reports), `deployment-options.test.mjs` (stateDomain, apiErrorPrefix, audienceSource, daily-report replies and delivery target ID),
`report-guard.test.mjs` (the daily report's wake guard, the send guard and text screening; the fixed text of automatic-task reports, audienceFallback),
`nickname.test.mjs` (the AI employee's nickname in signatures: notifications, automatic-task reports, daily reports; `nickname` / `signature` in template modules).
The fixtures are a fictional equipment-inspection manifest.
