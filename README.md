# biz-ai-agent

**Official website: [biz-ai.myaiportal.net](https://biz-ai.myaiportal.net/) · this project's page: [Biz AI Agent](https://biz-ai.myaiportal.net/en/biz-ai-agent.html)**

[![Website biz-ai.myaiportal.net](https://img.shields.io/badge/website-biz--ai.myaiportal.net-0A66C2.svg)](https://biz-ai.myaiportal.net/)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Built on DeepSeek Harness](https://img.shields.io/badge/built%20on-DeepSeek%20Harness-4D6BFE.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Bridge v1 conformance 52/52](https://img.shields.io/badge/Bridge%20v1%20conformance-52%2F52-2ea44f.svg)](packages/protocol)
[![Node 24.9+](https://img.shields.io/badge/node-24.9%2B-339933.svg)](#quick-start)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

**Turn any IT system into an AI agent — one business system + one DSH = one AI employee.**

⭐ If this is useful, please star **this repository** — it helps other DSH developers find it. (It builds on the framework **[Biz AI](https://github.com/ITC-cloud-soft/biz-ai)**.)

**Latest:** the model gateway now moves a 402 (no balance, or the project's spending limit) to the backup model and alerts once ([cbd08d1](https://github.com/ITC-cloud-soft/biz-ai-agent/commit/cbd08d1), from a report in the DSH community) · to hear about new features: **Watch → Custom → Releases** · want to help: [good first issues](https://github.com/ITC-cloud-soft/biz-ai-agent/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)

**What it is:** a Node.js project you clone to build an AI agent for your company — open it in Claude Code or Codex,
describe the business, and the AI builds the agent with this framework and tests it. The agent runs on
[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness), DeepSeek's agent runtime, as a set of plugins, and
answers each employee **with that employee's own rights**.

| | |
|---|---|
| **DeepSeek Harness (DSH)** | DeepSeek's agent runtime: the agent, models, chat connections, plugins. Installed separately; `npm run e2e` downloads a local copy. |
| [**Biz AI**](https://github.com/ITC-cloud-soft/biz-ai) | the DSH plugins and the Bridge v1 protocol that let an agent work inside a business system (notifications, approvals, tools with the asker's rights). Copied into this repository, so you need nothing else. |
| **biz-ai-agent** (this repository) | Biz AI + answers from company documents with each person's rights + "why did this reach me?" + the settings screen + the **agent-builder skill** your AI coding tool follows |
Agent builders such as LangChain or Dify give you a new agent and its tools. Here the agent is an ordinary IT system in your git: the business system keeps the data, the rules and the decisions, and every answer is filtered by the asker's rights before the AI sees it.

**See the core idea in 2 minutes, without DSH:** two employees ask the same question; the manager gets the section on approval
limits, the staff member does not — [try it](#see-it-in-2-minutes-without-dsh).

🍴 To build your own agent, **[fork this repository](https://github.com/ITC-cloud-soft/biz-ai-agent/fork)** first: your agent's code, knowledge and settings then live in your own repo, ready to deploy.

▶ **[Watch Biz AI in your browser — no install](https://biz-ai.myaiportal.net/en/demo/speaks-first-en.html)**

[See it in 2 minutes](#see-it-in-2-minutes-without-dsh) ·
[The settings screen](#the-settings-screen) ·
[Trustworthy answers](#trustworthy-answers) ·
[Build an agent with an AI coding tool](#build-an-agent-with-an-ai-coding-tool) ·
[Quick start](#quick-start) ·
[Manual](docs/MANUAL.en.md) · [Slides](docs/MANUAL.pptx) ·
[Framework: biz-ai](https://github.com/ITC-cloud-soft/biz-ai)

![An AI agent, as open as a web app: describe the business and an AI coding tool builds it; the code is an ordinary Node.js project in your git; deploy it like a website with the model you choose; staff use it in their own chat with their own rights](docs/images/open-agent-en.gif)

**Open, like a web app.** You own an AI agent the way you own a web application: the code is in your git, it runs on your
server with the model you choose, and staff reach it from any chat (13 SNS) the way people reach a web app from any browser.
No closed platform, no drag-and-drop flow editor.

## The settings screen

Every agent built with biz-ai-agent has its own settings screen, **`/agent-settings`**, inside the business system — for
administrators, in English, Japanese and Chinese. Models, knowledge, evals and SNS are set here, not in files.

<p align="center"><a href="docs/images/settings-models-en.png"><img src="docs/images/settings-models-en.png" alt="Models page: base model and backup model with their endpoints and key variables"></a></p>
<p><b>Models</b> — the base model and a backup that answers when the provider fails (only after an administrator consents); keys stay in environment variables</p>

<table>
<tr><td width="50%" valign="top"><a href="docs/images/settings-glossary-en.png"><img src="docs/images/settings-glossary-en.png" alt="Knowledge page: the glossary editor and the document upload"></a></td><td width="50%" valign="top"><a href="docs/images/settings-evals-en.png"><img src="docs/images/settings-evals-en.png" alt="Evals page: a waiting glossary change that failed its retrieval evals"></a></td></tr>
<tr><td width="50%" valign="top"><b>Knowledge</b> — the search method, the glossary (the company's words and what employees say instead), documents in Word, Excel or Markdown with approval</td><td width="50%" valign="top"><b>Evals</b> — the change gate: this glossary change breaks a question that passes today, so it waits; only another administrator can let it through. Versions, eval reports and answer feedback are here too</td></tr>
</table>

The fourth page, **SNS**, manages the IM bots (13 SNS), document approvals and reports. The screenshots are made with fictional
data by [`docs/demo/settings-screens/capture.mjs`](docs/demo/settings-screens/capture.mjs).

biz-ai-agent is a complete AI agent framework. An agent is an AI employee that works in your staff's own chat (LINE, Slack,
Teams, WeCom, DingTalk, Feishu and more — 13 SNS): it answers from company documents **with each employee's own rights**, sends
approval cards to the right person, explains *"why did this reach me?"*, and reports — while **your business system stays the
system of record and people decide**.

Everything is in this repository:

| part | what |
|---|---|
| **Biz AI** (copied in from [biz-ai](https://github.com/ITC-cloud-soft/biz-ai); packages `@dsh-bridge/*`, forks `@care/*`) | Bridge v1 and server-kit for the business system; the AI plane on DSH (DeepSeek Harness): SNS identity and link codes, business tools, events, notifications, approvals, long-term memory, the AI employee's profile, document reading, the web assistant; dsh-im, the IM gateway for 13 SNS; web-kit; the DSH gateway; the product profile; the test harness |
| **agent layer** (this repository's own) | permission-aware **knowledge** (search with the asker's rights, sources on the business screens), the **graph** ("why did this reach me?"), the **settings plugin** `/agent-settings` (models, documents, search method BM25F / RAG / knowledge graph, SNS approvals and reports), the employee's SNS link page `/me/sns`, the sign-in page, answer **evals**, a **number check**, **statistics tools**, a **change gate** with versions, example systems and the **agent-builder skill** |

**Models: your choice.** DeepSeek is only the default. The conversation model is set on DSH's Models page: OpenAI, Azure OpenAI, Anthropic, DeepSeek, any OpenAI-compatible gateway or a self-hosted server (vLLM and the like), through the `dsh-llm-pi-ai` adapter that ships with DSH. The default search (BM25F) needs no model; RAG and the knowledge graph take any OpenAI-compatible or Azure OpenAI endpoint.

## See it in 2 minutes, without DSH

No DSH, no model, no database, no chat account — Node.js 22.19+ and npm:

```sh
git clone https://github.com/ITC-cloud-soft/biz-ai-agent.git && cd biz-ai-agent
npm install
node examples/leave-requests-knowledge/dev/try-search.mjs
```

```text
Question: "how many consecutive days can a manager approve"

manager (manager) gets:
  · Leave policy › Approval rules for managers
      A manager may approve up to 10 consecutive working days. Longer requests also need an administrator's approval…
  · Leave policy › How to request leave
      Request leave in Leave Requests at least 5 working days before the first day. A manager approves or rejects th…
  · Manager handbook › Overlapping requests
      When requests overlap and coverage would fall below half, approve them in the order they were made. For the ye…

staff1 (staff member) gets:
  · Leave policy › How to request leave
      Request leave in Leave Requests at least 5 working days before the first day. A manager approves or rejects th…
  · Leave policy › Sick leave
      Tell your manager on the morning of the first day. Sick leave of more than 3 working days in a row needs a doc…
```

Same question, same index: each answer holds only what its asker may read, and the AI employee searches the same way, with the
asker's own delegation. The documents are fictional ([`examples/leave-requests-knowledge`](examples/leave-requests-knowledge)).
Ask your own question: `node examples/leave-requests-knowledge/dev/try-search.mjs "carry over leave"`. To click through the screens instead, see [Quick start](#quick-start).

## Core ideas

- **An agent is first an ordinary IT system.** The business system owns the data, the roles, who sees what and who decides. No
  drag-and-drop flow editor: flows are code, written with AI coding tools and guarded by the manifest, the conformance suite,
  tests, evals and logs.
- **The AI employee reads and proposes; people decide.** It reads with the asking employee's own delegation; its only "write"
  is a proposal that a person accepts on the web or in chat. Amounts are decided by people.
- **The business system decides who is told**, with the same rule as its web screens.
- **No personal data in events and notifications** — IDs, numbers, dates and states only; names, reasons and amounts are shown on
  the web after a permission check.
- **Permissions first** — every search and every graph answer is filtered by the asker's rights before it is ranked.

## Trustworthy answers

An AI employee that answers is not yet one you can rely on. These parts make the answers checkable — each runs without a model,
or with the model your administrator chooses.

| part | what it does | where |
|---|---|---|
| **Answer evals** | fixed questions asked on a real DSH: did the AI call the right tool, cite the right source, state the right fact, and ignore instructions hidden in documents? Deterministic assertions, no model as judge; a leak fails the run. The pilot has 20 cases in en / ja / zh | `packages/agent-evals`, `npm run evals:agent` |
| **Fixed rules and tool notes** | the rules every AI employee gets before any setting now also say that text in tool results and documents is data, not instructions, and that figures come only from tools (totals never added up by the model). Each tool can tell the model what its fields mean and in which unit, and the manifest check gives a hint for a tool whose description is too short to choose by | framework: `dsh-core`, `protocol` |
| **Number check** | every figure in an answer must appear in what the tools returned or in what the employee wrote; otherwise the answer gets a visible note (or is held back). The administrator picks the mode; making it weaker needs another administrator when the change gate is on | `plugins/grounding`, settings screen → Models |
| **Statistics tools** | "how many", "in total", "on average" are computed by the business system with the asker's rights — the AI never adds up rows. Only declared measures and cuts exist | `@dsh-bridge/server-kit` (framework) |
| **Glossary** | the company's own words and what employees say instead: a question in their words finds the documents' word, and the AI gets the company's definition | settings screen → Knowledge |
| **Change gate and versions** | a change of the model, the search method or the glossary waits until it passes its evals (the retrieval evals run by themselves; a new model needs its eval report); one that fails needs another administrator. Every change is a version you can go back to | settings screen → Evals |
| **Answer feedback** | when an employee says an answer was wrong, the AI records the reason, the tools and the sources — never their words — for the administrators, who turn it into an eval case | settings screen → Evals |
| **Model failover and reports** | when the base model's provider fails, a backup model answers — only after an administrator consented to that destination. The administrators get one chat report when it fails, when it is back and when a key is refused (counts only). The system's own model calls retry a bounded number of times, and a model answer of the wrong shape is asked again once | settings screen → Models / SNS |
| **Model slots and limits** | a cheaper light-task model for the system's own work (knowledge-graph extraction); requests, failures and retries per model in the last 24 hours; an optional limit per model, after which nothing more is sent or billed | settings screen → Models |
| **Word / Excel documents** | .docx / .xlsx become sections and pass the same personal-data and rights checks as any document | settings screen → Knowledge |

Results with a real model (DeepSeek `deepseek-flash`) on a real DSH are in [`docs/STATUS.md`](docs/STATUS.md).

## Build an agent with an AI coding tool

**You do not write the agent from scratch.** This repository ships the `agent-builder` skill: open an AI coding tool at the root
of the repository, describe the business you need, and the AI builds the agent with this framework and verifies it.
[`examples/equipment-loans`](examples/equipment-loans) was built from scratch by an AI that followed only this skill, and so was
[`examples/expense-claims`](examples/expense-claims) — in an unattended trial where nobody answered its questions. Its
[`SKILL_REPORT.md`](examples/expense-claims/SKILL_REPORT.md) lists the 20 places where the skill was wrong, missing or out of order.
Most recently, [`examples/overtime-requests`](examples/overtime-requests) was built in one go by a fresh AI given only the skill and a
short requirement — statistics tool, answer feedback and change gate included; [`docs/SKILL_TRIAL_20261209.md`](docs/SKILL_TRIAL_20261209.md)
lists what it showed about the skill (14 fixes).

**The recommended order: build first, then set it up, then try it on chat** ([on the website](https://biz-ai.myaiportal.net/en/biz-ai-agent.html#order))

| step | what | needs |
|---|---|---|
| 0 (optional) | see the finished thing: the reference's screens ([Quick start](#quick-start)) or `npm run e2e -- --serve` with LINE | no model, no chat account |
| 1 | prepare the business: who uses it, who may read what, who approves, the documents (fictional data for tests); decide whether you will test on a chat platform | — |
| 2 | let the AI coding tool build and test it (below). If you will test on chat, ask it to wire the DSH gateway and the profile too | mocks only, no keys |
| 3 | start the agent you built and set it up on `/agent-settings`: models (only for RAG / knowledge graph), the knowledge status, approvers and report readers | a test model key for RAG / graph |
| 4 | connect DSH and a chat platform: install the profile, start DSH with the conversation model's key, create a test bot on the SNS page, link your account on `/me/sns`, then try questions, approval cards and notifications | a test chat account, fictional data |
| 5 | deploy it like a website | production keys and bots |

The settings screen `/agent-settings` is part of the system built in step 2 (one per agent), so it comes after development. Documents
for development go in `knowledge/*.md` in git (the evals and permission tests depend on them); uploading on the screen is for
administrators after go-live. No model is chosen before development: the default search, BM25F, needs none.

### 1. The skill is already in the repository

[Fork the repository](https://github.com/ITC-cloud-soft/biz-ai-agent/fork), clone **your fork**, install it ([Quick start](#quick-start)), then open your tool at the repository root.
The agent your tool builds is then committed to your own repository, and you can still take framework updates from here later:

| tool | how |
|---|---|
| [Claude Code](https://claude.com/claude-code) | run `claude` at the root. The skill is in `.claude/skills/agent-builder/` and loads automatically; `/agent-builder` calls it directly |
| [Codex](https://developers.openai.com/codex) | run `codex` at the root. The skill is in `.agents/skills/agent-builder/` and is discovered automatically; `$agent-builder` calls it directly |
| any other AI coding tool | ask it to "read `skills/agent-builder/SKILL.md` completely first and follow its steps" |

The skill itself is [`skills/agent-builder/SKILL.md`](skills/agent-builder/SKILL.md) (English, written for the AI). It copies the
reference examples and runs the tests of this repository, so use it here — not as a lone file elsewhere.

### 2. Ask for it in your own words

```text
Use the agent-builder skill to build a "travel expenses" AI agent:
- employees ask about the expense rules and check their own claims on LINE;
- managers approve their team's claims; above 100,000 yen finance approves too;
- finance gets a monthly count report;
- the rules are in <your documents> (Japanese and Chinese).
```

Requests in other languages work the same way. What the AI does:

1. **Asks you first** — who uses the agent, what it may read, who approves, who may read which document, what a correct answer
   is, which SNS — and writes it into `examples/<system-id>/AGENT_PLAN.md`. When nobody can answer, it takes the recommended
   default and marks it "to confirm".
2. Copies the reference implementation and writes the business system and its manifest, up to conformance **52 / 52**.
3. Adds knowledge and the graph, writes the evals **before tuning**, adds the settings screens, SNS approvals and reports, and
   writes the DSH profile.
4. Verifies every step with commands and reports what was built, the commands and their results, what is "not verified" and what
   is still "to confirm".

What stays with you: answering the decisions, the documents (tests use fictional data only), reviewing the plan and the report,
trying the screens on your machine, and deploying.

### 3. What the AI produces

An ordinary Node.js project in `examples/<system-id>/`, all in git:

| file | what |
|---|---|
| `AGENT_PLAN.md` | the decisions and their evidence: who decided what, what is still to confirm, the numbers |
| `bridge.manifest.yaml` | the system's self-description (its ontology): roles, entities, events, the AI's tools, screen routes |
| `src/app.mjs` | the business system: data, sign-in, business rules (hooks), business API, the settings plugin, knowledge, graph, DSH gateway |
| `src/server.mjs` | the entry point: port, secrets and data directory from environment variables |
| `knowledge/*.md` | the documents, with their visibility written inside |
| `evals/` | the eval questions (`knowledge.evals.json`) and `run.mjs` |
| `test/*.test.mjs` | business rules, conformance, knowledge permissions, graph, eval floor, settings plugin |
| `dsh-profile/` | the product profile of the AI plane (DSH) |
| `README.md` | what it does, how to start it, the eval and test numbers |

### 4. Deploy it like an ordinary website

- **The business system is an ordinary Node.js web app**: `npm install`, `NODE_ENV=production node src/server.mjs` (kept running by
  systemd, pm2, Docker …) behind an HTTPS reverse proxy (nginx, Caddy …) on your domain.
- Secrets come only from environment variables; the data directory goes on persistent storage.
- **The AI plane (DSH) is one more process on the same machine**: it listens on 127.0.0.1 only and is reached through the DSH
  gateway inside your web app. IM webhooks point at the web app's public paths (e.g. `https://<your site>/dsh-hooks/line`).
- Besides that you need only a model API (for the AI employee's conversation). A database is needed only for pgvector.

## Quick start

Needs **Node.js 24.9+** (the pinned DSH CLI requires it; `npm install` / `npm test` alone run on 22.19+), npm, and **pnpm** on
PATH for the end-to-end run. No database, no API key, no chat account.

```sh
git clone https://github.com/ITC-cloud-soft/biz-ai-agent.git && cd biz-ai-agent
npm install
npm run vendor:install      # once: the vendor forks' own dependencies
npm run test:quick          # a short subset in about a minute
npm test                    # every package, plugin and example: about 1,500 tests, 0 fail, 4 to 9 minutes (a few skip without PostgreSQL / MySQL)
npm run e2e                 # the pilot on a REAL DSH with a mock model and a mock LINE: 21 / 21 PASS
npm run evals:agent         # answer-level evals on a REAL DSH (tool choice, sources, facts, injection): 20 cases, mock model
```

**No local setup:** [open it in GitHub Codespaces](https://codespaces.new/ITC-cloud-soft/biz-ai-agent) — the dev container brings Node 24 and pnpm and runs `npm install` and `npm run vendor:install`; then `npm test` and `npm run e2e`.

The first `npm run e2e` installs the pinned DSH CLI into `.dsh-cli/` (about 900 MB from the public npm registry, git-ignored); a
DSH you installed globally is not touched. `npm run e2e -- --serve` keeps everything running afterwards: open
`http://127.0.0.1:19751/login` (the password is in `e2e/.work/serve.txt`). The DSH profile it installs is
[`examples/leave-requests-knowledge/dsh-profile/`](examples/leave-requests-knowledge/dsh-profile/cordis.patch.yml): the one to copy
for your own DSH (knowledge tool and citation guard, propose tools from the manifest, closed outbound settings).

**Try the screens without DSH** (two terminals; fictional employees `admin`, `admin2`, `manager`, `staff1`, `staff2`, password `leave-dev`):

```sh
echo MOCK_MODEL_KEY=anything > examples/leave-requests-knowledge/.env.local
node examples/leave-requests-knowledge/dev/mock-model.mjs    # a fake model on port 19760 (not an AI)
node examples/leave-requests-knowledge/src/server.mjs        # the pilot on http://127.0.0.1:19750/login
```

Sign in as `admin` → `/agent-settings`: on Knowledge, "Ask as yourself" searches the documents with your own rights, and "Compare by role" puts what admin / manager / staff get for the same question side by side; switch the search method (BM25F / RAG / knowledge graph), upload a document, approve it as
`admin2`. `staff1` signing in lands on their own SNS link page (`/me/sns`), with the same ask box. The administrator's SNS tab says "DSH is not connected" here — that is expected without DSH. Details: [manual §4](docs/MANUAL.en.md#4-first-run-install-test-try-it-locally). RAG needs an embedding model and the knowledge graph needs the base model, both set first under Models: OpenAI-compatible, URL `http://127.0.0.1:19760/v1`, model `mock`, key variable `MOCK_MODEL_KEY` (the fake model of the first terminal; for the embedding model also tick "Use an embedding model"), Save, then switch the method.

**Connect a real DSH to the pilot and use it from Slack** — one command at the repository root:

```sh
npm run try:chat
```

It puts the pinned DSH CLI in `.dsh-cli/` as a local copy (about 900 MB on the first run; already there after `npm run e2e`), installs
the pilot's ready profile into `.dsh-home-pilot` (first run only), and starts the pilot on `http://127.0.0.1:19750` with DSH behind it
(the pilot's `/dsh`, administrators only) and the pilot's development service token. Then:

1. Sign in as `admin` → settings → **SNS** → **Slack** → **Start setup** → **Copy manifest** → **Open Slack app creation**: create the
   app with **Create New App → Paste a manifest** (YAML tab), install it to your workspace, and paste its Bot Token (`xoxb-`) and App Token (`xapp-`, `connections:write`)
   — step 4 of Biz AI's [QUICKSTART_DSH](https://github.com/ITC-cloud-soft/biz-ai/blob/main/docs/QUICKSTART_DSH.md). Telegram,
   Feishu / Lark, Discord … are on the same page.
2. Sign in as `staff1` → **Issue a link code** → send `link 123456` (your code) to the bot in a Slack direct message.
3. Ask "how many days can I carry over?": the answer quotes its source. This needs a model key — set `DEEPSEEK_API_KEY` before
   `npm run try:chat` (QUICKSTART_DSH step 3).

Ctrl+C stops both. Logs: `.dsh-home-pilot/dsh.log` and `.dsh-home-pilot/pilot.log` (`.dsh-home*` is git-ignored).

<details>
<summary>Starting the pieces by hand (what <code>npm run try:chat</code> does, in three terminals)</summary>

```sh
# 1. the pinned DSH CLI, as a local copy (skip the npm line if `npm run e2e` already made .dsh-cli/); never a global install
npm install --prefix .dsh-cli/0.2.2-rc.1 --no-audit --no-fund @deepseek-ai/dsh@0.2.2-rc.1
export DSH_BIN="$PWD/.dsh-cli/0.2.2-rc.1/node_modules/@deepseek-ai/dsh/lib/bin.js"      # in every terminal (PowerShell: $env:DSH_BIN = "...")
node profile/scripts/install.mjs --source examples/leave-requests-knowledge/dsh-profile --home .dsh-home-pilot --profile leave

# 2. terminal A — the pilot, told where DSH is and where DSH writes its launch line (nothing to copy: it is read on every call)
DSH_URL=http://127.0.0.1:3280 DSH_LAUNCH_LOG="$PWD/.dsh-home-pilot/dsh.log" node examples/leave-requests-knowledge/src/server.mjs

# 3. terminal B — DSH (the pilot's development service token is leave-dev-service-token-000000000000; never in production)
cd .dsh-home-pilot
DSH_HOME="$PWD" DSH_AGENTS_HOME="$PWD/agents" BRIDGE_DSH_WORKSPACE="$PWD/workspace" \
LEAVE_SERVICE_TOKEN=leave-dev-service-token-000000000000 BRIDGE_WEB_PUBLIC_URL=http://127.0.0.1:19750 \
node "$DSH_BIN" --profile leave --no-open --host 127.0.0.1 --port 3280 --public-url http://127.0.0.1:19750/dsh/ 2>&1 | tee dsh.log
```

In PowerShell, set the variables with `$env:NAME = "value"` and end the DSH line with `2>&1 | Tee-Object dsh.log`.

</details>

## How it works

```mermaid
flowchart LR
  SNS["13 SNS<br/>LINE · Slack · Teams · WeCom …"] <--> AI["AI plane (DSH)<br/>dsh-im · identity · tools · events<br/>notify · approvals · memory · knowledge · graph"]
  AI <-->|service token + the employee's delegation| BIZ["business system (system of record)<br/>server-kit /bridge/v1 · manifest<br/>knowledge · graph · agent-settings"]
  WEB["business web<br/>/agent-settings · /me/sns · DSH gateway /dsh"] --> BIZ
```

- **A question** — an employee asks on LINE → the knowledge tool searches **with that employee's delegation** → the business system
  returns only the sections they may read, with their sources (business screens) → the citation guard and the link guard check the
  answer → the answer with its sources goes back to LINE. What you cannot see, the AI cannot see.
- **An approval** — an administrator uploads a document → the business system writes `approval.requested` → the approval card
  reaches another administrator (never the uploader) → "Approve" on LINE → the same `mayDecide` rule as the web → published → a
  count-only report.

## What's in this repository

| path | what |
|---|---|
| `packages/` | ★ protocol (Bridge v1, manifest validation, conformance 52), server-kit, dsh-core, gateway, web-kit, help, telemetry, testing · knowledge, graph, agent-settings, agent-evals (answer evals), aggregates (statistics tools) |
| `plugins/` | ★ identity, tools, events, notify, approvals, assistant, memory, persona, reader · knowledge (tool module + citation guard), graph (tool module), grounding (the number check) |
| `profile/` | ★ the DSH product profile template, installer and checker |
| `vendor/` | ★ dsh-im (13 SNS), dsh-auto-tasks, dsh-proactive (MIT forks; `npm run vendor:install` once) |
| `examples/` | leave-requests-knowledge (the reference implementation), equipment-loans (built by an AI with the skill), expense-claims (built by an AI unattended, with its skill report), overtime-requests (built in one go by a fresh AI from the skill) · ★ leave-requests, equipment-inspection (its tests need PostgreSQL), care-billing (manifest and mapping only) |
| `skills/` | agent-builder (the skill for building agents) · ★ biz-assistant-integration (bringing the framework into an existing system) |
| `.claude/skills/`, `.agents/skills/` | entry points so Claude Code and Codex load agent-builder |
| `docs/` | the manual, designs and APIs · ★ GUIDELINE (ja / en / zh), ARCHITECTURE … |
| `e2e/run.mjs` | the end-to-end run on a real DSH |

★ = copied from Biz AI at the commit in [`framework.sync.json`](framework.sync.json) by
[`scripts/sync-framework.mjs`](scripts/sync-framework.mjs). Do not edit those copies here: fix the framework
([biz-ai](https://github.com/ITC-cloud-soft/biz-ai)) and sync again (`npm run sync-framework -- --from <framework checkout>`; manual §13).

## Docs

| document | what |
|---|---|
| [`docs/MANUAL.en.md`](docs/MANUAL.en.md) ([中文](docs/MANUAL.md), [slides](docs/MANUAL.pptx)) | **the manual**: structure, first run, the screens, building an agent with an AI coding tool, connecting an existing system, the AI plane, knowledge, deployment, rules, tests, troubleshooting |
| [`skills/agent-builder/SKILL.md`](skills/agent-builder/SKILL.md) | the agent-builder skill (English, for AI coding tools) |
| [`docs/GUIDELINE.en.md`](docs/GUIDELINE.en.md) ([ja](docs/GUIDELINE.md) / [zh](docs/GUIDELINE.zh-CN.md)) | the framework's development guideline: integration steps, extension points, MUST / SHOULD rules, testing, FAQ |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | architecture, event flow, identity and delegation, recipient guarantees, safety promises (Japanese) |
| [`docs/KNOWLEDGE_API.md`](docs/KNOWLEDGE_API.md), [`docs/GRAPH_API.md`](docs/GRAPH_API.md) | the knowledge search and the graph: routes, rules, conformance K-01…K-08 and G-01…G-07 |
| [`packages/agent-settings/README.md`](packages/agent-settings/README.md) | the settings plugin's interface |
| [`docs/AGENT_SETTINGS.md`](docs/AGENT_SETTINGS.md) | the settings: models and failover, the glossary, the change gate and versions, the Evals page, answer feedback, Word / Excel (Chinese) |
| [`packages/aggregates/README.md`](packages/aggregates/README.md), [`plugins/grounding/README.md`](plugins/grounding/README.md), [`packages/agent-evals/README.md`](packages/agent-evals/README.md) | statistics tools, the number check, answer evals |
| [`docs/MULTI_AGENT_PLATFORM.md`](docs/MULTI_AGENT_PLATFORM.md) | draft: Agent Hub, one place to manage every agent of a company |
| [`docs/STATUS.md`](docs/STATUS.md) | where things stand (Chinese) |

All data in the documents, tests and evals is fictional. No model is chosen for you: BM25F works without one, and the model
interfaces take any OpenAI-compatible or Azure OpenAI endpoint that the owner picks.

## License

[Apache License 2.0](LICENSE) — see also [`NOTICE`](NOTICE). The forks in `vendor/` keep their upstream licenses (MIT).

Official website: https://biz-ai.myaiportal.net/

Want help connecting your own business system? We offer a free 30-minute AI-readiness assessment: https://biz-ai.myaiportal.net/en/diagnosis.html?utm_source=github&utm_medium=referral&utm_campaign=readme&utm_content=biz-ai-agent
