# Agent plan: <system-id>

Based on: biz-ai-agent <commit> (framework synced from <framework commit in framework.sync.json>).
Baseline before this work: `npm test` → <tests> tests, <fail> fail.

## Decisions (step 1 of the skill)

| # | decision | options | recommendation | status (decided by / to confirm) |
|---|---|---|---|---|
| 1 | who the agent works for, what it reads (tools × roles), what it proposes, who decides | | read + propose for every role, writes by people | |
| 1a | approver: any holder of the approver role, or a named person ("their manager" — needs the fixture design of step 2.7) | role / person | role; the person "to confirm" | |
| 1b | business limits (amounts, hours, date windows, deadlines, the "waiting too long" period) | | the narrowest that fits the requirement | |
| 1c | proposal kinds: the one(s) the AI proposes, and a second kind some role may NOT propose (conformance PR3) | | the requirement's kind for every role; a second kind for managers / admins | |
| 2 | document owners; audience of each document and section | | narrowest reasonable audience | |
| 3 | what a correct answer is (eval expected sources) | | drafted, to confirm by the owners | |
| 4 | models (base / embedding) | none (BM25F) / a model the owner names | none until decided | |
| 5 | SNS: events that notify and their recipients; document approver roles; report roles | | admin roles; managers too when there is one admin | |
| 6 | languages served | | | |
| 7 | interaction testing on SNS after the build (real DSH + a test chat account) → wire the DSH gateway from the environment, write an installable profile | yes / no | yes | |
| 8 | outbound settings opened (opt-in) and why | none / … | none | |
| 9 | statistics employees ask (measures, cuts, filters) → declared aggregates | | count + the main quantity, by status and month; never per person | |
| 10 | glossary owner; the change gate (on/off, pass line, report age, who approves when evals fail) | | gate off until the owner turns it on; 80 % / 7 days | |
| 11 | answer feedback: what is kept | reason + tools + sources + role / also a masked question | reason + tools + sources + role only | |
| 12 | search synonyms written while tuning (`synonyms` in the shared knowledge options; NOT the glossary's other words) | none / the list | the list, to confirm by the document owners | |
| 13 | pilot tests dropped (which, why) | none / … | none | |

## Parts

| part | status | evidence (command → result) |
|---|---|---|
| IT system (hooks, routes, outbox, approvals, reports) | | |
| manifest (strict) | | |
| conformance 52 / 52 | | |
| business rules (tests; each rule broken once on purpose) | | |
| knowledge (documents, index, route, handbook screen, K-01…K-08) | | |
| graph (canRead, neighbors, route, G-01…G-07, why test) | | |
| evals (first run → final; leaks) | | |
| settings plugin (/agent-settings, /me/sns, /login, approvals, reports) | | |
| statistics (aggregates: same numbers as the screen per person, web and AI; nothing undeclared) | | |
| answer feedback (proposal kind, Evals page, eval case draft) | | |
| change gate (register gets the retrieval suite; change-gate test) | | |
| agent evals (suite passes checkAgentSuite; mock run on DSH or "not verified"; real model only by the owner) | | |
| uploads and failover (office-upload, model-failover tests, mock models) | | |
| AI plane profile (dsh-profile/, check.mjs) | | |
| DSH gateway from the environment (server.mjs; with and without the variables) | | |
| whole repository (`npm test`) | | |

## Not verified / remaining

-
