# biz-ai-agent user manual

**English** · [简体中文](MANUAL.md)

> Matches biz-ai-agent `main` (which commit of the Biz AI framework is copied in: see [`framework.sync.json`](../framework.sync.json))
>
> Readers: **developers who build AI agents** with this framework (chapters 1–9), **people who deploy and operate it** (chapters 10–14), and **the administrators and employees who use the agent** (chapter 5).
>
> The steps in chapter 4 (except pgvector) were run for real in a freshly cloned repository (Windows 11, Node.js 24.19, npm 11, pnpm 10); the other chapters were checked point by point against the code. Shell commands are written for POSIX sh (on Windows, use Git Bash).

## Contents

1. [What this is](#1-what-this-is)
2. [Overall structure](#2-overall-structure)
3. [Repository layout](#3-repository-layout)
4. [First run: install, test, try it locally](#4-first-run-install-test-try-it-locally)
5. [Using the screens: administrators, employees, approvers](#5-using-the-screens-administrators-employees-approvers)
6. [Building a new AI agent: hand it to an AI coding tool](#6-building-a-new-ai-agent-hand-it-to-an-ai-coding-tool)
7. [Connecting an existing business system](#7-connecting-an-existing-business-system)
8. [The AI plane: DSH, profile and plugins](#8-the-ai-plane-dsh-profile-and-plugins)
9. [The knowledge layer: documents, search methods, graph, evals](#9-the-knowledge-layer-documents-search-methods-graph-evals)
10. [Deployment and configuration](#10-deployment-and-configuration)
11. [Security rules (mandatory)](#11-security-rules-mandatory)
12. [Tests and completion criteria](#12-tests-and-completion-criteria)
13. [Maintenance: syncing the framework, upgrading](#13-maintenance-syncing-the-framework-upgrading)
14. [Troubleshooting](#14-troubleshooting)
15. [Reference documents](#15-reference-documents)

---

## 1. What this is

**biz-ai-agent is a complete AI agent framework: it turns any IT system into an AI employee (an AI agent / AI assistant).**

> **You do not write the agent from scratch.** The repository ships with a skill for building agents: open an AI coding tool such as Claude Code or Codex in the repository, describe your business needs, and the AI develops and tests the agent following this framework (chapter 6). The finished agent is published like an ordinary website (6.4).

This repository follows **one DSH per business**: one business system (the system of record) is paired with one DSH (the AI plane), and together they make one AI agent.

It has two parts, both in this repository:

| Part | Contents |
|---|---|
| **Biz AI** (copied in by `scripts/sync-framework.mjs`: `packages/`, `plugins/`, `profile/`, most of `vendor/`, three reference examples and some documents; package names `@dsh-bridge/*`, the forks in vendor are `@care/*`) | The business-system side: the Bridge v1 protocol and server-kit. The AI plane (DSH): the core and the plugins for SNS identity linking, business tools, business events, notifications, approvals, long-term memory, the AI employee profile, document reading and the web assistant. The IM gateway dsh-im for 13 SNS; the guards for automatic tasks and proactive delivery; the business web components web-kit; the DSH gateway; the product profile template; test tools |
| **The agent layer** (biz-ai-agent's own code, also named `@dsh-bridge/*`) | The knowledge layer `packages/knowledge` + `plugins/knowledge` (document search by permission, with sources); the semantic graph `packages/graph` + `plugins/graph` ("why was this sent to me?"); the settings plugin `packages/agent-settings` (models, knowledge documents, the search method BM25F / RAG / knowledge graph, SNS approvals and reports, each employee's own SNS link page, the sign-in page); two examples; the `agent-builder` skill |

### 1.1 Core ideas (read this first)

- **An agent is first of all an ordinary IT system.** The business system is the only source of truth (the system of record): the data, the roles, who may see what and who decides all live in the business system. There is no drag-and-drop flow editor — flows are code, written with a coding agent and guarded by the manifest, the conformance tests, business tests, evals and logs.
- **The AI employee only reads and proposes; people decide.** The AI employee reads data with **the rights of the employee who asked** (delegation). The only "write" its tools can do is a proposal, which runs only after a person accepts it on the web or in chat. Amounts and the like are decided by people.
- **The business system decides who is notified.** The recipients of notifications, approval cards and reports are decided by the business system's hooks (`recipientsFor`, `approvals.approvers`), with the same rule as the permission check on the web.
- **Events and notifications carry no personal data.** Event payloads and the text parameters of notifications and cards contain only IDs, numbers, dates and states; names, contents, reasons, amounts and so on are shown only on the web, after the permission check. When the AI answers an employee's own question, it uses only what that employee may see.
- **Permission first.** Every knowledge search and every graph answer is first filtered by the asker's permissions, and only then ranked.

### 1.2 Mapping to the five layers of an agent

| Agent layer | In this framework |
|---|---|
| Schema (semantic layer, ontology) | `bridge.manifest.yaml`: roles, entities, events, tools, playbooks, reports, glossary; the skeleton of the graph is generated from it |
| Data (data layer) | The business system itself (a server-kit application, or an existing system + Bridge v1) |
| Action (governed action layer) | Proposals and approvals, decided by the business system's rules |
| Agent (agent layer) | The AI employee on DSH; bridge-tools gives it the business tools, and knowledge search and "why was this sent to me" are added as tool modules of bridge-tools |
| Memory (memory layer) | bridge-memory (long-term memory, with a personal-data check before saving) and the documents of the knowledge layer |

---

## 2. Overall structure

```mermaid
flowchart LR
  subgraph SNS["13 SNS"]
    L[LINE / Slack / Teams / WeCom / DingTalk / Lark …]
  end
  subgraph AI["AI plane (DSH)"]
    IM[dsh-im<br/>IM gateway]
    CORE[dsh-core<br/>app registry・delegation]
    P[plugins: identity・tools・events・notify<br/>approvals・memory・persona・reader・assistant<br/>knowledge search・why was this sent to me (tools modules)]
  end
  subgraph BIZ["Business system (system of record)"]
    KIT[server-kit<br/>Bridge v1 /bridge/v1/*]
    MF[bridge.manifest.yaml]
    KN[knowledge・graph<br/>agent-settings]
    APP[business data・rules・hooks]
  end
  subgraph WEB["Business web"]
    UI[screens: /agent-settings・/me/sns<br/>approvals・web assistant]
    GW[DSH gateway /dsh]
  end
  L <--> IM
  IM <--> P
  P <--> CORE
  CORE <-->|service token + delegation token| KIT
  KIT --- APP
  KIT --- MF
  KIT --- KN
  UI --> KIT
  GW -->|people allowed by isAllowed (example: administrators)<br/>public paths for IM webhooks| AI
```

**The flow of one question (example: an employee asks about the leave rules on LINE)**

1. The employee messages the organisation's bot on LINE → dsh-im receives it, and bridge-identity finds out which employee this is (the employee must have linked the account with a link code first).
2. The AI employee decides to call the tool `leave_knowledge_search` → the tool calls the business system's `GET /bridge/v1/knowledge/search` **with this employee's delegation**.
3. The business system filters the documents by the employee's roles and returns the passages the employee may see, with their sources (the URLs of business web screens).
4. The AI writes the answer. The citation guard (`bridge-knowledge-guard`) checks that the answer cites the sources returned in this turn with `[n]`, and appends a sources section if it does not; the link guard (bridge-identity's `linkGuard`) removes links that do not belong to the business web.
5. The answer goes back to LINE.

**The flow of one approval (example: an administrator uploads a knowledge document)**

1. Administrator A uploads a document on `/agent-settings` → the business system first runs the personal-data check (if anything is found, the upload is refused and never reaches approval) → in a transaction it writes the event `approval.requested` and saves the document as pending approval. (When "needs an approval" is turned off in the settings, an upload is published at once.)
2. bridge-events pulls the events → bridge-approvals asks the business system to deliver cards (`POST /bridge/v1/approvals/:id/deliveries`), and the business system decides with the hook `approvals.approvers` who gets one → the approval card reaches administrator B on LINE (**the uploader never gets it and cannot approve**).
3. B presses 「承認」 ("Approve") on LINE (or "Approve" on the web) → the business system checks with the same `mayDecide` rule → it writes `approval.decided`, and the document becomes published.
4. When the index has been rebuilt, `knowledge.updated` is written, and its report (counts only) goes to the report roles.

---

## 3. Repository layout

```
biz-ai-agent/
├─ packages/            packages (npm workspaces)
│   ├─ protocol           ★ Bridge v1: OpenAPI, manifest validation (bridge-validate), 52 conformance checks
│   ├─ server-kit         ★ business-system side: createBridgeApp, hooks, store, event outbox, /bridge/v1/*
│   ├─ dsh-core           ★ AI plane core: app registry (bridge-apps), delegation, guardTool, helpRules
│   ├─ gateway            ★ DSH gateway for the business web (/dsh/*, only for people allowed by isAllowed)
│   ├─ web-kit            ★ React components for the business web: ImBotsShell, SnsLinkPage, NotifyPrefsCard, AiProfilePage …
│   ├─ help               ★ operation manual → index → role-aware answers to "how do I…"
│   ├─ telemetry          ★ log format
│   ├─ testing            ★ test tools: mock LLM / LINE, isolated DSH home, pinned DSH CLI
│   ├─ knowledge            knowledge layer (business side): search by permission, PII check, BM25F / vectors / reranking, evals
│   ├─ graph                semantic graph: manifest → skeleton, neighbors, explainReach
│   └─ agent-settings       settings plugin: /agent-settings, /me/sns, sign-in page, pgvector, knowledge graph
├─ plugins/             DSH plugins
│   ├─ identity  tools  events  notify  approvals  assistant  memory  persona  reader   ★
│   ├─ knowledge            knowledge search tool (a bridge-tools module) + citation guard bridge-knowledge-guard
│   └─ graph                "why was this sent to me" tool (a bridge-tools module)
├─ profile/             ★ DSH product profile template (template/) and install / check scripts (scripts/install.mjs, check.mjs)
├─ vendor/              ★ dsh-im (13 SNS), dsh-auto-tasks, dsh-proactive (forks, each with its own npm)
├─ examples/
│   ├─ leave-requests-knowledge   reference implementation (pilot): leave requests + knowledge + graph + settings + DSH gateway
│   ├─ equipment-loans            example built from scratch with the agent-builder skill
│   ├─ leave-requests  equipment-inspection   ★ the framework's reference systems (equipment-inspection's tests need PostgreSQL)
│   └─ care-billing               ★ manifest, registry and mapping table only; the business code is in a non-public repository
├─ .claude/skills/agent-builder/   skill entry loaded automatically by Claude Code (points to skills/agent-builder)
├─ .agents/skills/agent-builder/   skill entry loaded automatically by Codex (same)
├─ skills/
│   ├─ agent-builder              the body of the agent-building skill (this repository's main skill, English)
│   └─ biz-assistant-integration  ★ skill for connecting the framework to a business system (English)
├─ docs/                manuals, designs, APIs; ★ GUIDELINE (ja / en / zh), ARCHITECTURE and others
├─ e2e/run.mjs          end-to-end test on a real DSH
└─ scripts/sync-framework.mjs     syncs the ★ parts from the framework
```

★ = copied in from Biz AI (do not change it here; see chapter 13).

---

## 4. First run: install, test, try it locally

### 4.1 Prerequisites

- **Node.js 24.9 or later** (24 recommended) and npm. `npm install` / `npm test` run on 22.19 or later, but the DSH CLI used by e2e (`@deepseek-ai/dsh@0.2.2-rc.1`) needs 24.9 or later.
- **pnpm** (needed only for e2e and for installing a DSH profile; DSH uses it to install the profile's plugins).
- Windows, macOS or Linux.
- The first e2e run downloads the pinned DSH CLI from the public npm registry (about 900 MB, kept in `.dsh-cli/`, ignored by git); no account is needed.
- No database is needed. PostgreSQL + pgvector (Docker image `pgvector/pgvector:pg17`) is needed only if you want pgvector for RAG.

### 4.2 Install and test

```sh
git clone <biz-ai-agent repository> && cd biz-ai-agent
npm install
npm run vendor:install      # first time: the vendor packages' (dsh-im etc.) own dependencies
npm test                    # all packages, plugins and examples: about 1,300 tests, 4 to 9 minutes
npm run test:quick          # only a short subset, about 1 minute
```

- Expected result: **0 failures**, with a few skips (measured: 1284 tests, 1273 passed, 11 skipped). The skipped ones are:
  - the PostgreSQL tests when `FW_TEST_DATABASE_URL` is not set (server-kit's store tests and the whole equipment-inspection example);
  - the MySQL / TiDB tests when `FW_TEST_MYSQL_URL` is not set;
  - conformance against an external system when `BRIDGE_BASE_URL` is not set;
  - one pgvector test when `AGENT_TEST_PG_URL` is not set (the other pgvector tests still run on the built-in PGlite).
- The output of the three examples equipment-loans, leave-requests and leave-requests-knowledge contains `# conformance: 52 / 52 checks passed`; equipment-inspection runs only when `FW_TEST_DATABASE_URL` is set.
- Some packages in the `vendor:install` lock files come from npmmirror (a public mirror), which can be slow on restricted networks.

### 4.3 Try the reference implementation locally (no DSH needed)

1. Write one line in `examples/leave-requests-knowledge/.env.local` (this file is ignored by git, and is read once at startup, only when `NODE_ENV` is not `production`):

   ```sh
   MOCK_MODEL_KEY=anything
   ```

2. Open **two terminals** and start:

   ```sh
   node examples/leave-requests-knowledge/dev/mock-model.mjs   # mock model, port 19760 (change with MOCK_MODEL_PORT)
   ```

   ```sh
   node examples/leave-requests-knowledge/src/server.mjs       # the pilot, port 19750 (change with LEAVE_PORT)
   ```

   The mock model is not an AI. It accepts any key and only lets the RAG and knowledge-graph flows run on your machine. Its port is the same as equipment-loans' default port, so do not run both at once.

3. Open `http://127.0.0.1:19750/login`. The fictional employees are `admin`, `admin2` (administrators), `manager` (manager), `staff1` and `staff2` (staff); the development password is `leave-dev` (change with `LEAVE_SEED_PASSWORD`).
   - Sign in as `admin` → you land on `/agent-settings`. The sign-in page always goes to `/agent-settings` by default; staff and managers are sent on from there to their own `/me/sns` (the settings API `/api/agent/*` stays 403 for them).
4. On the "Models" page, under "Base model": enter `http://127.0.0.1:19760/v1` as the Base URL and any model name (for example `mock`), choose "Environment variable" for the API key and enter `MOCK_MODEL_KEY` → press "Save" first, then "Test connection" (the test uses the saved settings; without saving it shows `no_key`). To try RAG, set up the "Embedding model" the same way and turn on "Use an embedding model".
5. On the "Knowledge" page: switch the search method (BM25F / RAG (vector database) / Semantic knowledge graph) → "Apply and rebuild". Upload a document (choose a file or "Type the text", and choose who may read it), then sign in as `admin2` and press "Approve" on the same page.
6. The "SNS" page saying "DSH is not connected" is normal: the local trial has no DSH gateway, and approval cards are not sent to SNS either (approval happens on the web only). To see the SNS part, use `--serve` from 4.4.
7. To use pgvector:

   ```sh
   docker run -d --name biz-ai-agent-pgvector-test -e POSTGRES_PASSWORD=<random> -e POSTGRES_DB=agent_vectors_test \
     -p 127.0.0.1:55433:5432 pgvector/pgvector:pg17
   # add to .env.local: AGENT_VECTOR_DB_URL=postgres://postgres:<password>@127.0.0.1:55433/agent_vectors_test
   ```

   Restart `server.mjs`, then choose PostgreSQL + pgvector as the vector store on the "Knowledge" page (it is the default only when there is no settings file in `.data/` yet). The program creates the `vector` extension by itself.

The data (employees, requests, sign-in sessions) is in memory and is gone after a restart; the settings, uploaded documents, vector file and graph JSON are in `examples/leave-requests-knowledge/.data/` (change with `LEAVE_DATA_DIR`; ignored by git).

### 4.4 Run on a real DSH (e2e)

```sh
npm run e2e                 # all 15 checks PASS; the first run downloads the DSH CLI and takes about 4 minutes in total, later runs about 1 minute
npm run e2e -- --serve      # stays up after the run so you can look in a browser (end with Ctrl+C)
```

- It uses **a real DSH** (the pinned CLI) + the profile template and plugins in this repository + a mock model + a mock LINE. It connects to no real IM or model, needs no database, and generates new random secrets every time.
- Ports: 19751 (the pilot), 3251 (DSH), 3252–3254 (mock model, mock LINE, gateway). If one is taken it reports `port … is already in use`; change them with `BIZ_AI_E2E_PORTS="app=…,dsh=…,llm=…,line=…,gateway=…"`.
- With `--serve`, open `http://127.0.0.1:19751/login` after all scenarios have run; the five employees share one password, written in `e2e/.work/serve.txt`.
- What it checks: the profile installation (the knowledge and graph tool modules, the citation guard, the link guard URL); DSH starting in an isolated home; five employees linking LINE with link codes; the SNS page of the settings screen reaching dsh-im through the DSH gateway (administrators only); an employee's `/me/sns` showing only their own links; knowledge search and sources by permission; restricted sections staying invisible to staff; document upload → approval on LINE → report; a leave request on the web → the manager's approval card on LINE → "why was this sent to me".
- Results: `e2e/.work/result.json` (with `--serve`, written after Ctrl+C); logs: `e2e/.work/dsh.log`, `install.log`.

---

## 5. Using the screens: administrators, employees, approvers

The settings screen, `/me/sns` and the sign-in page support Japanese / English / Chinese (`?lang=ja|en|zh` wins; otherwise the browser's language; if nothing matches, Japanese), follow the system's light / dark mode, and work at phone width. (The `/handbook/...` screens in the examples are plain HTML and are not covered here.)

### 5.1 Sign in: `/login`

The sign-in page provided by the settings plugin (`signInPage`). The business system decides with `redirectToSignIn` which screens need a sign-in: opening one of them without being signed in goes here first, and after signing in you return to the original screen. Only the business system checks the password; the AI never sees it. Systems that already have a sign-in screen use their own.

### 5.2 Administrators: AI agent settings `/agent-settings` (only for `adminRoles`, default `admin`)

| Page | What you can do |
|---|---|
| **Overview** | The search method, the number of documents, the number of indexed sections, the SNS connection state; setup progress (base model, embedding model, documents, the organisation's IM bot, your own SNS link) |
| **Models** | **Base model**: used on the business-system side to extract the knowledge graph. **Embedding model**: used for RAG. Fields: provider OpenAI compatible / Azure OpenAI (for Azure, the "model" is the deployment name), Base URL, model name, API key. **For the API key, entering only an environment variable name is recommended** (`^[A-Z][A-Z0-9_]{1,63}$`); storing the key on the screen needs the master key `AGENT_SETTINGS_KEY` first (stored encrypted with AES-256-GCM, write-only, only the last 4 characters are shown). "Test connection" tests the saved settings and returns only success (with the time taken) or an error code. **"Conversation model of the AI employees (DSH)"**: the model the AI employees talk with is set on the DSH side; "Show YAML" gives you an overlay for DSH (`llm-pi-ai` + `agent-default-model`, environment variable names only; DSH cannot use a key stored on the screen) **Backup model and failover**: a second model that answers when the base model's provider is failing (unreachable, timeout, server error, a refused key); off by default, and turning it on needs the backup model, the environment variable `AGENT_MODEL_GATEWAY_TOKEN` and the administrator's confirmation of where conversations and documents go during an outage. The page shows the last 24 hours in numbers (requests, success rate, answers by the backup) and the recent failovers. A refused or unbilled key (401 / 402 / 403) stays in the page's key history and is marked "recovered at <time>" once that model answers again (reported once); "Re-check now" sends that model one one-token request instead of waiting for the next conversation. |
| **Knowledge** | Search method: **BM25F** (default, no model) / **RAG (vector database)** (BM25F + vectors, stored in pgvector or a file) / **Semantic knowledge graph** (the base model turns the documents into entities and relations, stored as JSON) → "Apply and rebuild". Upload a document: `.md` / `.txt`, ≤ 200 KB, title, keywords, who may read it (all roles selected by default; untick as needed). The document list shows the status (waiting for approval / published / rejected / refused for personal data / withdrawn); approvers can "Approve" or "Reject" (the uploader does not see these two buttons), and documents can be withdrawn. An approval that nobody decides within 7 days expires |
| **SNS** | **The organisation's IM bots**: dsh-im's own settings screen, for 13 SNS (Slack, LINE, Teams, Telegram, WeCom app, WeCom, DingTalk, Lark / Feishu, QQ, Discord, Matrix, WhatsApp, iMessage) plus e-mail, each connected in its usual way; needs the business system to mount the DSH gateway, otherwise it shows "DSH is not connected". **Approvals and reports**: whether publishing a document needs an approval, the approver roles, the report roles, when to report (after the index is rebuilt / on failures). **My SNS link**: issue your own link code |

> With RAG or the knowledge graph, the text of documents that passed the personal-data check is sent to the model you chose. The screen says so clearly.

### 5.3 Employees: my SNS link `/me/sns` (all employees)

1. Click "Issue a link code" → a 6-digit number appears (valid for 10 minutes, usable once).
2. On LINE / Slack / Teams etc., in a **direct chat** with the organisation's bot, send 「連携 123456」 (the keyword is the Japanese 「連携」 ("link") by default and can be changed with bridge-identity's `linkKeywords`; a code sent in a group chat is voided, and you must issue a new one).
3. The bot answers 「連携が完了しました。…」 ("Linking is complete. …"), and this page shows the new link automatically. From then on you can ask the AI employee questions on SNS and receive approval cards and notifications.

This page shows **only your own** links; administrators cannot see or change anyone else's either. You can also: unlink an account, turn notifications on or off by kind, and set quiet hours (default 22:00–07:00, off; in the manifest's `system.timezone`, or UTC if it is not set). Notifications during quiet hours arrive when the quiet hours end; events marked `notify.quiet: exempt` in the manifest and approval cards are not held by quiet hours.

### 5.4 Using the AI employee on SNS

- **Ask**: just ask ("How do I apply for annual leave?", "Why was this approval sent to me?"). The AI searches with your rights and attaches the sources (links to business web screens) to its answer. What you cannot see, the AI cannot see either.
- **Approval cards**: on a 【承認のお願い】 ("Approval request") card, press the 「承認」 ("Approve") / 「差戻」 ("Send back") button, or reply 「承認 123456」 / 「差戻 123456 <reason>」 (the 6-digit approval code; sending back needs a reason — if you only press 「差戻」, the bot waits 10 minutes for you to add the reason). An approval can be decided only once; after the decision, every related card is updated with the result.
- **Reports**: a 【ご報告】 ("Report") contains only counts and a link to the screen; see the details on the web, after the permission check.
- **Group chats**: business content is answered only in direct chats (group chats are refused by default, with a reply that points the way).

> The bot's replies and cards are in Japanese by default; change them in the profile settings (`messages`, `replyWords` etc.).

---

## 6. Building a new AI agent: hand it to an AI coding tool

**The fastest way: use the skill that ships with the repository and let an AI coding tool (Claude Code, Codex, etc.) develop the agent to your needs.** You explain the business, answer the decisions it asks for, provide the documents and check the result; the AI writes the code and the tests and runs the verification. `examples/equipment-loans` was built from scratch by an AI following only this skill.

**Recommended order of development**

| Step | What to do | What you need |
|---|---|---|
| 0 (optional) Try it first | Open the reference implementation's admin screens on your machine as in 4.3; or run `npm run e2e -- --serve` to see the whole flow, LINE included | No model and no SNS account |
| 1 Prepare the business material | The business needs, who may see what, who approves; documents (fictional data during testing). Also decide now whether you will test interactively on SNS | — |
| 2 Let the AI coding tool develop and test | 6.1–6.3: the AI asks for decisions first, then writes the code and gets 52 / 52, the business tests and the evals passing. If you will test on SNS, tell the AI to build the DSH gateway and the profile too | Mock model and mock LINE; no secrets |
| 3 Start the new agent and configure it in the admin screens | `/agent-settings`: models (only needed for RAG / the knowledge graph), check the knowledge status ("Left out (personal data)" must stay 0), approvers and report recipients | A test model key if you use RAG / the knowledge graph |
| 4 Connect DSH and SNS and test interactively | Install the profile and start DSH with the key of the AI employees' conversation model (chapter 8); set the gateway's environment variables in the business system (10.1); create a test bot on the "SNS" page of the admin screens; employees link their accounts on `/me/sns`; try questions, approval cards and notifications in chat | Test SNS accounts and a conversation-model key; fictional data only |
| 5 Publish | 6.4: like an ordinary website | Production secrets and SNS bots |

> The admin screens `/agent-settings` are part of the business system built in step 2 (one per agent), so they come after development. Development documents go into the repository's `knowledge/*.md`: the evals and the permission tests depend on them. Documents uploaded on the screen are stored in `.data/` (not in git) and are for administrators to add after go-live. Nor do you pick a model before development: the default BM25F needs no model.

### 6.1 Preparation: the skill is already in the repository

After cloning this repository and finishing the installation in 4.2, open your AI coding tool **at the repository root**:

| Tool | How |
|---|---|
| Claude Code | Start `claude` at the repository root. The skill is in `.claude/skills/agent-builder/` and loads automatically; you can also call it directly with `/agent-builder` |
| Codex | Start `codex` at the repository root. The skill is in `.agents/skills/agent-builder/` and is discovered automatically; you can also call it directly with `$agent-builder` |
| Other AI coding tools | Say in the chat: "First read all of `skills/agent-builder/SKILL.md`, then follow its steps" |

The body of the skill is [`skills/agent-builder/SKILL.md`](../skills/agent-builder/SKILL.md) (English, written for the AI). It copies the reference implementation in the repository and runs the repository's tests, so use it inside this repository — do not just copy this one file somewhere else.

### 6.2 Tell the AI what you want

Describe the business in plain words, for example:

```text
Use the agent-builder skill to build an AI agent for "business-trip expense claims":
- Employees ask about the expense rules and check the progress of their own claims on LINE;
- Managers approve their department's claims; claims over 100,000 yen also need finance's approval;
- Finance gets a monthly report of the counts;
- The expense-rule documents are at <path to your documents> (one in Japanese, one in Chinese).
- We will test interactively on SNS later: build the DSH gateway and the profile too.
```

Following the skill, the AI will:

1. **Ask you for the decisions first** (who uses it, what it may read, who approves, who may see which documents, the correct answers for the evals, which SNS), write them into `examples/<system-id>/AGENT_PLAN.md`, and wait for your answers. If you are not there, it uses the recommended defaults and marks them "to be confirmed".
2. Copy the reference implementation, write the business system and the manifest, and get conformance to 52 / 52.
3. Add knowledge and the graph, write the evals **before tuning**, then add the settings screens, SNS approvals and reports, and write the DSH profile.
4. Verify every step with commands; finally report what it did, which commands it ran and their results, what was not verified, and which decisions are still to be confirmed.

Your part: answer the decisions; provide the documents (fictional data only for testing); read `AGENT_PLAN.md` and the report; open the screens on your machine as in 4.3 and try them; publish once you are satisfied (6.4).

### 6.3 The files the AI builds

They are all in `examples/<system-id>/`, an ordinary Node.js project, all committed to git:

| File | What it is |
|---|---|
| `AGENT_PLAN.md` | Decisions and evidence: who decided what, what is still to be confirmed, the numbers from the tests and evals |
| `package.json` | Package name, dependencies, scripts (`test`, `evals`, `start`) |
| `bridge.manifest.yaml` | The system's self-description (ontology): roles, entities, events, the tools the AI may use, screen routes |
| `src/app.mjs` | The business system itself: data, sign-in, business rules (hooks), the business API, and the wiring of the settings plugin, knowledge and graph, and the DSH gateway |
| `src/server.mjs` | The entry point: reads the port, secrets and data directory from environment variables |
| `knowledge/*.md` | Knowledge documents (who may see them is written in the documents; chapter 9) |
| `evals/knowledge.evals.json`, `evals/run.mjs` | The eval questions and the script that runs them |
| `test/*.test.mjs` | Tests for the business rules, conformance, knowledge permissions, the graph, the eval floors and the settings plugin |
| `dsh-profile/` | The product profile of the AI plane (DSH) (chapter 8) |
| `README.md` | About this agent: how to start it, the eval and test numbers |

Section 6.5 below details what goes into each file: the AI follows it, and you can use it when you write or review yourself.

### 6.4 Publishing: just like an ordinary website

- **The business system is an ordinary Node.js website.** Put it on a server, run `npm install`, start it with `NODE_ENV=production node src/server.mjs` (kept running with systemd, pm2, Docker, etc.), put an HTTPS reverse proxy (nginx, Caddy, etc.) in front, and point a domain at it.
- Secrets are given only through environment variables (10.1); keep the data directory on persistent storage.
- **The AI plane (DSH) is one more process on the same machine**: it listens only on 127.0.0.1 and is reached through the DSH gateway in the website (chapter 8). The webhook URLs of LINE and other IM point to a public path of the website (for example `https://<your website>/dsh-hooks/line`).
- The only other thing you need is a model API (for the AI employees' conversations, set in DSH; the models for RAG and the knowledge graph are set on the settings screen). No other AI platform is needed, and a database only if you use pgvector. See chapter 10 for details.

### 6.5 Development steps in detail

Every step can follow the reference implementation `examples/leave-requests-knowledge`.

```mermaid
flowchart LR
  D[0 decisions<br/>AGENT_PLAN.md] --> S[1 IT system<br/>server-kit]
  S --> M[2 manifest<br/>ontology]
  M --> K[3 knowledge]
  K --> G[4 graph]
  G --> E[5 evals]
  E --> T[6 settings plugin<br/>screens・SNS]
  T --> P[7 AI plane<br/>DSH profile]
  P --> V[8 verification<br/>completion criteria]
```

#### Step 0: decide first (people decide; do not guess)

Write the options and recommendations into `examples/<system-id>/AGENT_PLAN.md` (template: `skills/agent-builder/templates/agent-plan.md`; example: `examples/equipment-loans/AGENT_PLAN.md`) and wait for the owner's decisions:

1. Whom the agent works for and what it may do: which roles use it; what it reads (per tool and role); which proposals it may make; who approves.
2. Documents: who owns them; which section goes to which roles. Default to the narrowest scope; never default to "everyone".
3. What a correct answer is: the expected sources of the evals are a business decision, confirmed by the document owner.
4. Models: BM25F by default (no model). The owner chooses the model and the endpoint.
5. Which SNS, an organisation bot or personal bots, and which events are notified.

#### Step 1: the IT system (server-kit)

Copy the reference implementation: `examples/leave-requests-knowledge` → `examples/<system-id>/` (change `name` in `package.json`). Replace the business:

- Data and state changes: inside `kit.tx(async (t) => { …; await kit.emitEvent(t, { … }) })`, the business write and the event go **in the same transaction** (transactional outbox).
- Hooks: `employees` (employees and roles, including deactivation), `authenticate` / `isSessionLive` (your own sign-in), `recipientsFor` (who is notified), `approvals` (`get` / `approvers` / `card` / `mayDecide` / `decide`), `proposalKinds` (roles, validation and execution of proposals), `reports.compute` (counts), `piiScan` (names from the employee roster).
- The business API `/api/*`: GETs the AI may read use `kit.readToolPolicy('GET /api/…', roles)`, and the first argument must match `tools[].http` in the manifest exactly; every write is for people only (`{ allow: ['user'] }`; a delegation gets 403).
- The approval rule `mayDecide` is written as a single function used by both the web and the chat cards; an applicant cannot approve their own request.

#### Step 2: the manifest (ontology)

`bridge.manifest.yaml`: `bridge: 1`, `system` (`id`, `timezone`, etc.), `web.routes` (every screen that can be linked to), `roles` (delegation ceiling `delegation: none | read | propose`), `entities` (`pii`, screen `link`), `events` (the three framework events `approval.requested` / `approval.decided` / `sns_identity.unlinked` + the business events; payloads may contain only IDs, numbers, dates and states), `tools` (read tools + `<ns>_knowledge_search` + `<ns>_graph_neighbors` + proposal tools), `playbooks` (off by default), `reports`, `templates`, `glossary`.

- `<ns>_graph_neighbors` declares the endpoint and permissions in the manifest; the tool the AI actually uses to answer "why was this sent to me", `<ns>_graph_why`, is provided by plugin-graph (chapter 8).

```sh
npx bridge-validate manifest bridge.manifest.yaml --strict    # must print ok
```

#### Steps 3–5: knowledge, graph, evals

See chapter 9.

#### Step 6: the settings plugin (screens, SNS, approvals, reports)

Follow the reference implementation's `src/app.mjs` (search for `createAgentSettings`):

1. Before `createBridgeApp`: `const agent = createAgentSettings({ dataDir, env, fetch, vectorDb, adminRoles })` (`dataDir` is required), and wrap the business's own `hooks.approvals` and `hooks.recipientsFor` with `agent.approvals(...)` / `agent.recipientsFor(...)`.
2. After it: `await agent.register(bridge, { baseDocuments, buildIndex, webBase, knowledgeOptions, screen, gateway })` and `registerKnowledge(bridge, agent.knowledge)`. `buildIndex(documents, options)` is required; `gateway` is `{ rpcBase: '/dsh/api/dsh-im' }` (when the DSH gateway is mounted), not the gateway object itself.
3. Manifest: the entity `knowledge_document` (`link: /handbook/{id}`), the event and template `knowledge.updated`, and the routes `/agent-settings`, `/me/sns` and `/handbook/:docId`. Uploaded documents link to `/handbook/<id>` (change with `linkPrefix`), so the business system must provide that screen.
4. The DSH gateway (needed by the SNS page): `createDshGateway({ target, mountPath: '/dsh', isAllowed, getSessionUser, launchToken })`. `isAllowed` decides who may enter (example: administrators only); `launchToken` is **a function that returns the DSH launch token**: in production use `fromEnv` / `fromFile` / `supervise` from `@dsh-bridge/gateway`, or simply `gatewayOptionsFromEnv(env)`; `fromValue` is for tests only. IM webhooks (LINE, Teams, etc.) need public paths in `publicPaths`.
5. Order of request handling: `redirectToSignIn` (screens that need a sign-in: `/agent-settings`, `/me/sns`, `/handbook/…`) → `gateway.handleRequest` → `bridge.handler`.
6. If you have no sign-in page: serve `/login` with `signInPage({ lang, acceptLanguage, system, next })`, sending both the returned `html` and `headers` (including the CSP); the business system needs `POST /api/auth/login` (`{ loginId, password }` → 2xx + cookie).

#### Step 7: the AI plane (DSH profile)

See chapter 8: copy the profile template; register the application in `bridge-apps` (`generateTools: false`); add knowledge search and "why was this sent to me" to `toolModules` of `bridge-tools`; add the citation guard's bundle; write the link guard's URL; install with `install.mjs` and check with `check.mjs`.

#### Step 8: verification

See chapter 12. Confirm everything with commands, and write "not verified" for anything you did not run.

---

## 7. Connecting an existing business system

| Situation | Route |
|---|---|
| Existing system, Node.js, code can be changed | Mount `createBridgeApp` on the existing server and connect the hooks to the existing tables and functions |
| Existing system that already has an equivalent API | Map `/bridge/v1` onto the existing routes with aliases (GUIDELINE b.2'; CareBilling does this — its business code is not public, and this repository has only the manifest and mapping table in `examples/care-billing`) |
| Existing system, not Node.js | Implement `packages/protocol/openapi/bridge-v1.yaml` in that language and verify with conformance |
| No code changes wanted at all | External mode (trial, GUIDELINE b.10): put a bridge service outside, provided the existing system has a sign-in check, an API that can be called as the user, change notifications after commit, and approval and write APIs |

Steps: assessment (a 13-item checklist) → plan → manifest → hooks and events → conformance 52 / 52 → DSH profile → business web and BFF → automatic tasks. For details see [`skills/biz-assistant-integration`](../skills/biz-assistant-integration/SKILL.md) and the checklist at the start of [`docs/GUIDELINE.en.md`](GUIDELINE.en.md).

- That skill's §0 (`git clone` the framework, `pnpm install`) is not needed in this repository: the framework is already copied in, and you use npm.
- Once the Bridge part is connected, add knowledge, the graph, evals and the settings plugin from step 3 of 6.5 (the agent-builder skill in your AI coding tool also carries on from there).

> Never say "it connects without changing anything": the plan must state clearly what is added to the existing system.

---

## 8. The AI plane: DSH, profile and plugins

### 8.1 The plugins

| Package (entry id in DSH) | What it does |
|---|---|
| `@dsh-bridge/dsh-core` (bridge-apps) | The app registry: which bot belongs to which application, the business API's address, the environment variable name of the service token, read tools generated from the manifest, delegation |
| `@care/dsh-im` (xmanrui-dsh-im) | IM gateway: sending and receiving on 13 SNS, the bot settings screens |
| `@dsh-bridge/plugin-identity` (bridge-identity) | Maps an IM sender to an employee: link codes, only linked employees can use the AI, the link guard (linkGuard), refusing group chats |
| `@dsh-bridge/plugin-tools` (bridge-tools) | Gives the AI employee business tools (with delegation checks): read tools generated from the manifest, proposal tools, tool modules loaded by `toolModules` |
| `@dsh-bridge/plugin-events` (bridge-events) | Pulls the business system's events (`GET /bridge/v1/events?after=`) and dispatches them to the other plugins |
| `@dsh-bridge/plugin-notify` (bridge-notify) | Event notifications: recipients, personal settings and quiet hours are decided by the business system; the plugin only handles when, which bot and what text |
| `@dsh-bridge/plugin-approvals` (bridge-approvals) | Approval cards: sent to the approvers' IM, decided with buttons or reply codes |
| `@dsh-bridge/plugin-assistant` (bridge-assistant) | The "AI assistant" panel on the right of the business web (asks with the user's own rights) |
| `@dsh-bridge/plugin-memory` (bridge-memory) | Long-term memory: remembers key points per employee and per organisation; runs a personal-data check before saving (nothing is saved if it fails) |
| `@dsh-bridge/plugin-persona` (bridge-persona) | The AI employee profile (nickname, tone, company introduction, etc.), edited by administrators on the business web |
| `@dsh-bridge/plugin-reader` (bridge-reader) | Lets a vision-capable model read scanned documents (PDFs / images the business system cannot read) |
| `@dsh-bridge/plugin-knowledge` (a bridge-tools tool module; its bundle inserts the entry `bridge-knowledge-guard`) | The knowledge search tool `<ns>_knowledge_search` + the citation guard (answer filter) |
| `@dsh-bridge/plugin-graph` (a bridge-tools tool module, no entry of its own) | The "why was this sent to me" tool `<ns>_graph_why` |
| `@care/dsh-auto-tasks` (dsh-auto-tasks), `@care/dsh-proactive` (dsh-proactive) | Automatic tasks (playbooks) and the guards for proactive delivery |

### 8.2 Installing the profile

**The quickest start is the pilot's ready profile** [`examples/leave-requests-knowledge/dsh-profile/`](../examples/leave-requests-knowledge/dsh-profile/cordis.patch.yml): the e2e installs exactly that one on a real DSH (21 / 21), and `test/dsh-profile.test.mjs` keeps it matched to the manifest. Copy it and change the application's values. The steps below are what it already contains, starting from the general template `profile/template/`.

1. Copy `profile/template/` into your product and fill in every `<placeholder>` in `cordis.patch.yml` (also fill `<namespace>` in `proactive.config.json`, and replace the `<…>` in the persona text — `check.mjs` cannot catch these two). Delete the sample automatic task `auto-tasks/example-report-overdue.json` if you do not use it.
2. In dsh-im, create bots for the application (a Slack app, a LINE official account, a Teams bot …) and note their `botId`.
3. Write the `bridge-apps` registry (`id` = the manifest's `system.id`, `namespace`, `apiUrlEnv`, `serviceTokenEnv`, `manifestUrl`, **`generateTools: false`**, `bots`). Write only **environment variable names** for tokens. The template has `generateTools: true`; change it to `false`: otherwise bridge-apps generates a `<ns>_knowledge_search` of the same name from the manifest, which clashes with the knowledge search module (with `false`, bridge-tools generates the read tools after the modules and skips the ones with the same name).
4. Knowledge search and "why was this sent to me":
   - Add `"@dsh-bridge/plugin-knowledge": "file:{{FRAMEWORK_ROOT}}/plugins/knowledge"` to `dependencies` in the profile's `package.json`, and add it to `dsh.profile.bundles` (after `@dsh-bridge/plugin-identity`); its bundle inserts the citation guard `bridge-knowledge-guard`.
   - `config.toolModules` of `bridge-tools`:

     ```yaml
     toolModules:
       - { module: '@dsh-bridge/plugin-knowledge', application: <system-id> }
       - { module: 'file:///<absolute path of this repository>/plugins/graph/src/index.js', application: <system-id> }
     ```

   - plugin-knowledge must be **the copy installed into the profile** (the tool module and the citation guard share the same record of sources; if two copies are loaded, the guard cannot see the sources). The package name resolves to that copy; the e2e runs this form.
   - plugin-graph is loaded by file URL from this repository (the `@dsh-bridge/graph` it depends on is not published), so the machine that runs DSH needs a clone of this repository with `npm install` done.
   - Paste the output of `knowledgeRules('<ns>_knowledge_search')` (from `@dsh-bridge/plugin-knowledge`) into the AI employee's preset persona (for a Japanese persona use `knowledgeRules('<ns>_knowledge_search', KNOWLEDGE_RULES_JA)`). YAML cannot call functions: print it once with node and paste it in.
5. The link on approval cards: set bridge-approvals' `webUrl` to your approval screen (the template default is `http://127.0.0.1:3010/approvals?id={id}`).
6. **Keep the delivery settings at the template's "off" values.** `check.mjs` checks:

   | Entry | Must be |
   |---|---|
   | xmanrui-dsh-im | `forwardPluginSources: []` |
   | dsh-proactive | `modelTools: reclaim`, `deliveryGuard: required` |
   | dsh-auto-tasks | `restrictDelivery: true`, `mail: false` |
   | bridge-identity | `groupChat: deny`, `messages.groupChat` (the guidance text for group chats) |
   | bridge-tools | `groupChat: deny` |
   | bridge-notify | `audienceFallback: none`, `audienceText: template`, `proactiveDelivery: deny`, `aiReportGuard: screen` |

   To turn one on, change that line explicitly, give the reason in a comment, and run `check.mjs` with `--allow <rule>,…` (rule names: `forwardPluginSources`, `modelTools`, `deliveryGuard`, `restrictDelivery`, `mail`, `groupChat`, `audienceFallback`, `audienceText`, `proactiveDelivery`, `aiReportGuard`, `unattendedPolicy`, `fixedDelivery`).
7. **The link guard**: bridge-identity's `linkGuard` is commented out in the template; turn it on and set `webUrl` (the business web of the default application); the manifest must also have `web.routes`.
8. The base model: take the overlay from the settings screen, "Models" → "Conversation model of the AI employees (DSH)" → "Show YAML" (variable names only), and add it with `--patch` when you start DSH.
9. Check and install (install.mjs calls the DSH CLI and pnpm: `dsh` must be on PATH, or set `DSH_BIN`, see the next step):

   ```sh
   node profile/scripts/check.mjs <your profile directory>/cordis.patch.yml
   node profile/scripts/install.mjs --home <DSH home> --profile <name> --source <your profile directory> --framework-root <this repository>
   ```

   `--framework-root` defaults to this repository; `--home` defaults to `$DSH_HOME`.

10. Start DSH (in the isolated home, not at the repository root: DSH reads the `.env` in the current directory):

    ```sh
    cd <home>
    DSH_HOME=<home> DSH_AGENTS_HOME=<home>/agents BRIDGE_DSH_WORKSPACE=<home>/workspace \
    <APP>_API_URL=http://127.0.0.1:<business system port> <APP>_SERVICE_TOKEN=<from your secret store> BRIDGE_WEB_PUBLIC_URL=<business web> \
    <model key variable name>=<from your secret store> \
    dsh --profile <name> --no-open --host 127.0.0.1 --port <DSH port> --public-url <business web>/dsh/ --patch <overlay.yml>
    ```

    - With the pinned version downloaded by `npm run e2e`: `DSH_BIN=<this repository>/.dsh-cli/0.2.2-rc.1/node_modules/@deepseek-ai/dsh/lib/bin.js`, and replace `dsh` above with `node "$DSH_BIN"` (`install.mjs` also honours this variable).
    - The `dsh web: …?token=…` line DSH prints is an owner credential: give it only to `@dsh-bridge/gateway` (`launchToken`), never to the browser. You can also let the gateway start and supervise DSH itself (`DSH_SUPERVISE=1`).

This repository is used as "one DSH per business". The framework also supports several applications sharing one DSH (each non-default application needs its own `webUrl`, `linkGuard.webUrls.<id>` and so on; see GUIDELINE b.5 item 10), which is not covered here.

---

## 9. The knowledge layer: documents, search methods, graph, evals

### 9.1 Document format (`knowledge/*.md`)

```markdown
---
id: lending-rules
title: Lending rules
link: /handbook/lending-rules
roles: [admin, manager, staff]
keywords: [loan, borrow, return]
---
Introduction (a fictional company).

## Returning equipment {#returning}

Content everyone in the document's roles may read.

## Approval limits {#approval-limits roles=admin,manager}

Content only administrators and managers may read.
```

- `id`: `^[a-z0-9][a-z0-9-]{0,62}$`, unique (the same for a section's `#id`); `link` must match the manifest's `web.routes`; `roles` and / or `users: [<employee id>]`.
- Only `##` and `###` start a section. A section's `roles=` / `users=` can only **narrow** who may see it. Files whose names start with `_` are not read.
- **Do not write end-of-line comments**: a comment after a front-matter value becomes part of the value, and building the index fails; a comment after a heading's `{…}` stops the `{…}` from being recognised — it becomes part of the heading text, and the section's narrowing **silently stops working** (the section gets the whole document's audience).
- Write one document per language you serve.
- Building the index runs the personal-data check (e-mail addresses, phone numbers, numbers of 10 digits or more + names from the employee roster). A running application **drops** the sections it flags and counts them ("Left out (personal data)" on the "Knowledge" page; keep it at 0 for your own documents); building the index directly in a test **fails**. Fix the document — never turn the check off.
- Administrators can also upload on the settings screen (approval needed by default). Front matter in uploaded text is not parsed: the title, keywords and who may read it come from the form, and the id is generated from the title; if the check flags any one section, the whole document is refused.

### 9.2 Search methods

| Method | Needs | Notes |
|---|---|---|
| BM25F | Nothing | The default. Weights title (×3), keywords (×3), section headings (×2) and body (×1); synonyms (`synonyms`), filler words (`fillers`) and so on are tuned with `knowledgeOptions` (the evals must use the same `knowledgeOptions`) |
| RAG | Embedding model + vector store | BM25F + vectors (fused with RRF). Vector store: **pgvector** (table `agent_vectors`, storing only the embedder name, a SHA-256 digest, the dimensions and the vector — never the text; needs `vectorDb` or `AGENT_VECTOR_DB_URL`, and `pg` installed in the application) or a file (`vectors.json`). Unchanged sections are not embedded again |
| Knowledge graph | Base model | The model turns the documents into entities and relations, stored in `knowledge-graph.json` (only names, types, section IDs and the extraction cache — never the text; entity names go through the personal-data check once more); search uses BM25F + the graph |

All three methods are **permission first**: vectors and the graph are compared only within the sections the asker may see. If the model or the vector store fails during a rebuild, search falls back to BM25F and the error code is shown on the "Overview" and "Knowledge" pages; if failure reports are on, the `knowledge.updated` report includes the number of failures. If the embedding of a single question fails, that question is answered with BM25F.

### 9.3 The graph ("why was this sent to me")

- The skeleton is generated from the manifest (roles, entities, events, recipient rules); no model is used.
- The business system provides `canRead` (the same rule as the screens) and `neighbors` (direct relations) with `registerGraph(bridge, { canRead, neighbors })`. Name the relations `requested_by` (or `author`), `assigned_to` and `required_role` so that the matching reasons can be given.
- The tool the AI uses, `<ns>_graph_why { entity, id }`, is provided by plugin-graph and answers with the reason: you made the request, it is assigned to you, it is waiting for your role's decision, the event's recipient rule …; anything you cannot see is always "not found".

### 9.4 Evals

- `evals/knowledge.evals.json`: `askers` (the askers and their roles) + `cases` (`id`, `lang`, `asker`, `q`, the expected sources `expect`, and optionally the sources that must not appear, `forbid`). Write a source as `<docId>#<anchor>` or `<docId>`; `expect: []` means "nothing should be found". At least 20 questions per language, including restricted sections asked by roles without access, and out-of-scope questions.
- Run `npm run evals` in the example's directory (or `npm run evals -w @biz-ai-agent/example-leave-requests-knowledge` at the root) to print a Markdown table (hit@3, top-1, correct "not found" answers, leaks; `--json` prints JSON). **Record the first numbers before any tuning.**
- Done means: hit@3 ≥ 80 % for every language and **0 leaks**. `test/evals.test.mjs` pins the number of questions and the floors so that quality cannot quietly drop later (update it when you add questions).

### 9.5 The glossary and the number check

Both exist to make answers trustworthy, and neither uses a model to judge.

- **Glossary** (settings screen, Knowledge page, administrators): the company's own words, what they mean, and what employees say instead. A question that uses another word ("rollover") is searched as the documents' word ("carry-over"), and the terms a question mentions travel to the AI with the company's definition (reference material, not a source). Document visibility does not change. A glossary holds vocabulary only: one with personal data is refused as a whole. Until one is saved, the manifest's `glossary` is used. Details: [`AGENT_SETTINGS.md`](AGENT_SETTINGS.md) §2.5.
- **Number check** (DSH side, `@dsh-bridge/plugin-grounding`): every figure in an answer must be found in what the tools returned in the recent turns, or in the employee's own words. A figure that is not gets a one-line note after the answer (default), or the answer is not sent (`mode: withhold`). It compares numbers only: a wrong sentence built from the right numbers is the evals' job. Whole numbers below 10 are not checked.
- **The rule that follows: a figure the AI should state must come out of a tool.** A total, a balance, a count: make it a field of the tool result (computed by the business system under the asker's rights), never a list for the model to add up.

### 9.6 The change gate and versions (settings screen, Evals page)

- **Every change is a version, and you can go back to one that was in effect before.** Going back takes effect at once: models, search and glossary come back; the gate and the SNS rules stay as they are.
- **The gate is off by default.** When it is on, a change of the models, the search method or the glossary waits, and the current settings stay in effect, until:
  - a search or glossary change: the system's own retrieval eval questions run on the new search and on the current one. Every language at or above the pass line (default 80 %), no leak, and nothing that passes today may fail. The screen names the questions it would break.
  - a new chat model: an answer-eval report for that model (the eval runner hands it in with `--report-to`, or you add `agent-evals.json` on the page), passing, no leak, at most 7 days old.
  - loosening a rule (turning the gate off, lowering the pass line, turning document approval off …): another administrator approves.
- When the evals fail or cannot come, **another** administrator can approve the change (an approval card on SNS and the page). The person who made it cannot.
- The AI employee's persona lives in the DSH profile (git), not behind this gate: run `npm run evals:agent` in CI or locally before changing it.
- Details: [`AGENT_SETTINGS.md`](AGENT_SETTINGS.md) §2.6.

### 9.7 Statistics, answer feedback, Word / Excel (week 4)

- **Statistics tools** (`@dsh-bridge/aggregates`): "how many", "how many days in total", "average" are computed by the business system with the asker's rights and returned; the AI does not count. The system declares what can be computed (counts, totals, averages), how it may be cut (by status, by month) and which filters exist; anything undeclared is refused. The pilot's tool is `leave_request_stats`.
- **Answer feedback**: when an employee says an answer was wrong, the AI records it for the administrators (reason, tools used, sources cited, role — never the employee's words or name); confirming it on the Evals page gives the draft of an eval case.
- **Word / Excel upload**: the Knowledge page takes .docx / .xlsx directly, split into sections by heading or by sheet, with the same checks as a pasted text.
- Details: [`AGENT_SETTINGS.md`](AGENT_SETTINGS.md) §2.7, `@dsh-bridge/server-kit` (`packages/server-kit/README.md`, aggregates).

---

## 10. Deployment and configuration

### 10.1 Environment variables (business-system side)

`<APP>` is the prefix used in the examples (`LEAVE` for the pilot, `LOANS` for equipment-loans); your system uses its own name.

| Variable | Purpose |
|---|---|
| `NODE_ENV=production` | Production mode: the two secrets below are required (startup fails without them), `.env.local` is not read, and the seed employees' passwords are random (never shown) |
| `<APP>_SERVICE_TOKEN` | The service token DSH uses to call the business API |
| `<APP>_BFF_SECRET` | The `x-bff-secret` the business web's BFF sends when it calls the business API |
| `<APP>_PORT`, `<APP>_HOST` | Listen address (the pilot's default is `127.0.0.1:19750`) |
| `<APP>_WEB_URL` | The public URL of the business web (the link prefix for knowledge sources) |
| `<APP>_SEED_PASSWORD` | The password of the examples' seed employees (development only) |
| `<APP>_DATA_DIR` | The settings plugin's data directory (settings, uploaded documents, vector file, graph JSON). **Ignored by git**; the file store supports a single process only, so run one instance + a persistent volume. (equipment-loans has no such variable and uses a new temporary directory on every start) |
| `AGENT_SETTINGS_KEY` | The master key (32 bytes, 64 hex digits or base64): used to encrypt API keys when storing them on the screen is allowed. A malformed value makes startup fail; if it is changed or lost, stored keys can no longer be decrypted |
| `AGENT_VECTOR_DB_URL` | The pgvector connection (or the business system passes its own pool as `vectorDb`) |
| Model key variables (any name, e.g. `AZURE_OPENAI_KEY`) | Only the variable name is entered on the screen |

The pilot's `src/server.mjs` mounts it with `DSH_URL` plus `DSH_LAUNCH_LOG` (or `DSH_LAUNCH_TOKEN`); `npm run try:chat` starts the pilot and DSH together this way (the README's "Connect a real DSH to the pilot" also has the three commands by hand). When the DSH gateway is mounted (`gatewayOptionsFromEnv`): `DSH_URL`, `DSH_LAUNCH_TOKEN` / `DSH_LAUNCH_LOG` / `DSH_SUPERVISE=1` (one of the three), `DSH_MOUNT_PATH`, `DSH_PUBLIC_URL`, `DSH_PUBLIC_HOOK_PATHS` (public paths for IM webhooks, such as `/dsh-hooks/line`) and others; see [`packages/gateway/README.md`](../packages/gateway/README.md).

### 10.2 The AI plane (DSH)

| Variable | Purpose |
|---|---|
| `DSH_HOME`, `DSH_AGENTS_HOME`, `BRIDGE_DSH_WORKSPACE` | DSH's home (an isolated directory — do not use your personal `~/.dsh`) and the directories under it |
| The variables named by `apiUrlEnv` / `serviceTokenEnv` in `bridge-apps` | The business API's address and the service token |
| `BRIDGE_WEB_PUBLIC_URL` | The business web's URL (for the links on approval cards and so on) |
| Model key variables | The names given by `apiKeyEnv` in the overlay |

### 10.3 Deployment shape

- The business system (with the settings plugin, knowledge and graph) + the business web / BFF (with the DSH gateway): deployed on the same origin.
- DSH (the AI plane): a separate process that listens only on the internal network / localhost and is reached through the gateway; IM platform webhooks reach DSH through the gateway's public paths (no sign-in; DSH verifies the signatures).
- pgvector: just add the `vector` extension to the business system's PostgreSQL (the program runs `CREATE EXTENSION IF NOT EXISTS vector`, so the database role needs that privilege), or use a separate instance.
- `.data/`, `.env.local`, `.dsh-home*` and `.dsh-cli/` never go into git.

---

## 11. Security rules (mandatory)

- **The AI only reads and proposes**: the AI employee's tools are only GETs and `POST /bridge/v1/proposals`; every write API returns 403 to a delegation. The AI does not decide amounts.
- **The business system decides the recipients**, and for each person checks with the same rule as the web "can this person see this object on the web?". If that cannot be determined, nothing is sent.
- **Events and messages carry no personal data**: payloads contain only IDs, numbers, dates and states; text parameters contain only numbers, dates, times, months and flags; links are paths containing only IDs.
- **SNS linking is done only by the person themselves, under the business system's own sign-in.** Administrators cannot link for someone else either. No separate identity check is built.
- **Secrets never go into the repository, yml, logs or chat**: configuration contains only environment variable names.
- **Keep the delivery settings at the template's off values**; turning one on needs an explicit opt-in with a reason.
- **Test only with fictional data, on your machine or a test environment.** Never point at production or demo ports and databases; use an isolated home for DSH.
- **Do not change the copied framework inside a business system** (the ★ parts in chapter 3); fill gaps with hooks, `toolModules`, `templateModules`, plugins and profile settings; anything truly missing is fixed in the framework and then synced (chapter 13).
- **Permission first**: every search and graph answer is filtered by permission first, and tests prove it.

Full version: [GUIDELINE section d](GUIDELINE.en.md#d-rules-must--should), [`skills/biz-assistant-integration/references/09-rules.md`](../skills/biz-assistant-integration/references/09-rules.md).

---

## 12. Tests and completion criteria

Model them on `test/` in `examples/leave-requests-knowledge` and `examples/equipment-loans`.

| Check | Command / file | Pass criterion |
|---|---|---|
| manifest | `npx bridge-validate manifest bridge.manifest.yaml --strict` | `ok` |
| conformance | `test/conformance.test.mjs` (generic HTTP adapter + fixtures) | `52 / 52`, no skips, no known gaps |
| Business rules | `test/app.test.mjs`: requests, approvals (applicants cannot approve), timeout sweeps, proposals, reports | All pass; deliberately breaking a rule makes a test fail |
| Knowledge permissions | `test/knowledge.test.mjs`: every role × web and delegation × generated questions | Every result is something the asker may see |
| No side channel | `test/knowledge.test.mjs`: compare results and scores with "an index that never had the hidden sections" | Exactly the same |
| K-01…K-08 | `runKnowledgeChecks` (`@dsh-bridge/knowledge/conformance`), in `test/knowledge.test.mjs` | All pass (K-08 must run again with a manifest that withholds the knowledge tool from some roles; see the pilot's tests) |
| G-01…G-07 | `runGraphChecks` (`@dsh-bridge/graph/conformance`), in `test/graph.test.mjs` | All pass |
| Evals | `npm run evals`, `test/evals.test.mjs` | hit@3 ≥ 80 %, 0 leaks |
| Settings plugin | `test/agent-settings.test.mjs` | Administrators only, uploaders cannot approve, visibility by role, reports |
| DSH profile | `node profile/scripts/check.mjs <cordis.patch.yml>` | No errors |
| End to end | `npm run e2e` | All 15 checks PASS |
| Whole repository | `npm test` | 0 failures |

Confirming on a real IM and a real model is a separate step; write "not verified" if it was not done.

---

## 13. Maintenance: syncing the framework, upgrading

- The copied framework parts (the ★ parts in chapter 3, plus GUIDELINE, ARCHITECTURE and others in `docs/`) are **copies of files committed in Biz AI**; the source commit is recorded in `framework.sync.json`. The public version of the framework: [ITC-cloud-soft/biz-ai](https://github.com/ITC-cloud-soft/biz-ai).
- **To change framework code: change and commit it in the framework repository, then sync** (this needs a clone of the framework; external contributors please open a PR against the framework):

  ```sh
  npm run sync-framework                    # source: --from <checkout>, or the environment variable BIZ_AI_FRAMEWORK, default ../framework
  npm install && npm run vendor:install && npm test && npm run e2e
  ```

  The script copies only committed files (it refuses if the copied paths have uncommitted changes or untracked files), turns pnpm's `workspace:` into ordinary version numbers, and deletes here any file that the last sync recorded and the framework has since deleted. Changes made here directly to copied files are overwritten by the next sync.
- biz-ai-agent's own parts (`packages/knowledge`, `graph`, `agent-settings`; `plugins/knowledge`, `graph`; the two examples; the agent-builder skill; this manual) are never touched by a sync; if the framework adds a path with the same name, the script refuses.
- After changing `packages/agent-settings/web/` for the settings screen, rebuild it: `npm run build -w @dsh-bridge/agent-settings` (the output `dist/` is committed). The Japanese translations of the dsh-im components must be given with `DSH_IM_JA`; without it the built `dist/` lacks Japanese — check before committing.
- Upgrading the framework version: read the framework's commit history (`commit` / `subject` in `framework.sync.json` mark the last sync), then run the tests above; for the compatibility rules of the protocol and the manifest see GUIDELINE section f.

---

## 14. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| e2e: `port … is already in use` | A previous e2e (especially `--serve`) is still running, or another program holds the port. Stop it, or change ports with `BIZ_AI_E2E_PORTS` |
| e2e: `timed out waiting for DSH launch line` | DSH did not print its launch line within 180 seconds (a slow machine, too little memory, a plugin install or load stuck). Read `e2e/.work/dsh.log` and `install.log`; stop any leftover DSH process (node under `.dsh-home-e2e`) and run again |
| e2e: `the vendor forks have no dependencies yet` | Run `npm run vendor:install` |
| e2e: `pnpm was not found` | Install pnpm and put it on PATH |
| e2e: DSH fails to start, errors about the Node version | The DSH CLI needs Node.js 24.9 or later |
| Asking the AI on SNS only returns the linking guidance (「…連携をお願いします…『連携 123456』と送信してください…」, "…please link your account… send 『連携 123456』…") | This SNS account is not linked yet: issue a link code on `/me/sns` and send 「連携 123456」 in a direct chat. The guidance is not repeated to the same account within 10 minutes, which can look like no answer |
| The link code is refused | It expired (10 minutes), was already used, or was sent in a group chat: issue a new one |
| Links in the AI's answer disappear | The link guard removed links that do not belong to the business web. Check `linkGuard.webUrl` / `webUrls.<application id>` and the manifest's `web.routes` |
| A document's approval card does not arrive | No DSH (the local trial in 4.3 sends no cards); the approver has not linked SNS; the approver is the uploader (never sent to them); there is only one administrator — add managers to the approver roles (the "SNS" page, `sns.approverRoles`); or "needs an approval" is turned off (uploads are published at once) |
| A document cannot be found | The asker's roles may not see it (normal); the personal-data check refused the document (see its status on the "Knowledge" page); it is not approved yet; check the scores with `npm run evals -w <the example's package name>` and add keywords or synonyms |
| A document's status is "Personal data" | The document contains an e-mail address, a phone number, a long number or a name from the employee roster. Fix the document and upload it again |
| "Test connection" shows `no_key` | Not saved (the test uses the saved settings); a wrong variable name; or the variable is not in the program's environment (restart after editing `.env.local`) |
| RAG has no effect and the status says it fell back to BM25F | The embedding model connection failed (the connection test on the "Models" page), pgvector is unreachable (`AGENT_VECTOR_DB_URL`), or `pg` is not installed in the application (`vector_db:pg_not_installed`) |
| Storing an API key on the screen is refused (`key_storage_disabled`) | `AGENT_SETTINGS_KEY` is not set: enter an environment variable name instead, or set the master key and restart |
| The SNS page says "DSH is not connected" | The business system has not mounted the DSH gateway (`createDshGateway`, `register(..., { gateway: { rpcBase } })`). The local trial in 4.3 never has one |
| The SNS page says "Cannot reach the integration platform (DSH)" | The gateway is mounted, but DSH is not running or cannot be reached |
| Opening `/agent-settings` lands on `/me/sns`, or `/api/agent/*` returns 403 | Not an administrator role (only for `adminRoles`). Employees use `/me/sns` |
| `bridge-validate` reports warnings | With `--strict` a warning also fails: fix the manifest as the message says |
| conformance has skips | The system under test lacks something a check needs: the manifest, a fixture hook or data, or a feature such as approvals, reports or personal bots. Complete `test/fixtures.mjs` or the feature: 52 / 52 allows no skips (GUIDELINE b.4) |

More: [GUIDELINE section g, FAQ](GUIDELINE.en.md#g-faq-and-troubleshooting).

---

## 15. Reference documents

| Document | Contents |
|---|---|
| [`skills/agent-builder/SKILL.md`](../skills/agent-builder/SKILL.md) | The "build an AI agent" steps for AI coding tools (English; Claude Code and Codex load it automatically through the entries in `.claude/skills/` and `.agents/skills/`) |
| [`skills/biz-assistant-integration/`](../skills/biz-assistant-integration/SKILL.md) | The steps for connecting the framework to a business system (English; the clone and pnpm in §0 are not needed in this repository) |
| [`docs/GUIDELINE.en.md`](GUIDELINE.en.md) ([日本語](GUIDELINE.md) / [简体中文](GUIDELINE.zh-CN.md)) | The framework development guide: quick start, integration steps, extension points, rules, tests, FAQ (the pnpm commands in its quick start are for the framework repository; in this repository use the npm commands from chapter 4) |
| [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | Architecture: layers, event flow, identity and delegation, recipient guarantees, security commitments (Japanese) |
| [`docs/KNOWLEDGE_API.md`](KNOWLEDGE_API.md), [`docs/GRAPH_API.md`](GRAPH_API.md) | Interfaces, rules and conformance checks for knowledge search and the graph (English) |
| [`packages/agent-settings/README.md`](../packages/agent-settings/README.md) | The current interface of the settings plugin (v0.3); for the original design see [`docs/AGENT_SETTINGS.md`](AGENT_SETTINGS.md) (v0.1, Chinese) |
| [`docs/STATUS.md`](STATUS.md) | Current progress, test numbers, open decisions (Chinese) |
| [`docs/GENERAL_AGENT_FRAMEWORK.md`](GENERAL_AGENT_FRAMEWORK.md) | Design and roadmap of the general agent framework (Chinese; paths in it refer to the framework repository) |
| [`docs/AI_EMPLOYEE_PROFILE.md`](AI_EMPLOYEE_PROFILE.md), [`DOCUMENT_READS.md`](DOCUMENT_READS.md), [`ASSISTANT_ATTACHMENTS.md`](ASSISTANT_ATTACHMENTS.md) | The AI employee profile, reading scanned documents, assistant attachments (Japanese) |
| `packages/*/README.md`, `plugins/*/README.md` | The interface and settings of each package and plugin |
| [`packages/protocol/openapi/bridge-v1.yaml`](../packages/protocol/openapi/bridge-v1.yaml) | The Bridge v1 protocol |
