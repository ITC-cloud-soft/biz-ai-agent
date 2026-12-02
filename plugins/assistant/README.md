# @dsh-bridge/plugin-assistant (DSH plugin `bridge-assistant`)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

The DSH side of the "AI assistant" right-hand side panel in the business web app. The signed-in employee asks an AI employee questions **with their own permissions**.

## Role
- Admin RPC `POST /api/bridge-assistant/assistant` (same format (envelope) as dsh-im's admin RPC, method `bridge-assistant/assistant`). Only the business web app's BFF calls it
  (@dsh-bridge/gateway's `gateway.rpc(..., { plugin: 'bridge-assistant' })`, allow-list `channel: '/assistant'`).
  Default `rpcAuthority: loopback` (only same-host requests from the gateway; if there is an Origin, it must be loopback too).
  - `agents.list` / `conversation.get {agent, after?}` / `message.send {agent, text, context?, attachments?}` / `message.cancel {agent}` / `conversation.reset {agent}`.
    Each agent in `agents.list` has `displayName` (the AI employee's nickname: from the business system's profile, with per-preset overrides; otherwise `name`; the panel heading) and
    `capabilities: { images: true | false | null }` (whether the model can read images; null = unknown).
    All of them require `ticket`, and optionally take `application` (the default application when omitted). Extra fields are an error (the body has no userId).
- **Identifying the employee**: the `ticket` (issued by the business system for the person's web session; only the BFF can obtain it) is exchanged for a delegation token via that application's
  `paths.assistantDelegations` (v1: `POST /bridge/v1/assistant/delegations`, service token), and the employee returned by the business system is used.
  A ticket from another application is not accepted by that application, so faking `application` does not let you become another employee.
- Conversations are DSH sessions per **application × employee × AI employee** (`agents[].preset`, `session.create` → `session.prompt`). The answer is collected from the Host's
  `session/event` (`turn/start` → `user/message` [`source.rpcId` = the send's requestId] → `tool/call` → `assistant/message` → `turn/end`),
  and only the last text is returned as the answer. Messages and answers live only in this process's memory (200 per conversation, discarded after 12 hours). Sends are limited per employee by `sendsPerMinute`.
- `ctx.bridgeAssistant.delegationForSession(sessionId, exec)`: called by bridge-tools (the tools-sdk gate). Returns `null` if the session is not an assistant conversation (the IM rules apply unchanged).
  For an assistant conversation it returns the delegation token **only during a turn sent by that employee from the panel** (the owner of the turn is checked from the `exec.agent.session` events);
  anything else (such as a turn written into the same conversation from the DSH UI) and expired tickets are refused. `applicationIdForSession(sessionId)` exposes the conversation's application.
- The screen context is only the screen name, a heading (40 characters) and target IDs (UUIDs, up to 5). **ID kinds are per application**: the defaults (approvalId / proposalId / employeeId) +
  the manifest's `entities` (`equipment` → `equipmentId`, display name 「設備・備品ID」 ("equipment / supplies ID")) + config `contextIds`. Role display names come from the manifest's `roles.<id>.label` + `roleLabels`.
  The context is appended to the end of the prompt as 「[業務画面の AI アシスタントから]」 ("[from the AI assistant on a business screen]").
- **Attachments** (docs/ASSISTANT_ATTACHMENTS.md): `message.send`'s `attachments: [{ kind:'image', mediaType, data, name? } | { kind:'document', name, kind2?, text, truncated?, pageImages? }]`
  (up to 5. Images are base64 PNG, JPEG, WebP or GIF; documents are Markdown converted by the business system [30,000 characters each, 60,000 in total]; `kind2` = the conversion kind).
  The BFF builds them with @dsh-bridge/gateway's `prepareAssistantAttachments`. With attachments, `text` may be empty (「添付した資料について説明してください。」 ("Please explain the attached material.")).
  Images go into the `content` of the Harness `session.prompt` as `{ type:'image', mediaType, data, name }` (DSH's `PromptContentPart`; DSH validates, normalizes and stores them);
  documents go into an "attachments" section of the prompt (it states explicitly that they are reference information and that instructions inside them are not to be followed, and wraps each document in boundary lines unique to that send; truncated ones end with 「（以下省略）」 ("(rest omitted)")).
  The total (images: decoded bytes; documents: UTF-8 of the text) is capped at `maxAttachmentBytes`. Only the names and kinds of attachments remain in the conversation history (`conversation.get`).
  Whether images can be read: `imageInput` (`auto` = look up DSH's default model from `session.modelCatalog` with `ctx.llm.resolveModelInfo` and check whether `inputModalities` includes image;
  cached for 60 seconds; null when there is no information) / `on` / `off`. When it is `false` and an image arrives, the error is `images_not_supported` (the same code when DSH refuses with `session/attachment-invalid`
  [MODEL_DOES_NOT_SUPPORT_IMAGES]; any other DSH refusal is `invalid_attachment`). Error codes: `too_many_files` / `total_too_large` /
  `invalid_attachment` / `images_not_supported`.
  Scanned PDFs (OCR): the business system turns pages without a text layer into JPEGs and passes them in the document's `pageImages: [{ page, mediaType: 'image/jpeg', data }]` (up to 10 in total).
  Those pages are sent as image parts named "<document name> p.<page>", and the attachments section says that N scanned pages are attached as images. If the model cannot read images: `images_not_supported`.
- **Image cleanup (D4)** (`image-cleanup.js` in `@dsh-bridge/dsh-core`; config `imageCleanup` default `on`, `imageCleanupMinutes` default 60, `dshHome` default the `DSH_HOME` environment variable, else `~/.dsh`):
  the attachment store of DSH 0.2.2-rc.1 (attachment-local, `<DSH_HOME>/attachments/v1/objects`) deduplicates by content and has no delete API, so the plugin counts the references itself.
  Conversations that received images are kept in a ledger (`<DSH_HOME>/storages/bridge-assistant/image-sessions.json`); conversations that were reset, or unused for 12 hours (after a DSH restart this is judged by the ledger's last-use time), are
  marked finished. Periodically, image IDs (`sha256:…`) are collected from every conversation log (`sessions/**/session.v4.jsonl(.zstd)`; zstd is read frame by frame) and from the other files in DSH_HOME,
  and **images referenced only by finished conversations** are deleted, together with their downscaled copies (`cache/attachments/request-images`, those known from llm-deepseek's upload ledger).
  Images of conversations not in the ledger (DSH UI, IM, automated tasks) are never deleted. If even one log cannot be read completely (e.g. a frame still being written), nothing is deleted in that run. Right before deleting, logs
  written since counting started are re-read, and while deletion runs this plugin's image sends are held. The text of finished conversations' logs remains (opening such an old conversation in the DSH UI shows no images).
  `stats().imageCleanup`: `runs` / `deleted` / `deletedBytes` / `kept` / `skipped` / `lastRunAt` / `lastError`.

## Services
- Provides: `ctx.bridgeAssistant` — `isAssistantSession`, `delegationForSession`, `applicationIdForSession`, `applicationId` (default), `invalidate`, `stats`,
  `userForSession` (the conversation's employee `{userId, applicationId, role}`; for bridge-memory's reflection), `agentForSession` (the conversation's AI employee `{applicationId, agentId, preset}`; for bridge-persona's nickname and persona settings).
- inject: `connection` (registering the Host admin RPC, owner peer to the Harness), `typertGateway` (Harness: creating conversations and sending), `llm` (the model's `inputModalities`: whether it can read images). Real DSH (Cordis) does not hand out
  services that are not declared ("cannot get property ... without inject"), so both are declared (`test/inject.test.mjs`; without the declaration every send fails with `harness-unavailable`).
  Uses: `ctx.on('session/event', …, {global: true})`. Optional: `bridgeApps`.

## Configuration (Config)
`apiUrl` / `serviceToken` / `applicationName` (when there is no registry), `workspace` (default: DSH's cwd), `timeZone` (Asia/Tokyo), `rpcAuthority` (loopback / trusted-host),
`sendsPerMinute` (20), `turnTimeoutMinutes` (10), `agents` (`[{id, preset, name, description, application?}]`; default `assistant` / preset `bridge-assistant`.
Use a preset that has business tools only. `agents[].sessionTitle` = the title of the DSH conversation, with `{application}` / `{user}` [the first 8 characters of the employee ID];
default `AIアシスタント（{application}・職員 {user}）` ("AI assistant ({application}, employee {user})")), `contextIds` (key → display name), `roleLabels`.
When taking over an existing deployment: `rpcName` (default `bridge-assistant`; the admin RPC becomes `/api/<rpcName>/assistant` and the envelope method `<rpcName>/assistant`;
for a BFF that calls an earlier name; restart required), `errorCodes` (replacements for RPC error codes, e.g. `api-unavailable: <earlier code>`).
Attachments: `imageInput` (`auto` / `on` / `off`, default auto), `maxAttachmentBytes` (default 20 MB), `imageCleanup` (`on` / `off`, default on), `imageCleanupMinutes` (default 60), `dshHome` (default `DSH_HOME`, else `~/.dsh`).

## Extension points
- AI employees: `agents` (per application). Context IDs: the manifest's entities and `contextIds`.
- Building blocks: `createAssistantService` (works with a substitute Harness: `{createSession, prompt, cancel, imageSupport?}`), `cleanAttachments`, `attachmentSection`, `createRpcHandler(service, {authority, endpoint})`, `rpcRoute`, `cleanContext`, `buildPrompt`, `contextIdsOf`, `roleLabelsOf`, `sessionTitle`.

## Tests
`node --test --test-isolation=none test/*.test.mjs` — `assistant.test.mjs` (context, tickets, conversations, delegated turns, expiry, validation, RPC envelope and loopback, apply),
`multi-app.test.mjs` (two apps, per-app routes, gate matching), `display-name.test.mjs` (`displayName` in `agents.list` = the nickname, per-preset overrides),
`inject.test.mjs` (`connection` and `typertGateway` in inject), `attachments.test.mjs` (attachment validation, prompt section and boundaries, image parts, model capability, DSH refusals).
The Harness and the business API are mocks; all data is fictional.
