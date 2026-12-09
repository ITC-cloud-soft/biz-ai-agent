# overtime-requests: an AI employee for overtime requests

A new example system built with [`skills/agent-builder`](../../skills/agent-builder/SKILL.md) (unattended run), starting from
`examples/leave-requests-knowledge`. Employees of a fictional company (Example Co.) request overtime.

- A staff member requests **overtime hours for one work date** with a **reason category** (`deadline`, `incident`, `customer`,
  `event`, `other` — no free-text reason). Hours in half hours, 0.5 to 8 per request; the work date from 7 days back to 60 days
  ahead; at most **45 hours per employee per calendar month** (pending + approved).
- A **manager or an administrator approves or rejects** it — on the web or with the approval card in their own chat — never the
  requester (a manager's own request is decided by another manager or an administrator). A request waiting 2 days is followed up
  once (`overtime.unanswered` → the requester and the managers).
- Staff see their own requests; managers and administrators see all.
- The AI employee answers questions about the **overtime policy** (documents in English, Japanese and Chinese) with the asking
  employee's own rights, **lists requests**, gives **totals of hours and counts per status and per month** through the statistics
  tool (the system sums, never the model), **proposes a corrected work date** (a manager accepts), explains **why an approval
  reached someone** (the graph), and **records answer feedback** for the administrators. It only reads and proposes; people decide.

One file (`src/app.mjs`), the kit's memory store, fictional data only.

| part | what | evidence |
|---|---|---|
| IT system | requests, approvals (`mayDecide`: active admin / manager, never the requester — the web route and the chat card), monthly cap, outbox (`kit.tx` + `kit.emitEvent`), the unanswered scan (`minDays` for the fixtures), proposals `overtime_new_date` (every role; staff their own) and `overtime_cancel` (managers), report `daily_overtime`, `piiScan` | `test/app.test.mjs` (10), each rule broken once on purpose, conformance **52 / 52** |
| ontology | `bridge.manifest.yaml`: roles, entity `overtime_request` (screen link), `overtime.unanswered`, audience rule `requester_and_managers`, 7 tools, playbook `unanswered_followup` (off), report, glossary | `bridge-validate manifest --strict` → `ok` |
| knowledge | `knowledge/*.md`: `overtime-policy` (en), `zangyo-kitei` 残業規程 (ja), `jiaban-zhidu` 加班制度 (zh) — every role, one section each for admin / manager only; `overtime-approval-guide` (admin / manager); `overtime-payroll-runbook` (admin) | `test/knowledge.test.mjs` (10), `test/plugin.test.mjs` (5), `test/glossary.test.mjs` (6) |
| graph | `canRead` (the screens' rule) + `neighbors` (`requested_by`, `approval`, `subject`, `required_role`, `decided_by`) | `test/graph.test.mjs` (4): G-01…G-07, the "why" test |
| evals | `evals/knowledge.evals.json`: 24 en, 22 ja, 22 zh; `evals/agent.evals.json`: 28 whole-turn cases | `npm run evals`, `test/evals.test.mjs` (3), `test/agent-evals-suite.test.mjs` (2) |
| statistics | `OVERTIME_STATS`: `count`, `hours`, `average_hours` by `status` / `month`, filters `status`, `from`, `to` (work date) | `test/aggregates.test.mjs` (5) |
| answer feedback | kind `overtime_answer_feedback` (`feedbackProposalKind`), tool `overtime_propose_answer_feedback` | `test/feedback.test.mjs` (3) |
| settings | `@dsh-bridge/agent-settings`: `/agent-settings`, `/me/sns`, `/login`, document approvals, the change gate, the DSH gateway from the environment | `test/agent-settings.test.mjs` (13), `test/change-gate.test.mjs` (8) |
| AI plane | `dsh-profile/` | `node profile/scripts/check.mjs …` → ok; `test/dsh-profile.test.mjs` (5) |

```sh
npm install                                                      # at the biz-ai-agent root
npm run validate -w @biz-ai-agent/example-overtime-requests      # ok
npm test -w @biz-ai-agent/example-overtime-requests              # 127 tests (conformance 52 / 52)
npm run evals -w @biz-ai-agent/example-overtime-requests         # the retrieval eval report
npm start -w @biz-ai-agent/example-overtime-requests             # http://127.0.0.1:19780 (see "Starting it")
```

## Roles, reads and proposals

| role | scope | AI reads (manifest tools) | AI may propose | decides |
|---|---|---|---|---|
| admin | all | requests, unanswered requests, statistics, knowledge, graph | `overtime_new_date`, `overtime_cancel` (no tool yet), answer feedback | approvals (not their own requests), proposals |
| manager | all | requests, unanswered requests, statistics, knowledge, graph | `overtime_new_date`, `overtime_cancel` (no tool yet), answer feedback | approvals (not their own requests), proposals |
| staff | own | their own requests and statistics, knowledge, graph (their own objects) | `overtime_new_date` (their own pending requests), answer feedback | nothing |

Every write (`POST /api/overtime-requests`, decisions, users, the scan) is people only: a delegation gets 403.

## Decisions taken without asking — **to confirm**

Unattended run: each is the skill's recommended default or the narrowest reasonable reading (also in `AGENT_PLAN.md`).

1. **Who decides**: "their manager" is read as **any active manager or administrator, never the requester** (role-based). A
   person-specific approver (the requester's own line manager) needs a reporting line the requirement does not give; conformance
   can still reach 52 / 52 with it (skill step 2.7), but it is not built.
2. **Business limits** (fictional): 0.5–8 hours per request in half hours; work date 7 days back to 60 days ahead; monthly cap 45 h
   (pending + approved, rejected / cancelled do not count); approval expires after 7 days; follow-up after 2 days, once.
3. **Reason categories**: `deadline`, `incident`, `customer`, `event`, `other` — no free-text reason (personal data).
4. **Proposals**: `overtime_new_date` corrects the work date only (hours and category stay; the monthly cap of the new month is
   checked on propose and on accept); reviewers are the managers / administrators (server-kit reviews proposals by role — there is
   no "the requester accepts"). `overtime_cancel` is a second, managers-only kind (needed for conformance PR3) without a manifest
   propose tool.
5. **Documents**: owners not known; the narrowest reasonable audience: the approval limits (30 h per employee per month,
   department head above that, health interview) are for admin / manager in all three languages; the approval guide for admin /
   manager; the payroll runbook for admin.
6. **Evals**: expected sources drafted by the builder — to confirm by the document owners.
7. **Models**: none (BM25F). No model, endpoint or key chosen; failover off. Administrators set them on `/agent-settings`. When the
   owner wants failover: set `AGENT_MODEL_GATEWAY_TOKEN` (32 characters or more) where this system runs and, with the same value,
   where DSH runs.
8. **SNS**: `overtime.unanswered` → the requester and the active managers / administrators. Document approvers and knowledge report
   readers: the plugin default (`admin`). With one administrator their own uploads have no approver until managers are made
   approvers on the SNS page (`sns.approverRoles`) — to confirm.
9. **Languages**: en, ja, zh (one document per language).
10. **Interaction testing on SNS**: assumed yes — `src/server.mjs` reads the DSH gateway from the environment, `dsh-profile/`
    installs (not run here).
11. **Statistics**: `count`, `hours`, `average_hours` by status and month (of the work date), filters status / from / to — scoped
    like the list screen. No cut per person or per category. Anything else: "the system does not give that figure".
12. **Glossary and change gate**: manifest glossary only (overtime, monthly cap, unanswered, graph, knowledge); the words employees
    really use are for the owner to add on the settings screen (**to add**: none collected). Gate off; pass line 80 %, reports
    valid 7 days. A model report reaches the gate with `AGENT_EVALS_TOKEN` + `--report-to`, or by adding `agent-evals.json` on
    the Evals page.
13. **Answer feedback**: reason, tools, sources, role — no words, no name. A masked question: not offered by the framework (to
    confirm, not built).
14. **Search synonyms** (`KNOWLEDGE_SYNONYMS` in `src/app.mjs`, shared with `evals/run.mjs`): written by the builder while tuning
    (request/ask/apply, least/smallest/minimum, cap/maximum, rest/saturday/sunday/weekend, 上限/最大/最高, 割増/パーセント,
    休息日/周末, 晚上/夜里/夜间, 事后/补申请) — to confirm by the document owners.

## Retrieval evals

| | en (24) | ja (22) | zh (22) | leaks |
|---|---|---|---|---|
| first run (before any tuning) | 20 (83 %) | 18 (82 %) | 15 (68 %) | 0 |
| final | 24 (100 %) | 21 (95 %) | 19 (86 %) | 0 |

Tuning, in order: (1) the documents' front-matter keywords were cut to the general words (`overtime, extra hours` …): a
document keyword reaches every section of the document, so section words there (`调休`, `月の上限` …) lowered the coverage of
the very section they named (en 21, ja 19, zh 17); (2) the synonym groups above (en 24, ja 21, zh 19); then `limit` was taken out
of the `cap` group again because it pulled "approval limits" questions to the monthly cap (no eval change). Still failing:
ja-03 休日出勤, zh-06 补申请, zh-08 每个月最多…, zh-14 多长时间内 (Chinese questions whose words straddle bigrams). Floor in
`test/evals.test.mjs`: en 24, ja 21, zh 19, 0 leaks. Thresholds unchanged.

## Not verified

- **Agent evals on DSH** (`evals/agent.evals.json`): the suite passes `checkAgentSuite` and every source / tool it names exists,
  but there is no runner for this system (`e2e/agent-evals.mjs` knows only the pilot's `given.leaveRequests`) — not run, with the
  mock model or with a real one. The owner's real-model command, once a runner exists:
  `node e2e/agent-evals.mjs --suite examples/overtime-requests/evals/agent.evals.json --model-url … --model … --key-env <VARIABLE NAME> --repeat 3`.
- **Real DSH**: the profile passes `check.mjs`; installing it and the IM flow (approval card, `overtime.unanswered`, the number check)
  were not run. The graph tool module stays commented out in `dsh-profile/cordis.patch.yml` (it needs this repository's absolute
  path on the DSH host).
- **Web screens** `/overtime-requests`, `/overtime-requests/:id` are declared routes only (no HTML), as in the reference.

## Starting it

`node src/server.mjs` (or `npm start -w @biz-ai-agent/example-overtime-requests`): port `OVERTIME_PORT` (19780), host
`OVERTIME_HOST`, seed password `OVERTIME_SEED_PASSWORD` (dev default `overtime-dev`; employees admin / admin2 / manager / staff1 /
staff2), `OVERTIME_SERVICE_TOKEN` / `OVERTIME_BFF_SECRET` (required with `NODE_ENV=production`), `OVERTIME_WEB_URL`,
`OVERTIME_DATA_DIR` (default `.data/`, git-ignored).

DSH gateway (`packages/gateway/README.md`): without `DSH_URL` / `DSH_LAUNCH_LOG` / `DSH_SUPERVISE=1` / `DSH_LAUNCH_TOKEN` the app
starts without `/dsh`. With `DSH_URL` and a launch token it mounts `/dsh` for administrators only; `DSH_PUBLIC_HOOK_PATHS` lists the
IM webhooks (e.g. `/dsh-hooks/line`) that reach DSH without a session.

```sh
curl -c jar -H 'content-type: application/json' -d '{"loginId":"manager","password":"overtime-dev"}' http://127.0.0.1:19780/api/auth/login
curl -b jar 'http://127.0.0.1:19780/bridge/v1/knowledge/search?q=maximum%20overtime%20per%20month'
curl -b jar 'http://127.0.0.1:19780/bridge/v1/aggregates/overtime-requests?measure=hours&groupBy=status'
```

## AI plane (`dsh-profile/`)

A copy of the pilot's profile with the overtime-requests values: bridge-apps (`overtime-requests`, namespace `overtime`,
`OVERTIME_API_URL` / `OVERTIME_SERVICE_TOKEN`, `generateTools: false`), the knowledge tool module + citation guard
(`@dsh-bridge/plugin-knowledge`), the number check (`@dsh-bridge/plugin-grounding`), `generateProposals: true`
(`overtime_propose_new_date` → `overtime_new_date`, `overtime_propose_answer_feedback` → `overtime_answer_feedback`), link guard and
notify URLs on port 19780, presets `business-assistant` and `overtime-assistant` (the playbook's) with `knowledgeRules`,
`groundingRules('en')` and `feedbackRules`. Outbound settings closed (no opt-in). Install:
`node profile/scripts/install.mjs --source examples/overtime-requests/dsh-profile --home <isolated home> --profile overtime --framework-root .`
