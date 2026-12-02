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

Verified (2026-12-02, superagent `8c32a9d`):
- unit tests with a fake `orchestrator` and a fake Bridge v1 server: mapping, cursor persistence, dedupe, admission and Policy
  part, health states, the reply path and its failures, the plugin with and without superagent (`pnpm test`);
- the example end to end against the real purchase-requests;
- `scripts/verify-with-superagent.mts` on superagent's real registry, engine, store and gate: the kind registers; events are
  stored once, the internal one is filtered, a replay is all `duplicate`; a system event is an *inferred* candidate; a listed
  requester's event of an addressed type is *explicit*, someone off the list is `not_a_member`; the Channel sends once.

Not verified:
- **a running DSH with superagent installed.** That needs superagent's setup to pass with a real agent GitHub account and
  repository, which this check did not have. So the Cordis wiring inside DSH (the `orchestrator` service reaching this plugin,
  the bundle patch), the panel drawing these fields, and an Eval by the model are untested here;
- what the model then decides or writes: the reply in the example is written by the script.

## Not included

- Business tools for superagent's Executor (reading the object, proposing a change under the person's per-event delegation).
  The event id is in its environment for that; the tools are a follow-up.
- Thread context (`threadContext`): Bridge v1 has no read of an object's history, so an assessment reads the Trigger's own text.

## Tests

`node --test --test-isolation=none test/*.test.mjs` (root: `pnpm test:plugins`): `kind.test.mjs` (configuration, mapping,
scope, Policy part, admission, environment, find), `source.test.mjs` (polling, cursor, dedupe, pages, failures, health, the reply
path, the plugin entry), `example.test.mjs` (purchase-requests end to end).

License: Apache-2.0. dsh-superagent is MIT licensed by its authors; this package contains none of its code.
