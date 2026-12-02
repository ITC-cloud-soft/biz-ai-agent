# @dsh-bridge/plugin-events（DSH 插件 `bridge-events`）

[English](README.md) · [日本語](README.ja.md) · **简体中文**

拉取业务应用的事件流（Bridge 协议 `GET /bridge/v1/events?after=&limit=`），分发给 DSH 内的接收方（bridge-* 插件、dsh-auto-tasks）。

## 行为
- **每个应用一路**拉取（跟随 registry `ctx.bridgeApps` 中应用的增减；没有 registry 时使用插件配置中的那一个）。路由为该应用的 `paths.events`。
- 分发的事件都带上拉取来源应用的 **`applicationId`**（覆盖业务系统写在正文里的值，因此是可信的值）。
- 游标、处理数和 dead letter **每处理一条就保存**到 DSH 的存储服务（domain `bridge_events` 的 global）：默认应用放在顶层，其他应用放在 `applications[<id>]`。
- **至少一次**：游标只推进到最后一条成功的事件。失败时指数退避（`pollIntervalSeconds` → `maxBackoffSeconds`），
  同一事件失败 `maxAttemptsPerEvent` 次后记入 dead letter（保留最近 20 条）并跳过。一个应用出故障不会影响其他应用。
- 分发规则
  - `approval.requested` / `approval.decided` / `approval.expired` → `subscribe()` 注册的接收方（bridge-approvals）。接收方尚未注册时视为失败（避免因启动顺序竞争而漏掉）。
  - `sns_identity.unlinked` → bridge-identity（必须有接收方，不交给 autoTasks）。
  - 通知事件：配置 `notifyEvents` 中的类型，以及 manifest 声明为 `events.<type>.notify` 的类型（`manifestNotify`）→ 交给通知接收方（bridge-notify，
    `subscribeManifestNotify`），随后也交给 autoTasks。接收方未注册时，只在启动后 `notifyGraceSeconds` 内视为失败，之后只交给 autoTasks。
    同一个 handler 既按类型订阅又订阅了 manifest 通知时，只投递一次。
  - 其他事件 → `ctx.autoTasks.emit(type, event, dedupeKey, { applicationId, eventId, matchUnscoped })`。dedupeKey 对默认应用为
    `event.id`，对其他应用为 `<applicationId>:<event.id>`。带 applicationId 的任务只由同一应用的事件触发，不带的任务（profile 的
    模板）只由默认应用的事件触发。没有 autoTasks 时记日志后跳过（游标照常推进）。
- **playbook 部署**：把 manifest 的 `playbooks`（事件触发）用 `ctx.autoTasks.deployPlaybooks(applicationId, playbooks, {version, applicationName})`
  部署为自动任务（新建的保持停用）。只在 manifest 版本变化时执行。`deployPlaybooks: all | others | none`。
- 存储服务无法打开时，游标保存在内存中继续运行，并返回 `persistent: false`。

## 服务
- 提供：`ctx.bridgeEvents` — `subscribe(types, handler)` → 取消订阅函数、`subscribeManifestNotify(handler)`、`status()`（默认应用的游标、
  处理数、最近的错误、连续失败次数、dead letter，以及 `applications.<id>` 和 `dispatch` 的统计）、`pollNow(applicationId?)`、`pollAll()`、`ready`。
- inject：`storageDomain`。可选：`bridgeApps`、`autoTasks`。

## 配置（Config）
`enabled`（true）、`apiUrl` / `serviceToken` / `applicationName`（没有 registry 时）、`pollIntervalSeconds`（5）、`maxBackoffSeconds`（300）、
`batchSize`（100，最大 500）、`maxAttemptsPerEvent`（8）、`notifyEvents`（[]）、`manifestNotify`（`all` / `others` / `none`，默认 all）、
`notifyGraceSeconds`（120）、`deployPlaybooks`（`all` / `others` / `none`，默认 all）。
`stateDomain`（默认 `bridge_events`）：保存游标的 domain 名。只在接手以其他名称运行过的部署的游标和 dead letter 时才修改
（例如：迁移前自研插件保存在 `<name>_events` 中；不会重新投递）。
如果默认应用的通知类型不按 manifest、而按自己的列表处理（例如以 profile 模板为准时），
请设置 `manifestNotify: others` 加 `notifyEvents`，以及 `deployPlaybooks: others`。

## 扩展点
- 接收方：`subscribe(types, handler)` / `subscribeManifestNotify(handler)`（任何插件均可）。
- 组件：export 了 `createEventPump` / `createDispatcher` / `createStateStores` / `deployApplicationPlaybooks` / `manifestNotifies`。

## 测试
`node --test --test-isolation=none test/*.test.mjs` — `events.test.mjs`（游标、at-least-once、dead letter、退避、等待通知接收方）、
`multi-app.test.mjs`（两个应用、按应用的路由和游标、manifest 通知、playbook 部署、不重复投递）。fixture 是虚构的设备点检 manifest。
