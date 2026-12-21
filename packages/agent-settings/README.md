# @dsh-bridge/agent-settings (v0.3)

The settings of biz-ai-agent, as a plugin for any Bridge v1 business system built on server-kit. Design and rationale:
[`docs/AGENT_SETTINGS.md`](../../docs/AGENT_SETTINGS.md) (Chinese).

**The screen** (`GET /agent-settings`, admins only) is a React app (`web/`, built into `dist/` by `npm run build`) on the
framework's **web-kit** (its design tokens and parts, the same look as the framework's business webs): overview, models, knowledge,
SNS; Japanese / English / Chinese, light / dark, phone widths. The SNS page's organisation IM bots are web-kit's `ImBotsShell` with
**dsh-im's own settings components** — the same screen as DSH and care-web: the 13 SNS an employee can link plus e-mail, each with
its own connect flow (credentials, QR, manual). They reach dsh-im through the system's **DSH gateway** (`@dsh-bridge/gateway` at
`/dsh`, admins only): pass `gateway: { rpcBase: '/dsh/api/dsh-im' }` to `register`. Every employee also gets `/me/sns`
(web-kit's `SnsLinkPage`: their own links only, the link code, unlink, notification preferences — server-kit's Bridge v1 `/me/*`). For a system without a sign-in screen of its own, `signInPage({ system, next, lang })` is one in
the same look (it posts to the system's own login API and never sees a session) and `redirectToSignIn(req, res, { authenticate })`
sends a browser without a session from a screen to it and back. The build needs a framework checkout
(web-kit and the dsh-im client from this repository's synced framework, or `BIZ_AI_FRAMEWORK`); `dist/` is committed, so a system serving it needs no bundler.

| tab | settings |
|---|---|
| Models | base model (the AI employees' conversations through the DSH overlay, and knowledge-graph extraction), **backup model + failover** (below) and embedding model (RAG): OpenAI-compatible or Azure OpenAI, base URL, model / deployment, API key as an **environment variable name** (recommended) or stored sealed (AES-256-GCM, only with `AGENT_SETTINGS_KEY`). Keys are write-only. Connection test (codes only). The DSH overlay for the AI plane's conversation model (variable names only) |
| Knowledge | search method **BM25F** (default, no model) / **RAG** (BM25F + vectors in the vector store: **PostgreSQL + pgvector** when the system passes a database (`vectorDb`) or `AGENT_VECTOR_DB_URL` is set — the vector search runs in SQL among the asker's visible chunks only; otherwise a file, `vectors.json`) / **semantic knowledge graph** (the base model extracts entities and relations per chunk into `knowledge-graph.json`: names, types, chunk IDs — no text). Document upload (Markdown / text, roles, keywords), status, withdraw, rebuild |
| SNS | publishing needs an approval (the framework's approval cards on SNS; the uploader never approves), approver roles, report roles (`knowledge.updated`, counts only, through bridge-notify), report triggers, the employee's own link code |

```js
import { createAgentSettings } from '@dsh-bridge/agent-settings'
import { bridgePiiScreen, registerKnowledge } from '@dsh-bridge/knowledge'

const agent = createAgentSettings({ dataDir: '/var/lib/my-system/agent' })     // before createBridgeApp
hooks.approvals = agent.approvals(hooks.approvals)                               // documents first, then the system's own
hooks.recipientsFor = agent.recipientsFor(hooks.recipientsFor)                   // the knowledge.updated report, then the system's own
const bridge = await createBridgeApp({ manifest, store, hooks, /* … */ })
await agent.register(bridge, { baseDocuments, buildIndex, webBase, screen: bridgePiiScreen({ hooks, ctx: () => bridge.kit.ctx() }) })
registerKnowledge(bridge, agent.knowledge)
```

The manifest needs the entity `knowledge_document`, the event `knowledge.updated` (with a `notify` template of the integer params
`documents`, `chunks`, `rejected`, `failed`) and `/agent-settings` in `web.routes` — see `examples/leave-requests-knowledge`.

## Failover: a backup model when the base model's provider is failing

DSH retries a failed model request on the **same** model (dsh-llm-retry) and fixes provider and model per step, so it cannot move a
request to another model. The switch therefore sits below DSH, in this plugin:

- **Model router** (`src/model-router.mjs`): every chat request goes to the base model; when that provider is failing (unreachable,
  no first byte in time, 408 / 5xx, an empty answer, a refused key) it goes to the backup model. A 429 with a short `Retry-After`
  is waited once on the same model; a longer one moves to the backup. **A request the provider refuses (400 …, including a
  content-policy refusal) never moves**: the backup is not a way around a refusal, and the provider's answer goes back unchanged.
- **Circuit breaker**: 3 consecutive failures of the base model send requests straight to the backup for 60 s; then one request
  probes the base model, and a success puts everything back.
- **Model gateway** (`src/model-gateway.mjs`): the router behind `POST /agent-gateway/v1/chat/completions` (OpenAI-compatible, JSON
  and streams), for the AI plane. It has its **own** bearer token, `AGENT_MODEL_GATEWAY_TOKEN` (32 characters or more, environment
  only): no session, service token, delegation or provider key opens it, and without the variable the endpoint answers 404. With
  failover on, the DSH overlay points DSH at the gateway (`apiKeyEnv: AGENT_MODEL_GATEWAY_TOKEN`), so DSH never holds a provider
  key. The overlay always writes a bounded `retryPolicy` (normal mode, 3 retries: each retry is a billed request).
- **The knowledge-graph build** uses the same router (and retries with backoff when no model answers), so one breaker and one set
  of numbers describe the provider.
- **Turning it on** (`PUT /api/agent/settings` → `llm.backup`, `llm.failover: { enabled, consent }`; the Models page): it needs a
  complete backup model, the gateway token, and the administrator's **consent** that conversations and the documents given to the
  model go to the backup's endpoint during an outage. The consent is for one destination: another base URL or provider kind for the
  backup clears it and turns failover off until it is given again.
- **Embeddings never fail over** (two models' vectors cannot be mixed): a failing embedding model falls back to BM25F, as before.
- **Health** (`GET /api/agent/models/health`, admins; shown on the Models page): the last 24 hours as numbers — requests, success
  rate, answers by the backup, failures, the breaker, a refused-key alert, the recent failovers with their codes. Metadata only:
  never a prompt, an answer, a key or a provider's error body. Kept in memory (a restart clears it).
- **Key recovery and "re-check now"** (from a suggestion in DSH Discussions #15965): a 401 / 402 / 403 key alert is closed as
  recovered when that model really answers again (2xx; a refused 400 does not count). The failure stays in `keyHistory` with its
  `recoveredAt` (also `alerts.primaryRecoveredAt` / `backupRecoveredAt`); the Models page shows "recovered at <time>".
  `POST /api/agent/models/recheck { slot: 'base' | 'backup' }` (admins; the "Re-check now" button) sends that model one one-token
  request and returns `{ result: { ok, ms, code? }, health }`; at most one per model every 5 s, not counted in the 24-hour numbers.
- **SNS reports** (the manifest event `agent.model_alert`, when the system declares it; "the AI's model has a problem, or recovers"
  on the SNS page, on by default): one report per change of state, to the report roles — the breaker opened (`agent.model_failover`
  with a backup, `agent.model_failing` without one), the base model is back (`agent.model_back`, with the minutes it was down), a
  refused key (`agent.model_key_base` / `agent.model_key_backup`, once until that model answers again), that key answering again
  (`agent.model_key_base_recovered` / `agent.model_key_backup_recovered`, once per key alert, instead of `agent.model_back`), neither model answered
  (`agent.model_unavailable`, at most every 30 minutes). Counts only. The router sees what goes through it: the gateway and the
  knowledge-graph build; with failover off DSH talks to the provider directly and only DSH's logs see its failures.

## Model slots: a light-task model, usage and limits

- **Light-task model** (`llm.light`, the Models page; off by default, only a complete one can be turned on): the model for the
  system's own light tasks — today the knowledge-graph extraction — usually a cheaper one. On, it extracts the graph and the base
  model is not asked. It never answers employees, so changing it needs no agent-eval report; with the knowledge graph it needs
  the retrieval evals, like the base model. Connection test: `POST /api/agent/settings/test { target: 'light' }`.
- **Usage** (`GET /api/agent/models/health` → `usage`, the Models page): requests, failures and retries in the last 24 hours per
  slot — `base` (the router: the gateway's conversations, and the graph build without a light model), `light`, `embedding`.
  Numbers only, in memory.
- **Limits** (`limits: { base, light, embedding }`, requests in the last 24 hours, `null` = none, the default): at the limit
  nothing more is sent, so nothing more is billed — the gateway answers 429 `daily_limit` (Retry-After 3600), a question is
  answered with BM25F, a chunk of the graph build counts as failed (`src/usage.mjs`).

## Retries and structured output (the business side's own model calls)

- **Bounded retries** (`withRetries`, `createChat`, and `httpEmbedder` in `@dsh-bridge/knowledge`): unreachable, timeout, 408, 429
  and 5xx are tried again at most 2 times (0.5 s, 1 s, or the provider's `Retry-After` when longer; a wait over 10 s is not waited
  for). A refused request (400, 401, 403, 404, 413 …) is never sent again. An employee's question is embedded once, with no retry
  (a failure is answered with BM25F); the connection test sends exactly one request.
- **Structured output** (`askJson(chat, messages, { check, tries = 2 })`): one JSON object, checked by `check(value)` → a list of
  problems. Not JSON, or problems: the model is asked again with its answer and the problems, at most `tries` requests in all (each
  one is billed); still wrong → `LlmError('bad_answer')` with `.problems`. The knowledge-graph build uses it (`checkExtraction`):
  only an unusable shape is asked again; a relation to an unlisted entity or a list over the limit is cut, as before, and costs no
  second request. The build's numbers show `reasked`.

Limits to know: a stream that breaks after its first bytes cannot be continued by another model — the caller sees a broken response
and retries (the breaker has counted it); a request too long for the backup's context window fails there (the windows are not
compared); request parameters are passed as they are (a parameter only one provider knows may be refused by the other); failovers
are shown on the screen, logged and reported over SNS (above). Verified on a real DSH by this repository's `npm run e2e` (DSH starts
with the settings screen's own overlay, so every scenario runs through the gateway, streams and tool calls included; then the base
model down, back, and both models down). The models in every test are mock OpenAI-compatible servers: **not yet run against a
real provider**.

## Glossary: the company's own words

`GET` / `PUT /api/agent/glossary` (admin roles; body `{ terms: [{ term, meaning, synonyms }] }`), edited on the Knowledge page.
A question that uses one of a term's other words is searched as the term, and the terms a question mentions are returned with found
results (`terms`; a "nothing found" answer never changes), so the AI employee's tool can hand the company's definition to the model as reference material.

- Checked by `checkGlossary` (`@dsh-bridge/knowledge`): up to 300 terms, a term 2–60 characters, a meaning up to 400, up to 10
  other words, and **one word belongs to one term** (`duplicate_word`).
- Every entry passes the personal-data screen (`glossary_personal_data`); a refused glossary is not kept, not even in part.
- Stored in the data directory (`glossary.json`). Until one is saved, the manifest's `glossary` is used (no other words yet).
  Saving swaps the knowledge service (`knowledge.reason: 'glossary'`).
- It is vocabulary, not a way around visibility: a synonym that matches a restricted section still shows that section only to
  the roles that may read it.

## Versions, the change gate and the Evals page

Every change of the settings or the glossary is a **version** (`versions.json` in the data directory, the last 50). A version
that was in effect before can be restored (`POST /api/agent/versions/:id/rollback`): models, search and glossary come back, the
gate and the SNS rules stay as they are now.

The **change gate** (`settings.gate`, off by default — then every change takes effect at once, as before) makes a change that
alters what the AI does wait until its evidence is in (`gate.mjs`):

- the search method, the vector store, the embedding model or the glossary (or the base model in knowledge-graph mode): the
  system's retrieval evals run on the new search, built aside, and on the current one — every language at or above the pass
  line (default 80 %), no leak, and **no question that passes today may fail**. Pass the suite with
  `register(bridge, { …, evals: { knowledge: suite } })` (the same `evals/knowledge.evals.json` as `npm run evals`);
- a chat model that is not answering yet (a new base model; the backup once failover is on): an agent-eval report for exactly that
  model (endpoint + name), passing its floors with no leak, not older than 7 days. The runner hands it in with
  `npm run evals:agent -- --model-url … --model … --key-env … --report-to <this system>` and `AGENT_EVALS_TOKEN` (32+ characters,
  `POST /agent-evals/v1/reports` — that token opens nothing else), or an administrator adds `agent-evals.json` on the Evals page;
- a change that loosens a rule (the gate itself, approval of documents, who approves): another administrator.

A pending version whose evidence failed or cannot come can be approved by **another** administrator (an approval card on SNS and
the Evals page; the author and the requester never decide). A change that needs no evidence (a rotated key, report roles) takes
effect at once even with the gate on. The persona of the AI employee lives in the DSH profile (git), not here: run the agent evals
in CI before changing it.

## Answer feedback and Word / Excel documents

- **Answer feedback**: `feedbackProposalKind({ roles })` is a proposal kind for the system's `hooks.proposalKinds` (the manifest's
  propose tool `<ns>_propose_answer_feedback` → kind `<ns>_answer_feedback`); `register(bridge, { …, feedback: { kind } })` lists
  them on the Evals page. Kept: a reason code, the tool names, the source links, the language — and, from the framework, who
  proposed it (shown as the role only). No free text is accepted. Confirming one (`POST /api/agent/feedback/:id/confirm`) returns
  `evalCaseDraft(…)`, an answer-eval case with the question left to a person (fictional data).
- **Word / Excel**: `POST /api/agent/documents` also takes `file: { name, base64 }` (.docx / .xlsx, up to 5 MB) instead of `text`;
  `office.mjs` reads the archive (node:zlib, no dependency; unpacked size, rows and columns bounded) into Markdown sections, then
  the same checks as a pasted text run.

Rules it keeps: everything is for people of the admin roles (no delegation reaches it); permissions first in every search method;
a document with personal data is refused and its text is not kept; graph names flagged by the screen are dropped; a failing model
falls back to BM25F and the failure is reported; keys never appear in an answer, a log or a file in clear.
