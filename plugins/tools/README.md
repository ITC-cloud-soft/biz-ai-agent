# @dsh-bridge/plugin-tools (DSH plugin `bridge-tools`)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

A generic plugin that loads the business tools used by DSH AI employees, each behind a delegation gate. **It never changes business state**: it only
calls GET on the business API and POSTs "proposals", which change nothing until a person adopts them in the business web app. Permissions, approvals,
amounts and audit stay with the business system.

## What it loads (per application)
1. **Read tools generated from the manifest**: the manifest's `tools` entries with `access: read` on `GET <path>` (and `open: true`).
   Arguments are only the manifest's `input` (JSON Schema), path arguments are URL-encoded, and the output is `{ok, data}` (render is cut at 4000 characters).
   Nothing is generated outside the namespace (`<namespace>_*`), for `propose`, or for anything other than GET. Applications with `generateTools: true` in bridge-apps are skipped, because bridge-apps generates them.
   Read tools listed in the manifest's `help.tool` are generated as manual search (dsh-core's help-tool: how 【ご案内】 is rendered, refusing arguments that pass URLs,
   leaving out URLs of screens the asker cannot open. See `@dsh-bridge/help` and `docs/GUIDELINE.md` b.8).
2. **Hand-written tools** (mainly propose tools): `toolModules` (package name or path), or `ctx.bridgeTools.register(appId, factory)` from another plugin.
   **Propose tools from the manifest** (opt in, `generateProposals: true`): an `access: propose` tool on `POST /bridge/v1/proposals` with flat
   arguments (string / integer / number / boolean / enum, `format: date`, `maxLength`, `pattern`) needs no module. The proposal kind is
   `proposalKinds.<tool>` or the naming rule `<ns>_propose_<x>` → `<ns>_<x>` (table-bridge `request_propose_status` → `request_status`).
   A hand-written tool of the same name wins; nested arguments are not generated (bridge-tools logs why). The business system still
   validates every proposal, and a person accepts it.
3. Example: `@dsh-bridge/plugin-tools/examples/equipment-inspection` — equipment inspection's `facility_propose_reschedule` (proposes a new next-inspection date:
   `POST /bridge/v1/proposals {kind: inspection_reschedule, payload: {equipmentId, dueOn, reason?}}`).
   The equipment-inspection read tools (`facility_list_equipment` / `facility_list_overdue`) are generated from the manifest.

Business-specific tools (for example billing, records, plan documents or wording checks) do not belong in this plugin. Write them as tool modules in each
application's own repository and load them with `toolModules`.

## Delegation gate (authorization per call; tools-sdk of @dsh-bridge/dsh-core)
- IM sender: bridge-identity's `forSession(sessionId)` → linked employee → a delegation token from that application's `paths.delegations`
  (cached per (application, sender), refreshed before it expires). Business API calls carry `x-service-token` and `x-delegation-token`.
  On 401 it fetches a new token and retries once; on 404 (link removed) it drops the cache entry and refuses.
- Turns in a group conversation (the sender's `conversationKind` is anything but `direct`): refused by default (`groupChat: deny`; no delegation token is fetched and it does not fall back to `ai-readonly`).
  The refusal tells the model to reply only "業務の内容は個別チャットでお尋ねください。" (ask about business matters in a one-to-one chat). With `groupChat: allow` (in `applications.<id>`, the registry's
  `applications[].groupChat` or the plugin config; the first one set in this order wins), turns run on the delegation of each turn's sender, as before.
- If the conversation's (bot's) application differs from the tool's application, the call is refused (no delegation token is fetched). A token is only ever sent to the application that issued it.
- Conversations with the business web app's AI assistant (bridge-assistant): the employee's own delegation, only during turns the employee sent from the panel.
- Scheduled reports (bridge-notify's `aiReportOwner` and dsh-proactive wakes in business mode): only when the employee enabled them in that conversation; read-only, on the employee's own delegation.
- Automatic tasks (event / schedule turns without an IM sender): only with `unattendedPolicy: delegate` and `unattendedOnBehalfOf` (or the registry's
  `delegation`), and only in conversations registered with auto-tasks. The employee's delegation then allows reads and **only the proposals listed in the
  `source.tools` (the playbook's tools) of that conversation's task**. If no task has `source.tools`, `unattendedDefaultTools` applies (none by default).
- Delegation classes of automatic tasks (the playbook's `delegation` → the task's `source.delegation`; for the run in progress, `ctx.autoTasks.activeRun(sessionId)`;
  outside a run, only when the conversation's tasks have exactly one class): `<class>` runs as the employee in `unattendedDelegates.<class>` (falling back to `unattendedOnBehalfOf`).
  `<class>=each` means **per run, the delegation of the person behind the event that started that run** (the business system issues it in response to `POST delegations {event: {id}}`; the caller cannot
  pick the employee; cached per (application, event)). Only when the installation writes `unattendedDelegates.<class>: each` (install.mjs
  `--auto-task-delegate <class>=each`). Outside a run, in a run without an event, in another application's run, or for an event the business system does not issue a delegation for, the call is refused (it never substitutes the default employee).
  When a task runs on the delegation of an employee whose role is in `unattendedWarnRoles`, a warning is logged once (the task is not stopped).
- Not linked / no sender: refused by default. With `unlinkedPolicy: ai-readonly`, reads only are allowed under the AI's own permissions (mode: ai). Proposals are always refused.
- Read tools can only call GET (writing is for propose tools only). Tokens of employees unlinked via `bridge-identity`'s `onUnlinked` are discarded.

## Services
- Provides: `ctx.bridgeTools` — `ready`, `refresh()`, `register(applicationId, factory | tools)`, `list()` → `[{application, name, access, generated}]`, `gate(applicationId)`.
- inject: `tools` (DSH's tools.register). Optional: `bridgeApps`, `bridgeIdentity`, `bridgeAssistant`, `bridgeNotify`, `dshProactive`, `autoTasks`.

## Config
| Key | Default | Description |
|---|---|---|
| `apiUrl` / `serviceToken` / `applicationName` / `namespace` | — | The single application used when there is no registry |
| `only` | all | IDs of the applications to load tools for |
| `generate` | true | Generate the manifest's read tools |
| `generateProposals` | false | Also generate the manifest's propose tools (flat arguments; `applications.<id>.generateProposals` overrides) |
| `proposalKinds` | {} | `{ <tool name>: <proposal kind> }` for generated propose tools whose name does not follow `<ns>_propose_<x>` |
| `unlinkedPolicy` | deny | `deny` / `ai-readonly` |
| `groupChat` | deny | Whether business tools may be used in group-conversation turns (`deny` / `allow`) |
| `unattendedPolicy` / `unattendedOnBehalfOf` | deny | Delegation for automatic tasks of the default application (others: `applications.<id>` or the registry's `delegation`) |
| `unattendedDelegates` | — | Employee per delegation class `{ <class>: {platform, userId, teamId?} \| each }` (`each` allows per-event delegation for playbooks with `<class>=each`) |
| `unattendedWarnRoles` | [] | Warn once when an automatic task runs on the delegation of an employee with one of these roles |
| `unattendedDefaultTools` | [] | Proposals allowed in automatic tasks without `source.tools` |
| `unattendedTools` | all propose tools | Upper bound of propose tools automatic tasks may use (listed in this order in the refusal message; an empty list means not set). A proposal not listed here is refused even if the playbook's `source.tools` names it |
| `toolKind` | `<app name> tools` | What the tools are called in the refusal message (`… <toolKind> run only on behalf of a linked employee; <hint>`) |
| `denyHints` | `DEFAULT_DENY_HINTS` | Hints in the refusal message `{ linked, noSender }` (e.g. the name of the linking screen in the business web app) |
| `applications.<id>` | {} | Overrides of `unlinkedPolicy` / `groupChat` / `unattendedPolicy` / `unattendedOnBehalfOf` / `unattendedDelegates` / `unattendedWarnRoles` / `unattendedDefaultTools` / `unattendedTools` / `toolKind` / `denyHints` |
| `toolModules` | [] | `[{ module, application? }]`. The module's default export is `(kit) => tools` (`application` may be omitted if the module exports it) |

## Extension point: tool modules
```js
// my-app-tools.js
export const application = 'my-app'
export default (kit) => [
  kit.defineTool({ name: 'myapp_count_open', description: 'Read-only: …', async execute() {
    return { ok: true, data: await kit.requestJson('myapp_count_open', '/api/open-items') } } }),
  kit.proposeTool({ name: 'myapp_propose_close', kind: 'close_item', description: 'propose closing one item.',
    parameters: { type: 'object', properties: { itemId: { type: 'string' } }, required: ['itemId'] },
    forbidden: ['amount'], forbiddenReason: 'amounts are computed by the business system' }),
]
```
`kit`: `applicationId`, `application()`, `namespace`, `requestJson(tool, path, query?, {method, body})` (that application's API with
the call's delegation token), `text(lines)`, `args` (string / date / integer validation), `principal()`, `defineTool`, `proposeTool`.
`defineProposeTool(spec, { requestJson })` can also be used on its own (unknown arguments and forbidden ones are errors, the payload is built by `validate`, and the result is only the proposal's ID, kind and status).

## Tests
`node --test --test-isolation=none test/*.test.mjs` — `delegation` (delegation, cache, 401, unlinking, single-application config), `auto-proposals` (the source.tools limit),
`multi-app` (two apps, namespaces, only / generate), `assistant` (assistant conversations), `tools` (generation, GET only, the example propose tool, the caller of scheduled reports),
`group-chat` (refusing group-conversation turns and the allow override), `delegation-classes` (delegation classes and per-event delegation with `<class>=each`).
The fixture is `test/fixtures/equipment-inspection.manifest.yaml` (fictional).

## External connector tools (docs/AI_EMPLOYEE_PROFILE.md §3)

From the list of operations the business system publishes at `paths.connectorCatalog` (`GET /bridge/v1/connectors/catalog`), it creates `<namespace>_ext_<connector>_<operation>`
(config `connectorTools: true`; the list is fetched again every `connectorRefreshSeconds: 60` and newly added operations are loaded).

- Read operations (access: read): call `POST <paths.connectorRun>` on the employee's delegation. The business system calls the external API and returns only the allow-listed fields.
  This is the only route on which a read tool may POST (`requestJson(..., { connectorRun: true })`; tools-sdk refuses any other route).
- Write operations (access: propose): proposals only (in v1, kind `connector_write` on `POST /bridge/v1/proposals`; the first production user turns it into an approval request). The business system runs the operation only after a person approves it.
- Arguments take only the operation's input shape (a flat object). Every call checks that the operation is still in the list (removed or stopped operations do not run). Roles are checked by the business system.
- The AI never sees the connector's URL, API keys or response bodies.
