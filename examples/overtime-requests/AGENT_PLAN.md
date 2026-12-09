# Agent plan: overtime-requests

Based on: biz-ai-agent c9cde8d (2026-12-09; uncommitted work on top) (framework synced from a2d5553970cbe744d247585aac598676a97484dc
in framework.sync.json).
Baseline before this work: `npm test` (root) → 1389 tests, 1379 pass, 0 fail, 10 skipped.

Unattended run: nobody could be asked. Every decision below is the skill's recommended default (or the narrowest reasonable
reading of the requirement) and is **to confirm**. Details: README "Decisions taken without asking".

## Decisions (step 1 of the skill)

| # | decision | options | recommendation | status (decided by / to confirm) |
|---|---|---|---|---|
| 1 | who the agent works for, what it reads (tools × roles), what it proposes, who decides | every role / managers only; read / read + propose; approver = any manager / the requester's own manager | every role talks to it; read + propose for every role (staff: their own objects); writes by people only; approvals by any active manager / administrator, never the requester; proposals reviewed by managers / administrators | to confirm ("their manager" read as the manager role) |
| 1a | business limits | — | 0.5–8 h per request in half hours; work date −7 … +60 days; monthly cap 45 h (pending + approved); approval TTL 7 days; follow-up after 2 days, once; categories deadline / incident / customer / event / other | to confirm |
| 1b | proposal kinds | one / two | `overtime_new_date` (every role; staff own; date only, cap re-checked), `overtime_cancel` (managers only, no tool: conformance PR3) | to confirm |
| 2 | document owners; audience of each document and section | — | policy en / ja / zh for every role, the approval-limits section of each for admin / manager; approval guide admin / manager; payroll runbook admin | to confirm (owners unknown) |
| 3 | what a correct answer is (eval expected sources) | | drafted by the builder (68 retrieval cases, 28 agent cases) | to confirm by the document owners |
| 4 | models (base / embedding / backup, failover) | none (BM25F) / a model the owner names | none; failover off; nothing chosen in code | to confirm (administrators set them on /agent-settings) |
| 5 | SNS: events that notify and their recipients; document approver roles; report roles | | `overtime.unanswered` → requester + active managers / admins; approvers and report readers = `admin` (plugin default) | to confirm (with one admin, managers must become approvers) |
| 6 | languages served | | en, ja, zh | to confirm |
| 7 | interaction testing on SNS after the build (real DSH + a test chat account) → wire the DSH gateway from the environment, write an installable profile | yes / no | yes | to confirm (gateway from env built and tested; profile passes check.mjs; not installed) |
| 8 | outbound settings opened (opt-in) and why | none / … | none | to confirm (none opened) |
| 9 | statistics employees ask (measures, cuts, filters) → declared aggregates | | count, hours, average_hours; by status, month; filters status, from, to (work date); scoped like the list screen; no per-person / per-category cut | to confirm |
| 10 | glossary owner; the change gate (on/off, pass line, report age, who approves when evals fail) | | manifest glossary only, synonyms from the owner (none collected); gate off; 80 % / 7 days; another administrator approves | to confirm |
| 11 | answer feedback: what is kept | reason + tools + sources + role / also a masked question | reason + tools + sources + role only | to confirm (masked question not offered by the framework, not built) |
| 12 | search synonyms written while tuning (`KNOWLEDGE_SYNONYMS`) | | 9 single-word groups (README) | to confirm by the document owners |

## Parts

| part | status | evidence (command → result) |
|---|---|---|
| IT system (hooks, routes, outbox, approvals, reports) | done | `node --test test/app.test.mjs` → 10 / 10 |
| manifest (strict) | done | `npx bridge-validate manifest bridge.manifest.yaml --strict` → `ok bridge.manifest.yaml (5 events, 7 tools, 1 playbooks)` |
| conformance 52 / 52 | done | `test/conformance.test.mjs` → `# conformance: 52 / 52 checks passed` (no skip, no known gap) |
| business rules (tests; each rule broken once on purpose) | done | 8 breaks (requester decides, staff see all, monthly cap, half-hour step, staff propose for others, recipients = everyone, scan not once, date window): each failed its own test on that rule's assertion; file restored (`cmp` equal) |
| knowledge (documents, index, route, handbook screen, K-01…K-08) | done | `test/knowledge.test.mjs` 10 / 10 (K-08 in the managers-only run), `test/plugin.test.mjs` 5 / 5, `test/glossary.test.mjs` 6 / 6; probe document `overtime-approval-guide` (fully restricted) |
| graph (canRead, neighbors, route, G-01…G-07, why test) | done | `test/graph.test.mjs` 4 / 4 |
| evals (first run → final; leaks) | done | first run en 20/24, ja 18/22, zh 15/22; final en 24/24, ja 21/22, zh 19/22; 0 leaks; `test/evals.test.mjs` 3 / 3 |
| settings plugin (/agent-settings, /me/sns, /login, approvals, reports) | done | `test/agent-settings.test.mjs` 13 / 13 (incl. one-admin approver change, DSH gateway from env) |
| statistics (aggregates: same numbers as the screen per person, web and AI; nothing undeclared) | done | `test/aggregates.test.mjs` 5 / 5 |
| answer feedback (proposal kind, Evals page, eval case draft) | done | `test/feedback.test.mjs` 3 / 3 |
| change gate (register gets the retrieval suite; change-gate test) | done | `test/change-gate.test.mjs` 8 / 8; harmful glossary measured first (breaks en-11 only) |
| agent evals (suite passes checkAgentSuite; mock run on DSH or "not verified"; real model only by the owner) | partly | `test/agent-evals-suite.test.mjs` 2 / 2; run on DSH: **not verified** (no runner for this system's `given`) |
| AI plane profile (dsh-profile/, check.mjs) | done | `node profile/scripts/check.mjs examples/overtime-requests/dsh-profile/cordis.patch.yml` → `ok … (closed product values)`; `test/dsh-profile.test.mjs` 5 / 5 |
| DSH gateway from the environment (server.mjs; with and without the variables) | done | `dshFromEnv` + test (none → no /dsh, 404; DSH_URL + DSH_LAUNCH_TOKEN → manager / staff 403, AI / anonymous 401, admin passes, LINE hook public); `node src/server.mjs` starts, `/login` 200, `/dsh/` 404 |
| whole repository (`npm test`) | done | root `npm test` → 1516 tests, 1506 pass, 0 fail, 10 skipped (= baseline 1389 + 127 of this example; the same 10 skips) |

Example total: `npm test -w @biz-ai-agent/example-overtime-requests` → 127 tests, 127 pass, 0 fail.

## Not verified / remaining

- Agent evals on a real DSH (mock or real model): needs a copy of `e2e/agent-evals.mjs` that creates `given.overtimeRequests`.
- Installing the profile on a real DSH and the IM flows (approval card, `overtime.unanswered`, number check); the graph tool module
  (commented out: needs the repository's absolute path on the DSH host).
- Web screens `/overtime-requests`, `/overtime-requests/:id` (declared routes only).
- Owner decisions above (all "to confirm"); the employees' own words for the glossary (none collected).
