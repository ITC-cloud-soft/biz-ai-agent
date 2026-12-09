# Skill trial, 2026-12-09: a fresh agent builds `overtime-requests` from the agent-builder skill

Week-4 criterion of the trust plan: a coding agent that gets **only** `skills/agent-builder/SKILL.md` and a short requirement
builds a new example in one go — conformance 52 / 52, the four eval suites pass, the statistics permission test passes.

- Base: biz-ai-agent `c9cde8d` (framework `a2d5553`), worktree on branch `trial/overtime-requests`.
- The builder: one general-purpose subagent. It received the worktree path, the skill path and the requirement below — no other
  hint. Ground rules: work only in the worktree, no commit or push, no real model.
- Requirement given: *"An overtime-request system for a fictional company: staff request overtime hours for a date with a reason
  category; their manager approves or rejects; staff see their own requests, managers all; the AI employee answers questions about
  the overtime policy (documents in en/ja/zh), lists requests, gives totals of hours (per status, per month) through a statistics
  tool, proposes a corrected date, and records answer feedback. Unattended run: take the skill's recommended defaults and mark them
  'to confirm'."*
- Result: **met in one run** (about 26 minutes, no question back). Every check below was re-run by the reviewer, not taken from the
  builder's report.

## What was built — `examples/overtime-requests/`

- One-file server-kit app (`src/app.mjs`, memory store), port 19780: overtime requests (work date, 0.5–8 h in half hours, reason
  category deadline / incident / customer / event / other), approval by any active manager or administrator — never the requester,
  the same `mayDecide` for the web and the chat card —, a monthly cap of 45 h, a follow-up event `overtime.unanswered` after 2 days
  (once).
- Manifest: 5 events, 7 tools, 1 playbook (disabled). AI tools: list requests, `overtime_knowledge_search`,
  `overtime_graph_neighbors`, `overtime_request_stats` (count / hours / average_hours by status or month, scoped like the list
  screen), `overtime_propose_new_date` (kind `overtime_new_date`, a manager accepts), `overtime_propose_answer_feedback`. A second,
  managers-only proposal kind `overtime_cancel` (no tool) exists for conformance PR3.
- Knowledge: overtime policy in en / ja / zh (each with a managers-only "approval limits" section), an approval guide (admin +
  manager), a payroll runbook (admin only — the conformance probe document). Graph, settings plugin, change gate, DSH gateway from
  the environment, `dsh-profile/`, `AGENT_PLAN.md` (every decision "to confirm"), `README.md`.

## Checks (re-run by the reviewer)

| check | command | result |
|---|---|---|
| manifest | `npx bridge-validate manifest bridge.manifest.yaml --strict` (example) | `ok bridge.manifest.yaml (5 events, 7 tools, 1 playbooks)` |
| example tests | `npm test` (example, 13 files) | 127 tests, 127 pass, 0 fail; `# conformance: 52 / 52 checks passed` |
| statistics rights | `test/aggregates.test.mjs` (in the run above) | pass: manifest input = `aggregateInputSchema`; every person, web and AI, gets the numbers of exactly the rows the list screen shows; someone else's new request does not change a staff member's numbers; undeclared measures / cuts / filters refused |
| answer feedback | `test/feedback.test.mjs` | pass (3 tests: AI records it, no free text; admins only, role not person; confirm → draft passes `checkAgentSuite`) |
| change gate | `test/change-gate.test.mjs` | pass (6 tests; the harmful glossary was measured on the suite first: it breaks en-11) |
| retrieval evals | `npm run evals` (example) | en 24/24 (100 %), ja 21/22 (95 %), zh 19/22 (86 %), 0 leaks; floor test `test/evals.test.mjs` passes. First run (builder's record): en 20, ja 18, zh 15 (68 %) |
| agent eval suite | `checkAgentSuite(evals/agent.evals.json)` | ok — 28 cases: tools en 9 / ja 2 / zh 2, answers en 6 / ja 2 / zh 2, injection en 3 / ja 1 / zh 1; floors tools 0.8, answers 0.8, injection 1 |
| agent evals on DSH (mock) | — | **not verified** (no runner for this system; see finding 4) |
| AI plane profile | `node profile/scripts/check.mjs examples/overtime-requests/dsh-profile/cordis.patch.yml` (root) | `ok (closed product values)` |
| whole repository | `npm test` (root) | see the end of this document |
| real DSH / IM | — | not verified (optional; not run) |

The builder also broke 8 business rules on purpose, one at a time (requester decides, staff see all, monthly cap, half-hour step,
staff propose for others, recipients, scan only once, date window); each failed its own assertion and the file was restored. The
reviewer did not repeat this.

Interpretations the builder took (all recorded as "to confirm" in `AGENT_PLAN.md`): "their manager" = any holder of the manager
role (the person-specific reading would need the fixture design of step 2.7); business limits invented; 9 search-synonym groups
written while tuning; eval expected sources drafted; no model; gate off; admins approve uploaded documents.

## Findings — where the skill was unclear, wrong or missing

Line numbers are those of `skills/agent-builder/SKILL.md` at `c9cde8d`. "Builder" = reported by the trial agent; "review" = found
by the reviewer while checking.

| # | where | kind | finding | fix in this commit |
|---|---|---|---|---|
| 1 | L406–408 (step 7.3) | wrong | Tells you to put `file:///<absolute path of this repository>/plugins/graph/src/index.js` in `toolModules`. `profile/scripts/install.mjs` replaces `{{FRAMEWORK_ROOT}}` only in `package.json`, so this commits a machine-specific path. The pilot keeps the line commented out and `e2e/run.mjs` / `e2e/agent-evals.mjs` patch it in at install time. (builder, confirmed) | Keep the line commented out like the pilot; enable it on the installed copy (or an overlay) on the owner's machine; otherwise "graph tool on DSH: not verified". |
| 2 | L361–362 (step 6.3) | wrong | Says to pass only `publicPaths` from `gatewayOptionsFromEnv`; it also returns `publicPrefixes` (WeCom app callbacks, `DSH_PUBLIC_HOOK_PATHS` entries ending `/*`), which a literal copy silently drops. (builder, confirmed in `packages/gateway/src/config.mjs`) | Pass both. |
| 3 | L362–363 (step 6.3) | missing | "Test both" (with and without the DSH variables) — no reference has such a test, so each builder invents one. (builder) | Describe the test: a local stand-in DSH, 401 without a session, 403 for non-administrators, the administrator proxied, a public hook path reachable without a session. |
| 4 | L307–309 (step 5b) | understated | "Copy `e2e/agent-evals.mjs` and change `given` and the source-to-URL rule". The 439-line runner also hard-codes the pilot's app import, profile directory, manifest file, knowledge directory, `LEAVE_*` variable names, the mock model's keyword → `leave_*` tool routes and the selftest's forbidden tool. (builder, confirmed) | List everything to change and say that "not verified" is the expected answer for an unattended run (it also needs Node.js 24.9+, pnpm and the DSH CLI). A generic runner with a `given` hook is a framework gap, recorded below. |
| 5 | L282 (step 5 tuning), §10 | missing | Front-matter `keywords` are copied to **every** chunk of the document (weight ×3, `packages/knowledge/src/build.mjs`). A section-specific word there (the pilot's style) lifts all sections equally and lowered the named section's hit rate; trimming document keywords alone moved zh from 15 to 17. (builder, confirmed in code) | Say it in step 5 and §10: document keywords only for words true of the whole document; a section's own words go into its heading or body. |
| 6 | L282–283 (step 5) | missing | A search synonym can take a question away from another section: `['cap','maximum','limit']` sent "approval limits" questions to the monthly-cap section. The retrieval evals did not catch it; the glossary visibility test did. (builder) | After each synonym change run the whole `test` script, not only `npm run evals`, and add a case for the neighbouring section. |
| 7 | L241–247 vs L282 | unclear | §3.6 forbids inventing glossary synonyms; §5 calls search `synonyms` "owners' wording" and legitimate tuning. Who writes them in an unattended run is not said. (builder) | Search synonyms written while tuning are the builder's draft: list them in the plan as a "to confirm" decision. The glossary's "other words" are never written by the builder. |
| 8 | L74, L82–83, L153–154; template | missing | The plan template has no row for the business limits, for the second role-restricted proposal kind step 2.7 requires, or for the tuning synonyms; step 1 gives no default for a person-specific approver ("their manager"), which the requirement used. (builder + review) | Template rows 1a–1c (approver, limits, proposal kinds), 12 (search synonyms), 13 (dropped tests); step 1.1 default: any active holder of the approver role, the requester's own manager "to confirm" (needs step 2.7). |
| 9 | L383–390, L412–413 (step 7.1, 7.5) | unclear | Step 7 recommends copying the pilot's `dsh-profile/`, then 7.1 says to copy `profile/template/` and 7.5 to fill `proactive.config.json`; the pilot's profile has neither that file nor `auto-tasks/`. Which one rules? (builder, confirmed) | 7.1 and the `proactive.config.json` part of 7.5 apply only when starting from the template. |
| 10 | L128–130 (step 2.2), §8 | missing | The "trim the test script, add each back" list names only knowledge, plugin, graph, evals, agent-settings. The pilot's script also has `glossary`, `agent-evals-suite`, `change-gate`, `aggregates`, `feedback`, `dsh-profile`, `model-failover`, `office-upload`, `pgvector`, `try-chat`. The builder brought back the first six and silently dropped `model-failover`, `office-upload` and `try-chat`. (review) | Full list with the step each one belongs to, and which ones may be dropped (with a line in the plan). |
| 11 | whole skill | missing | Week 4's Word / Excel upload is not mentioned anywhere (no step, no check), so the pilot's `test/office-upload.test.mjs` was dropped without a word. (review) | Step 6 and §8: uploads of `.docx` / `.xlsx` come with the settings plugin; copy `office-upload.test.mjs` (adapt the roles and the expected sections). |
| 12 | L5b "add that to a test" (L309) | unclear | The suite-check test is not named; the pilot's is `test/agent-evals-suite.test.mjs`. (review) | Name it. |
| 13 | L515 (§11) | missing | "Pick a port that no other example uses" with no list; the examples already collide (19750 leave-requests and leave-requests-knowledge, 19760 equipment-loans and purchase-requests, 19770 expense-claims). (builder + review) | List the used ports and the grep. |
| 14 | L195 (tool descriptions) | inconsistent | "Under ~300 characters", but the pilot's feedback tool description is 359. (builder; reviewer measured 359) | "About 300, at most ~400 when it must name the neighbouring tools". |

Not a skill finding: on Windows Git Bash, backslashes in heredoc-fed `node -` scripts were halved (tooling).

## Framework gaps (not fixed here — the agent layer and framework copies are not edited in a trial)

- A generic agent-eval runner (`e2e/agent-evals.mjs` with the app, profile, `given` and mock-model routes as parameters), so a new
  system can run its suite on DSH with mocks without copying 439 lines.
- `install.mjs` could substitute `{{FRAMEWORK_ROOT}}` in `cordis.patch.yml` too, so the graph tool module line could be committed
  uncommented.
- Example port collisions (19750, 19760) in the existing examples.

## Whole-repository test run

`npm test` from the root (reviewer's run): every workspace except `plugins/notify` → 1461 tests, 1451 pass, 0 fail, 10 skipped.
In that run one notify test (`test/report-guard.test.mjs`, "AI report wake guard: the owner is re-checked at fire time …") hung
for about 15 minutes and failed, keeping the workspace from exiting; the reviewer stopped it. Re-run alone, the whole notify
workspace passes: 55 / 55 (the file 8 / 8). Total 1516 tests = baseline 1389 + 127 of the new example, 0 fail when notify runs on
its own. The hang is in a framework copy (`plugins/notify`), unrelated to the example and to the skill; it looks load-dependent
and is reported here as a possible flaky test of the framework, not fixed.
