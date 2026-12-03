# @dsh-bridge/plugin-identity (DSH plugin `bridge-identity`)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

Maps the IM sender (the trusted `ImSource` that dsh-im builds from the platform's events) to an employee of the business application.
Owns link codes, access decisions (only linked employees may use the AI) and app switching inside a shared bot. It knows no business vocabulary.

## Role
- **Access control**: `ctx.dshIm.setAccessResolver`. Linked senders get `allow`; unlinked ones get `deny` plus instructions
  (default 「…業務Webで連携コードを発行し、『連携 123456』と送信してください…」 ("…issue a link code in the business web app and send '連携 123456'…")). The instructions go to the same account at most once per `guideIntervalSeconds`.
  If the business API cannot be reached, access is also denied (「接続できません」 ("cannot connect")). A bot that belongs to no application is denied without calling the API.
- **Group conversations** (`ImSource.conversationKind` other than `direct`): default `deny`. The AI does not run, the business API is not queried, and only the fixed notice
  `messages.groupChat` is returned (default 「業務の内容は個別チャットでお尋ねください。」 ("Please ask about business matters in a one-to-one chat."); `GROUP_CHAT_GUIDE` in @dsh-bridge/dsh-core)
  (at most once per `guideIntervalSeconds` for the same conversation). Even an answer given with the speaker's own permissions would be visible to the other members of the group.
  Per application, the registry's `applications[].groupChat: allow`, and globally the plugin's `groupChat: allow`, restore the previous behavior (decided per speaker).
  bridge-tools refuses business tools with the same decision (defense in depth). Senders without `conversationKind` (non-IM) are treated as one-to-one.
- **Lookups are per bot**: the business API lookup (`paths.identity`) includes the `botId` of the bot that received the message (the cache is per bot too; linking and revocation
  clear the entries for all bots of that account). If the `botId` is a registered personal bot, the business system reports the sender as linked only when they are linked to its owner
  (another employee in the same workspace talking to someone else's personal bot does not get through; the decision is made by the business system, `docs/GUIDELINE.md` d.9).
- **Link codes**: `ctx.dshIm.claimReplies` takes "<keyword> 123456" (full-width digits allowed; keywords are `linkKeywords`, default `連携`)
  without passing it to the agent → that application's `paths.link` (v1: `POST /bridge/v1/identities/link`). `source.botId` is sent as well.
  Not accepted in group conversations (the reply says to issue a new code and send it by DM). At most `linkAttemptsPerWindow` attempts per account per 10 minutes.
  404 / 410 (invalid / expired), 409 (already linked) and 429 (too many attempts) each get their own reply.
- **Email is notification-only**: the sender can be spoofed (dsh-im does not verify DKIM / DMARC), so a link code gets 「メールでは連携できません」 ("You cannot link by email"),
  and AI use is denied without any reply (nothing is sent back to a spoofed address). The business API is not queried either.
- **Unlinking**: on bridge-events' `sns_identity.unlinked {identityId, userId, platform}`, the cache for that employee and platform is cleared immediately
  (the result of a lookup that started before the unlink is not cached either), and the `onUnlinked` subscribers (bridge-tools' delegation tokens) are notified.
  Only for the application in the event's `applicationId`.
- **Conversation routing (shared bot)**: `src/app-switch.js`. Only for bots registered as `{ platform: weixin, botId, multiApp: true }`.

| Send | Reply (example: two apps, equipment inspection and equipment booking) |
|---|---|
| `#一覧` ("list") | 【アプリ一覧】このチャットで使える業務アプリ：／・設備点検（#点検）← いま／・備品予約（#予約）／… ("[Apps] The business apps you can use in this chat: / Equipment inspection (#点検) ← now / Equipment booking (#予約) / …") |
| `#備品予約` (name, aliases, id or namespace; full-width ＃ allowed) | 【備品予約】備品予約に切り替えました。… ("[Equipment booking] Switched to Equipment booking. …"; if not linked yet, the link instructions are added) |
| `#いま` ("now") / `#ヘルプ` ("help") | the current app / how to use it (the examples use the names of the apps in this chat) |

  Ordinary messages go through dsh-im's conversation router (`setConversationRouter`), which puts the "current app" into `ImSource.applicationId`,
  so they enter the DSH conversation of that application. Replies and notifications start with 【app name】. A reply to a notification (a quote, or the reply right after it) goes to that notification's app.
  The state is kept in `switchStatePath` (default `$DSH_HOME/integrations/bridge-identity/app-switch.json`).

## Services
- Provides: `ctx.bridgeIdentity` — `resolve(source)` → `{linked, orgId, user?:{id, role, displayName}}` (short-lived cache of `cacheTtlSeconds`,
  concurrent lookups coalesced), `forSession(sessionId)` → `{source, linked, user?, applicationId}` / `null` (e.g. DSH Web owner conversations),
  `invalidate(source)`, `onUnlinked(fn)`, `applicationOf(source)`, `currentApplication(source)`, `stats()`, `api.baseUrl()` / `api.hasServiceToken()` (the default application).
- inject: `dshIm` (the bridge fork of dsh-im: `sourceForTurn` / `setAccessResolver` / `claimReplies` / `setConversationRouter`; anything missing is warned about and the plugin degrades).
- Optional: `bridgeApps` (the @dsh-bridge/dsh-core registry; without it, the single application in the plugin config), `bridgeEvents` (unlink events).

## Configuration (Config)
| Key | Default | Description |
|---|---|---|
| `apiUrl` / `serviceToken` / `applicationName` | — | The single application used when there is no registry (bridge-apps) (Bridge v1 routes) |
| `cacheTtlSeconds` | 60 | Link-state cache |
| `linkKeywords` | `[連携]` | Link-code keywords (e.g. `[link, 連携]`). The instructions use the first one |
| `unlinkedReply` | instructions | Reply to unlinked senders (the registry's `applications[].messages.unlinkedReply` takes precedence) |
| `messages` | {} | Reply overrides: `unavailable` / `linked` (`{displayName}` allowed) / `invalidCode` / `alreadyLinked` / `groupNotAllowed` / `tooMany` / `failed` / `noApplication` / `emailNotLinkable` / `groupChat` (the registry's `messages.<key>` takes precedence) |
| `groupChat` | deny | Whether the AI may be used in group conversations (`deny`: the fixed notice only / `allow`: decided per speaker). The registry's `applications[].groupChat` takes precedence |
| `guideIntervalSeconds` | 600 | Seconds before the instructions are sent again to the same unlinked account |
| `linkAttemptsPerWindow` | 5 | Link-code attempt limit (per 10 minutes, per account) |
| `switchReplyWindowSeconds` | 600 | Shared bot: seconds after a notification during which the first unquoted reply is tied to the notification's app |
| `switchStatePath` | `$DSH_HOME/...` | Where the shared bot's state is stored |
| `switchWords` | Japanese + English + Chinese | Words for the switch commands `{ list, current, help }` (e.g. `list: [apps, メニュー]`) |
| `switchMessages` | {} | Overrides for the shared bot's replies (`listTitle` / `listFooter` / `helpTitle` / `helpExample` = the example in the help's "#app name (e.g. …)"; by default the switch name of the first app in this chat) |
| `publicHelp` | `{ enabled: true, perWindow: 10 }` | For a question (one-to-one) from an unlinked sender, looks up public sections through the application's route `paths.publicHelp` (v1: `GET /bridge/v1/help/public`, an optional Bridge v1 operation, server-kit's `help`; the `care-billing` compat paths use `/api/ai/help/public`) and answers **without the AI** in the 【ご案内】 ("[How to]") format, adding the link instructions (only for applications whose manifest has `help`; the signature includes the AI employee's nickname). When there is no route, nothing is found, or the limit (per 10 minutes, per account) is reached, the usual instructions are sent |
| `linkGuard` | `{ enabled: true }` | Link check before an AI answer (an IM turn) is sent (dsh-im's `setAnswerFilter`, @dsh-bridge/dsh-core's `createLinkGuard`): for business web URLs `webUrl` (default application) / `webUrls.<id>`, only screens in the manifest's `web.routes` are kept; for other hosts, only `allowHosts` are kept (anything else becomes 「（リンクを省きました）」 ("(link removed)")). Does nothing for an application without `webUrl` or `web.routes` (fail open; an application that has routes but no URL is warned about once, on its first answer. **Configure every application**: the second and later ones via `webUrls.<id>`) |
| `errorGuard` | `{ enabled: true }` | Runs in the same answer filter, before the link check: if an answer still quotes a raw tool error (`Error: <tool>: …`, an HTTP status, an internal error code), that fragment is removed and logged, so staff only see plain sentences. Tools already hand the model a plain sentence (`@dsh-bridge/dsh-core` `guardTool`); this is the safety net |

Answers on how to use the system (as in the first production user's design): questions from linked employees are answered by the AI with the manual tool (links go through this check); unlinked senders get answers from `publicHelp`, using public sections only.

## Extension points
- Wording: `messages` / `unlinkedReply` (plugin) and the registry's `applications[].messages` (per application).
- Words: `linkKeywords`, `switchWords`. The Japanese defaults stay as they are. If `linkKeywords` is left at the default, any of 連携 / link / 绑定 links an account, and the instructions use the word of the application's language.
- Language: replies, instructions, the 【ご案内】 frame, the link check's replacement text and the switch replies follow the application manifest's `system.locale` (ja / en / zh, `src/messages.js`). A `messages` override identical to the Japanese default is treated as the default (and shown in that language).
- Building blocks: `createIdentityService` / `createRateLimiter` / `linkPattern` are exported from the package, `installAppSwitch` / `createSwitchParser` from `src/app-switch.js` (usable without ctx).

## Tests
`node --test --test-isolation=none test/*.test.mjs` — `identity.test.mjs` (linking, instructions, email, unlinking, keywords),
`multi-app.test.mjs` (two apps, per-app routes, strict), `shared-bot.test.mjs` (shared-bot switching, replies to notifications, delegation isolation, persistence),
`group-chat.test.mjs` (refusal and notice in group conversations, overrides, registry allow),
`help.test.mjs` (link check, public-section answers to unlinked senders, missing / invalid route, limit).
The business API is a node:http mock; all data is fictional.
