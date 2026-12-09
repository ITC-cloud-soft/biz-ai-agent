# table-bridge — one table + one configuration file = a business system that speaks first

[English](README.md) · [简体中文](README.zh-CN.md)

You have a table — `requests (id, title, status, assignee, updated_at)` in SQLite or PostgreSQL, or a Feishu Bitable.
Write one small YAML file. No backend code. table-bridge serves that table as a **Biz AI business system** (Bridge v1):

- **it speaks first** — when a row's status changes to one you named, the right person hears about it in their own chat;
- **approvals in chat** — a status that waits for a decision puts an [Approve] [Reject] card in the approvers' chat, never the
  requester's; the decision is **written back to the row**;
- **the AI reads with the asker's rights** — only the rows your rule gives them (`assignee = :userId`), only the columns you list;
- **the AI drafts, people decide** — it may propose a status; a person accepts. It can never approve.

Everything the Biz AI plugins for DeepSeek Harness (DSH) use works on it: `bridge-events`, `bridge-notify`, `bridge-approvals`,
`bridge-tools`, `bridge-reader`. And with [`plugins/superagent-source`](../../plugins/superagent-source), your table's events
wake DeepSeek's dsh-superagent too.

```sh
pnpm install                                     # at the repository root (Node 22.19+, pnpm 10)
pnpm --filter @dsh-bridge/table-bridge demo
```

The demo makes a SQLite file with a `requests` table, starts table-bridge on it, then changes one row the way your app would
(plain SQL, its own connection):

```
3. Your app: update requests set status = 'pending_approval' where id = 2
   #1 request.pending_approval  {"recordId":"2","status":"pending_approval","previousStatus":"open","assigneeUserId":"…","requesterUserId":"…"}
   #2 approval.requested  {"approvalId":"…","subjectType":"request","subjectId":"2","requiredRole":"manager","expiresAt":"…"}
4. Morgan approves
   POST /api/approvals/…/decision → 200 approved
   your table now: {"id":2,"status":"approved"}  (written back by table-bridge)
   #3 approval.decided  {…"decision":"approve","status":"approved","channel":"web"…}
   #4 request.approved  {"recordId":"2","status":"approved","previousStatus":"pending_approval",…}
```

Events carry ids and status values only — never the title or any other text of the row. `--keep` (`node demo/run.mjs --keep` in this folder,
or `node packages/table-bridge/demo/run.mjs --keep` from the repository root) leaves it running on port 8787 so you can change rows
with any SQLite client and watch `GET /bridge/v1/events`; `demo/try.mjs` (link codes, rows, proposals) works with that running demo.

## Your own table

1. Copy [`examples/requests.table-bridge.yaml`](examples/requests.table-bridge.yaml) next to your database as `table-bridge.yaml`
   and change the table name, the columns and the status values.
2. Set two secrets (24+ characters each) — the DSH uses the first, your web BFF the second. Node prints one (no openssl needed):

   ```sh
   # bash / zsh (macOS, Linux, WSL, Git Bash)
   export TABLE_BRIDGE_SERVICE_TOKEN=$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")
   export TABLE_BRIDGE_BFF_SECRET=$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")
   ```

   ```powershell
   # Windows PowerShell
   $env:TABLE_BRIDGE_SERVICE_TOKEN = node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   $env:TABLE_BRIDGE_BFF_SECRET = node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   ```

3. Add the people (their password comes from an environment variable, never an argument). `--ref` is how the table's people
   columns name them (default: the login id):

   ```sh
   TABLE_BRIDGE_USER_PASSWORD=… node packages/table-bridge/bin/table-bridge.mjs user add --config table-bridge.yaml --login morgan --role manager
   ```

4. Check, then start:

   ```sh
   node packages/table-bridge/bin/table-bridge.mjs check --config table-bridge.yaml      # the configuration and the generated manifest
   node packages/table-bridge/bin/table-bridge.mjs --config table-bridge.yaml            # HTTP + the poller
   ```

The rows already in the table at the first start are the baseline: from then on, every status change is compared and, when a
rule names it, becomes an event. Your app keeps writing the table exactly as before.

## The configuration

| key | what |
|---|---|
| `system` | `id`, `name`, `locale`, `timezone` of the manifest (defaults from the table name) |
| `database` | `kind: sqlite` + `file` (created when missing), or `kind: postgres` + `url: ${DATABASE_URL}`. The Bridge keeps its state here (`bridge_*` and `table_bridge_*` tables); for a SQL table, the table is here too |
| `table` | `name`, `primaryKey` (+ `keyType: integer \| text`), `statuses` (every value of the status column), `columns.status` / `assignee` / `requester` / `updatedAt`, `label`, `entity` (event prefix, default the table name in the singular), `link` (a web path or https URL with `{id}`, default `/api/records/{id}`) |
| `read.columns` | the only columns the AI may read; `read.pii`: the highest personal-information class they hold (`none`, `personal`, …) |
| `access.<role>` | who sees which rows, for `admin`, `manager`, `staff`: `all`, `none`, `"assignee = :userId"` (`and`, `col = 'value'`, `col = 42`), `{ column: ':userId' }`, or a list of those (any of them) |
| `events[]` | `when: { status, from? }` → an event `<entity>.<status>` (or `type`); `notify`: `assignee`, `requester`, `{ roles: [manager] }` or a list; `message` / `action` (`{recordNumber}` only for integer keys). Without `notify` the event is in the feed only |
| `approval` | `when: { status }` waits for `roles` (admin / manager); `approve: { status }` and `reject: { status }` are written back; `ttlDays` (14) |
| `proposals` | `statuses` the AI may propose (never the approval's decisions) and the `roles` whose AI may; `notes: false` turns off `agent_note` (the notes dsh-superagent leaves through superagent-source) |
| `poll.intervalMs` | how often the table is compared (2000) |
| `users[]` | people created at start when missing: `loginId`, `password: ${…}`, `role`, `displayName`, `ref` |
| `server` | `port`, `host`, `serviceToken: ${…}`, `bffSecret: ${…}` |

`${NAME}` is replaced by the environment variable NAME; an unset one is an error, never an empty string. Every problem of the file
is reported at once at start.

## What it serves

| | |
|---|---|
| Bridge v1 | everything in `/bridge/v1` (`@dsh-bridge/server-kit`): manifest, identity and link codes, delegations, events, notifications, approval cards, proposals, reports, PII scan |
| `GET /api/records?status&limit`, `GET /api/records/{recordId}` | the AI's read tools (manifest `tools`), with the asker's row rule and the `read.columns` only; another person's row is "not found" |
| `GET /bridge/v1/aggregates/<entity>-stats?measure=count&groupBy=status&status` | the AI's count tool (`<entity>_stats`): how many rows the asker can see, in all or per status, counted by the system (server-kit `registerAggregate`) — so the model never counts a list (which returns 200 rows at most). Up to 10,000 visible rows; more → 413 |
| `POST /bridge/v1/proposals` kind `<entity>_status` | the AI proposes `{ recordId, status }`; a reviewer (admin / manager) accepts → written to the row |
| `GET /bridge/v1/proposals?status=pending_review`, `POST /bridge/v1/proposals/{id}/accept` · `/reject` | a reviewer (signed in) sees and decides the proposals — from your own screen, or in the demo with `demo/try.mjs proposals` / `accept <id>` / `reject <id>` |
| `GET /api/approvals`, `POST /api/approvals/{id}/decision` | the approvers' web decision (the same rule as the chat card) |
| `POST /api/auth/login`, `/logout`, `GET /api/me` | the people's own login (cookie or bearer) |
| `GET / POST /api/admin/users`, `PATCH /api/admin/users/{id}` | the roster (administrators); deactivating someone ends their sessions and delegations at once |

The generated manifest (`table-bridge manifest`) declares three roles (`admin`, `manager`, `staff`), one entity, one event per
`events[]` rule (payload `recordId`, `status`, `previousStatus`, `assigneeUserId`, `requesterUserId`), the approval events, the
read / propose tools and a daily report of row counts per status.

## Connect the AI

List it in the DSH application registry like any Bridge v1 system. The registry is the `bridge-apps` entry
(`@dsh-bridge/dsh-core`) in your DSH **product profile's `cordis.patch.yml`** (a copy of [`profile/template/`](../../profile/README.md),
installed into an isolated DSH home by `profile/scripts/install.mjs`):

```yaml
- id: bridge-apps
  name: '@dsh-bridge/dsh-core'
  config:
    applications:
      - id: requests                       # = system.id
        name: Requests                     # = system.name
        namespace: request                 # = the table's entity: table-bridge names its tools request_list, request_get, …
        default: true
        paths: v1
        apiUrl: http://127.0.0.1:8787
        serviceTokenEnv: TABLE_BRIDGE_SERVICE_TOKEN   # the same value table-bridge runs with; never the token itself here
        manifestUrl: /bridge/v1/manifest
        generateTools: true                # the read tools come from the manifest
        bots: []
```

A ready profile for this example is in [`dsh-profile/`](dsh-profile) (the template with this entry filled in; check it with
`node profile/scripts/check.mjs packages/table-bridge/dsh-profile/cordis.patch.yml`). Step by step, from installing DSH to the first
message in your chat: [docs/QUICKSTART_DSH.md](../../docs/QUICKSTART_DSH.md) — `pnpm try:chat` at the repository root starts this example
and DSH together.

The read tools (`request_list`, `request_stats`, `request_get`) are generated, and so is the propose tool (`request_propose_status` → proposal kind
`request_status`): the ready profile turns on `generateProposals: true` in `bridge-tools` ([plugins/tools](../../plugins/tools/README.md)).
In chat, "propose marking request 3 as done" becomes a proposal; a reviewer (admin / manager) accepts or rejects it with the two
endpoints above (table-bridge has no web screens: put them behind a button in your own app, or in the demo run
`node packages/table-bridge/demo/try.mjs proposals`, then `accept <id>`). Only then is the row changed; the AI never changes it itself.

For dsh-superagent, add the same system to [`plugins/superagent-source`](../../plugins/superagent-source) (`applications`, or the
registry above): the Source reads `GET /bridge/v1/events` (internal approval events are filtered), and the agent's replies come back
as `agent_note` proposals a manager marks read or dismisses.

## Backends: what is verified, and what is not

| backend | verified | not verified |
|---|---|---|
| SQLite (`node:sqlite`, a file) | the conformance suite of `@dsh-bridge/protocol`: 52 / 52; the behaviour tests; `npm run demo` | — |
| PostgreSQL (`pg`) | the conformance suite: 52 / 52 on PostgreSQL 16 (`FW_TEST_DATABASE_URL`) | other versions |
| Feishu / Lark Bitable | the conformance suite 52 / 52 and the behaviour tests **against a fake of the Feishu open API** (`test/fake-feishu.mjs`: the tenant access token, `records/search`, reading and updating one record, shaped as the public documentation describes) | **a real Feishu / Lark tenant**: permissions, rate limits, field types beyond text / single select / person, the token's real expiry |

Bitable configuration: [`examples/bitable.table-bridge.yaml`](examples/bitable.table-bridge.yaml) — a custom app of your tenant
with the Bitable permission, added to the base; `appId` / `appSecret` / `appToken` / `tableId` from environment variables. The key
is the record id (`rec…`); field names are the columns (`状态`, `负责人` …); a person field stands for its person's `open_id`, so
give each user `ref: ou_…`. The Bridge state stays in a local SQLite file.

## Limits

- **Polling.** Every pass reads (key, status, people, updated) of every row and compares it with the last pass, so it suits tables
  up to tens of thousands of rows. A status that changes and changes back between two passes is not seen.
- **Keys.** A key of 10 or more digits (a snowflake id) looks like a phone number to the event guard: such rows get no events
  (logged once, without the value). Use a shorter key.
- **SQLite**: one table-bridge process per file (your app may write the same file; WAL).
- **Bitable** has no conditional update: a decision reads the row, checks it still waits, then writes. Every pass reads the whole
  table through the open API (mind its rate limit: `poll.intervalMs: 5000` in the example).
- Three roles only (`admin`, `manager`, `staff`); people live in table-bridge's own roster (`table_bridge_user`), not in your
  users table.

## Tests

```sh
pnpm --filter @dsh-bridge/table-bridge test
FW_TEST_DATABASE_URL=postgres://<user>:<password>@<host>:5432/<db> pnpm --filter @dsh-bridge/table-bridge test   # + PostgreSQL
```

`conformance-sqlite` / `conformance-postgres` / `conformance-bitable` (the full Bridge v1 suite on each backend; PostgreSQL in a
temporary `tb_conformance_test` database, skipped when `FW_TEST_DATABASE_URL` is unset), `app` (baseline, events without the
row's text, approval written back, withdrawn approvals, row rules, proposals, reports, unsafe keys, token refresh, config errors),
`demo` (`npm run demo` end to end).
