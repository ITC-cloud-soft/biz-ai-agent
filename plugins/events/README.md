# @dsh-bridge/plugin-events (DSH plugin `bridge-events`)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

Pulls in a business application's event stream (Bridge protocol `GET /bridge/v1/events?after=&limit=`) and hands the events to their receivers inside DSH (bridge-* plugins, dsh-auto-tasks).

## Behavior
- **One intake per application** (follows applications being added to or removed from the registry `ctx.bridgeApps`; without a registry, the single application in the plugin config). The route is that application's `paths.events`.
- Every dispatched event carries the **`applicationId`** of the application it was read from (overwriting any value the business system put in the body, so it can be trusted).
- The cursor, processed counts and dead letters are saved **after every event** in DSH's storage service (the global of domain `bridge_events`): the default application at the top level, the others under `applications[<id>]`.
- **At least once**: the cursor only advances up to the last event that succeeded. Failures back off exponentially (`pollIntervalSeconds` → `maxBackoffSeconds`);
  when the same event has failed `maxAttemptsPerEvent` times, it is recorded as a dead letter (the latest 20 are kept) and skipped. One application going down does not stop the others.
- Routing
  - `approval.requested` / `approval.decided` / `approval.expired` → the receivers registered with `subscribe()` (bridge-approvals). If no receiver is registered yet, the event counts as failed (so nothing is lost to a startup-order race).
  - `sns_identity.unlinked` → bridge-identity (a receiver is required; not passed to autoTasks).
  - Notification events: the types in config `notifyEvents` and the types the manifest declares as `events.<type>.notify` (`manifestNotify`) → passed to the notification receiver (bridge-notify,
    `subscribeManifestNotify`), then to autoTasks as well. If no receiver is registered, the event counts as failed only for `notifyGraceSeconds` after startup; after that it goes to autoTasks only.
    A handler subscribed both by type and to manifest notifications receives the event only once.
  - Everything else → `ctx.autoTasks.emit(type, event, dedupeKey, { applicationId, eventId, matchUnscoped })`. The dedupeKey is `event.id` for the default application
    and `<applicationId>:<event.id>` for the others. Tasks with an applicationId start only on events of the same application; tasks without one (profile
    templates) start only on events of the default application. Without autoTasks the event is logged and skipped (the cursor advances).
- **Playbook deployment**: the manifest's `playbooks` (event-triggered) are deployed as automated tasks with `ctx.autoTasks.deployPlaybooks(applicationId, playbooks, {version, applicationName})`
  (new ones stay disabled). Only when the manifest version changes. `deployPlaybooks: all | others | none`.
- If the storage service cannot be opened, the cursor is kept in memory and the plugin reports `persistent: false`.

## Services
- Provides: `ctx.bridgeEvents` — `subscribe(types, handler)` → an unsubscribe function, `subscribeManifestNotify(handler)`, `status()` (the default application's cursor,
  processed count, latest error, consecutive failures, dead letters, plus `applications.<id>` and the `dispatch` statistics), `pollNow(applicationId?)`, `pollAll()`, `ready`.
- inject: `storageDomain`. Optional: `bridgeApps`, `autoTasks`.

## Configuration (Config)
`enabled` (true), `apiUrl` / `serviceToken` / `applicationName` (when there is no registry), `pollIntervalSeconds` (5), `maxBackoffSeconds` (300),
`batchSize` (100, max 500), `maxAttemptsPerEvent` (8), `notifyEvents` ([]), `manifestNotify` (`all` / `others` / `none`, default all),
`notifyGraceSeconds` (120), `deployPlaybooks` (`all` / `others` / `none`, default all).
`stateDomain` (default `bridge_events`): the domain name the cursor is saved under. Change it only when taking over the cursor and dead letters of a deployment that ran under another name
(e.g. a home-grown plugin from before the migration that saved to `<name>_events`; events are not redelivered).
For a setup where the default application's notification types come from your own list rather than the manifest (e.g. when profile templates are the source of truth),
use `manifestNotify: others` with `notifyEvents`, and `deployPlaybooks: others`.

## Extension points
- Receivers: `subscribe(types, handler)` / `subscribeManifestNotify(handler)` (any plugin).
- Building blocks: `createEventPump` / `createDispatcher` / `createStateStores` / `deployApplicationPlaybooks` / `manifestNotifies` are exported.

## Tests
`node --test --test-isolation=none test/*.test.mjs` — `events.test.mjs` (cursor, at-least-once, dead letters, backoff, waiting for notification receivers),
`multi-app.test.mjs` (two apps, per-app routes and cursors, manifest notifications, playbook deployment, no duplicate delivery). The fixture is a fictional equipment-inspection manifest.
