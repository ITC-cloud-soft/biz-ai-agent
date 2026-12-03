# @dsh-bridge/plugin-superagent-source (DSH plugin `superagent-bridge-source`)

**English** · [简体中文](README.zh-CN.md)

**Your business system speaks first; people decide.** DeepSeek's [dsh-superagent](https://github.com/deepseek-ai/dsh-superagent-prototype)
is a proactive agent on DeepSeek Harness (DSH). Out of the box it listens to two Sources: GitHub and Feishu. This plugin adds a
third Source kind, `bridge`: any business system that speaks **Bridge v1** (this framework's protocol) wakes superagent the way a
GitHub issue or a Feishu message does. A purchase request that has waited three days, an inspection that is overdue, a
decision someone recorded: each business event becomes a superagent Trigger, and what the agent writes back lands in the
business system as a proposal that a person reviews.

The plugin does not change superagent. It registers the kind through superagent's own extension point
(`ctx.orchestrator.sources.register`, the "Add a Source" recipe of its `docs/008-cookbook.md`).

## What it needs

| | |
|---|---|
| dsh-superagent | installed in the same DSH profile and through its own setup (its deployment check). Superagent lets a Source read only after that check, so until then this Source reports `Waiting for the deployment check`. Its setup needs a GitHub repository and an agent GitHub account, whatever Sources you use. Without superagent the plugin logs `dsh-superagent is not installed …` once and reads nothing |
| a POSIX host | superagent needs Linux or macOS (its `stateDir` is an absolute POSIX path, its command shims are `sh` scripts). On Windows run it in WSL or a container |
| a Bridge v1 business system | `GET /bridge/v1/events` with a service token (any system on `@dsh-bridge/server-kit`, or hand written and passing `packages/protocol` conformance) |
| a proposal kind for the agent's notes | for replies only: the business system declares a proposal kind (default `agent_note`) that takes `{ subjectType, subjectId, eventId, messageId, messageKind, text }` and refuses a repeated `messageId` with **409**. `examples/purchase-requests` has one. Set **Replies: No replies** to run without it |
| `@dsh-bridge/dsh-core` | the application registry (`bridge-apps`, `ctx.bridgeApps`) holds each system's URL and service token; without it, this plugin's `applications` config does |
| the dsh-im fork (`vendor/dsh-im`) | **not used by this plugin.** Chat with people (notifications, approval cards, questions) stays with the framework's other plugins on the dsh-im fork. This Source never sends a chat message |

## How the business system maps onto superagent

| superagent | Bridge v1 | |
|---|---|---|
| Source kind | `bridge` | one kind; each business system is a row (an application id of the registry) |
| Trigger | one event of `GET /bridge/v1/events` | id = sha256 of `['bridge', system, event id]`: stable, so a replay is a `duplicate` |
| Thread | the business object | `<system>:<aggregateType>:<aggregateId>`, for example `purchase-requests:purchase_request:7f3a…` |
| Actor | the business user the event names as the one who acted | `<system>:<user id>` from the payload keys of the row (default `actorUserId`). An event that names nobody (a scheduled scan) has no actor and `human: false`, and superagent judges it like CI: by the admission table |
| addressed | event types the row marks as addressed to the agent | for example an `assistant.requested` your system writes when a person presses "ask the agent". `direct` |
| receiving scope / admission row | the system | `listen: all` observes every event; `addressed` receives only the marked types |
| Channel | a proposal on the business object | `POST /bridge/v1/proposals` (service token only), kind `agent_note` |
| link | the object's page | from the manifest's `entities.<type>.link` when the registry entry has `manifestUrl` |

**Why the Channel is a proposal, not a chat message.** Superagent's Channel posts on the Thread, and the Thread is a business
object. Bridge v1 keeps the business system the single source of record (invariant 6) and lets the AI propose but never decide
(invariant 3). A note pending review on the request itself is the reply that fits both: the people who decide see it where they
decide, it is audited there, and nobody's chat gets free text from an agent. Pushing to a person's chat is already the job of
the business system's own notifications (`bridge-notify`, through the dsh-im fork), which name their recipients themselves.

## The rules it keeps

- **The agent proposes, people decide.** The only write is `POST /bridge/v1/proposals`; the plugin never calls accept, reject,
  approve, decide or pay. The proposal is `pending_review` until a person acts in the business system.
- **No personal data in events.** Triggers carry only what the event carries: type, object id and the manifest-whitelisted
  payload (IDs, dates, counts, status values; Bridge invariant 4). Actors are opaque user ids, never names.
- **Credentials stay on the DSH side.** The service token lives in the DSH application registry (or an environment variable it
  names). It is not in superagent's settings, not in a Trigger, not in the Executor's environment. The Executor receives
  `DSH_SUPERAGENT_BRIDGE_SYSTEM`, `_EVENT_ID`, `_EVENT_TYPE` and `_SUBJECT` only.
- **Acting with the asking person's delegation.** Reading business data for a person goes through a delegation token: Bridge v1's
  per-event form (`POST /bridge/v1/delegations { event: { id } }`) issues one for the person the business system's own event
  names, read and propose only, for at most 5 minutes. This plugin passes the event id to the Executor for that purpose.
  **It does not give superagent's Executor business tools.** That is listed under "Not included" below.

## Install

1. Install and set up dsh-superagent (its `docs/006-deployment.md`): DSH, the `superagent` profile, the agent GitHub account.
2. Add this plugin to the same profile, from a checkout of this repository after `pnpm install` (its dependency
   `@dsh-bridge/dsh-core` resolves from the checkout):

   ```sh
   dsh plugin --profile superagent add "link:$PWD/plugins/superagent-source"
   ```

3. Tell it where the business system is. With the `bridge-apps` registry already in the profile, list the system there. Otherwise
   add to `~/.dsh/profiles/superagent/cordis.patch.yml`:

   ```yaml
   - id: superagent-bridge-source
     config:
       applications:
         - id: purchase-requests
           apiUrl: http://127.0.0.1:19760
           serviceTokenEnv: PURCHASE_SERVICE_TOKEN   # the environment variable that holds the token
           manifestUrl: /bridge/v1/manifest          # labels and links (optional)
   ```

4. Start superagent (`scripts/dsh-superagent start` in its checkout) and open its panel:
   - **Sources → Business system (Bridge v1)**: add the row `purchase-requests`, Receive **All events** (or **Events addressed to the
     agent** with the types listed), Replies **Into the business system as a proposal**.
   - **Eval → On each Source → Business system**: the users who may originate work (`purchase-requests:<user id>`), and the
     admission row of the system (set *unlisted, unaddressed* to **inferred** to let system events such as `purchase.unanswered`
     reach the assessment).
5. Tell the agent what a business event asks for. Superagent's default prompts are about a code repository: without this step its
   main Session reads a business event as *no requested change to this project's code or UI* and ignores it, even an explicit one.
   In **Settings → Prompts**, add a paragraph to the team section **scope**, for example:

   ```text
   Business-system events (the bridge Source; Threads named <system>:<type>:<id>) are in scope although they change no code.
   An event of a type marked as addressed to the agent, acted by a listed business user, is a request: accept it as a Ticket.
   The worker reads the event (type, status, ids) from its Trigger and replies once in the original Thread with a short note for
   the record's reviewers: what changed and what a reviewer should check next. That reply becomes a note on the record that a
   manager marks read or dismisses. Never approve, reject or change the record, never invent facts the event does not contain,
   and write no personal data. No GitHub, no pull request, no code.
   ```

   On an explicit request superagent first acknowledges (`On it: …`); that acknowledgement arrives as its own `agent_note`
   (`messageKind: acknowledgement`) before the worker's reply (`messageKind: reply`). A reviewer can dismiss it.

Superagent's workers run as the operator's OS user with full access (its `docs/006-deployment.md` says so). In the run below the
worker's environment did not hold the service token, but it read the profile's `cordis.patch.yml`, superagent's own store and
this plugin's source, and called the business system without a token. Keep the token only in the environment of the DSH process,
never in a file that user can read, and run superagent under its own OS account.

### Configuration

Superagent's panel (`source:bridge`):

| field | default | |
|---|---|---|
| `systems[]` | none | `id` (registry application id), `listen` `addressed` / `all`, `addressed` (event types, comma separated), `actor` (payload keys, comma separated, default `actorUserId`) |
| `reply` | `proposal` | `proposal` / `off` |
| `replyKind` | `agent_note` | the business system's proposal kind for notes |
| `pollSeconds` | 30 | 5 to 3600 |
| `batchSize` | 100 | events per read, 1 to 500 |
| `failuresBeforeError` | 3 | consecutive failed polls before the health turns `error` |

Plugin config (`cordis.patch.yml`): `applications` (bridge-apps entries, used only when `ctx.bridgeApps` is absent or empty),
`notice` (seconds to wait for superagent before logging that it is not installed, default 30).

Events the manifest marks `internal` (approval cards, chat links: the framework's own plugins handle them) are received as
filtered (`internal_event`) so the panel can show why.

### Health (`bridge`)

| state | when |
|---|---|
| `starting` | registered, first round not done |
| `paused` · `Waiting for the deployment check` | superagent's setup has not passed |
| `paused` · `Off` / `No business system is listed` | the Source is off / has no rows |
| `ready` · `N events from M systems` | the last round read every listed system |
| `error` · `N consecutive failed polls; last: …` | `failuresBeforeError` rounds in a row failed (unreachable, 401, a system missing from the registry, a body that is not an event page). One failure stays quiet |

The read cursor is per system (`bridge-cursor:<system>` in superagent's store). It moves only after every Trigger of a page was
received, never backwards; a round cut short keeps it.

## Example

`examples/purchase-requests` (a real Bridge v1 system, in memory, fictional data) wakes the Source. From the repository root:

```sh
pnpm install
pnpm --filter @dsh-bridge/plugin-superagent-source example
```

It starts purchase-requests, lets a request wait three days and runs the scheduled scan; the Source reads
`purchase.unanswered` (stored, *inferred* by the admission table) and `approval.requested` (filtered: internal). A reply goes
through the Channel twice (an Outbox retry) and lands once, as an `agent_note` proposal `pending_review` that the approver sees.
Superagent itself is played by a recording host there (`test/fakes.mjs`).

To check the kind against superagent's real code (its `SourceRegistry`, `Engine`, `Store` and Policy gate, as its own tests
build them):

```sh
git clone https://github.com/deepseek-ai/dsh-superagent-prototype ../dsh-superagent-prototype
(cd ../dsh-superagent-prototype && pnpm install --ignore-scripts)
node --experimental-transform-types plugins/superagent-source/scripts/verify-with-superagent.mts ../dsh-superagent-prototype
```

## What is verified, and what is not

### On a running DSH (2026-12-02)

One throwaway Linux container (Docker, `node:24-bookworm-slim`): DeepSeek Harness `0.2.1-rc.3`, dsh-superagent `8c32a9d` and this
plugin installed with `dsh plugin --profile superagent add "link:…"` into a fresh `superagent` profile, the business system
`packages/table-bridge` (`demo/run.mjs --keep`, SQLite, fictional rows and people). The model: DeepSeek `deepseek-flash`, the
profile's default. superagent's GitHub Source stayed **off**; its setup check (agent account, push access) was answered by a local
stand-in for the agent's `gh` that prints a fixed login. No GitHub account or repository was used.

| step | what happened | |
|---|---|---|
| DSH starts | the `orchestrator` service reaches this plugin; the `bridge` kind is listed; health `Waiting for the deployment check` → after setup `No business system is listed` → after adding the row `ready` (`0 events from 1 systems`, now `1 system`) | pass |
| panel | Settings → Sources draws the `bridge` form (system row: receive, addressed types, actor keys; replies; proposal kind) with the saved values; Settings → Eval draws the allowed users and the admission row; Sources shows arrived / filtered counts | pass |
| backlog from cursor 0 | `approval.requested`, `approval.decided` → filtered `internal_event`; `request.pending_approval` by a listed requester → explicit (human, addressed `direct`) | pass |
| row changed, requester not listed | `update requests set status = 'pending_approval'` → event → Trigger → Decision `ignore`, `not_a_member`, no model call | pass |
| row changed, type not addressed | a new row (`request.open`) → Decision `ignore`, `no_mention` | pass |
| without step 5 (prompt) | the model judged two explicit events `ignore`: *Business-record status notification … with no requested change to this project's code or UI* | finding → install step 5 |
| row changed, listed requester | `request.pending_approval` on row 4 → Decision `accept` (`explicitRouted`) → Ticket *Pending-approval event on Request 4 in requests* → Executor turn (41 steps) | pass |
| reply | two `agent_note` proposals in `pending_review`: the acknowledgement, then the reply *Request 4 moved from open to pending_approval. Reviewer: check the pending approval on Request 4 and take the approval decision there. The agent made no change to the record.* Outbox `sent` for both | pass |
| people decide | the manager accepts the reply and rejects the acknowledgement (`accepted` / `rejected`); a staff member's accept → **403**; row 4 stays `pending_approval`, its approval `pending` | pass |
| restart | DSH stopped and started: cursor `bridge-cursor:requests` stays 11, no new Trigger, no second proposal | pass |
| token | the worker's environment had no `TABLE_BRIDGE_SERVICE_TOKEN`; its calls to the business system carried no token | pass (see the note under Install) |

Not verified on a running DSH: a real agent GitHub account (setup was answered by a stand-in), `listen: all` with an *inferred*
system event through the model in `auto` mode, the `failuresBeforeError` path, a second business system, other models.

### Earlier checks

- unit tests with a fake `orchestrator` and a fake Bridge v1 server: mapping, cursor persistence, dedupe, admission and Policy
  part, health states, the reply path and its failures, the plugin with and without superagent (`pnpm test`);
- the example end to end against the real purchase-requests;
- `scripts/verify-with-superagent.mts` on superagent's real registry, engine, store and gate (`8c32a9d`).

## Not included

- Business tools for superagent's Executor (reading the object, proposing a change under the person's per-event delegation).
  The event id is in its environment for that; the tools are a follow-up.
- Thread context (`threadContext`): Bridge v1 has no read of an object's history, so an assessment reads the Trigger's own text.

## Tests

`node --test --test-isolation=none test/*.test.mjs` (root: `pnpm test:plugins`): `kind.test.mjs` (configuration, mapping,
scope, Policy part, admission, environment, find), `source.test.mjs` (polling, cursor, dedupe, pages, failures, health, the reply
path, the plugin entry), `example.test.mjs` (purchase-requests end to end).

License: Apache-2.0. dsh-superagent is MIT licensed by its authors; this package contains none of its code.
