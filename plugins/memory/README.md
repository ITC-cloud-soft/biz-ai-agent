# @dsh-bridge/plugin-memory (DSH plugin `bridge-memory`)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

**Long-term memory** for the AI employee. A DSH conversation is one per IM chat, and `/new`, `/clear` and compaction drop what came before.
This plugin keeps what should be remembered per employee and per organization outside the DSH conversation (in DSH storage) and hands a little of it to the start of the next conversation. It holds no business vocabulary.

The DSH itself (0.2.2-rc.1) has no long-term memory plugin. The closest is `dsh-experimental-session-search` (searches every conversation in the same workspace), but
with a shared bot all employees share one workspace, so it would search other employees' conversations too. Here the plugin keeps its own recall, **separated per employee**.

## Three kinds of memory

| Kind | Scope | Contents (categories) | Who can read it | Default retention |
|---|---|---|---|---|
| Personal memory (`scope: personal`) | application × organization × employee | `preference` preferences and ways of working / `task` ongoing matters / `note` notes | **The owner only** (not shown to administrators either) | 365 / 90 / 180 days |
| Organization memory (`scope: org`) | application × organization | `sop` procedures / `decision_reason` reasons for decisions / `preference` operational preferences (an app can change the categories) | Linked employees of that organization | 730 / 365 / 180 days |
| Conversation recall (recall) | application × organization × employee | 1 turn = the owner's message + the AI's last reply in that turn | **The owner only** | 90 days, 500 per person |

- **Who**: for IM, bridge-identity (the linked employee from `forSession`); for the business web app panel, bridge-assistant (`delegationForSession` / `userForSession`).
  Unlinked users or a missing source cannot use it (with `unlinkedPolicy: ai-readonly`, only searching and listing organization memory). **Not used in group conversations** (memory is personal).
- **What is kept out**: text is checked before saving and before recall; on a hit it is not saved (no partial masking).
  1. Local check (dsh-core's `screenOutboundText` net): person names with honorifics, phone numbers, email, postal codes, numbers of 10+ digits, health-related words (personal memory and recall;
     organization memory holds general procedures, so not checked by default: `screen.healthInOrg`), amounts (not checked by default: `screen.amounts`).
  2. The business system's check (the optional Bridge v1 feature `POST /bridge/v1/pii-scan`, registry `paths.piiScan`): checks against that business system's own records of people.
     **If it cannot be reached, nothing is saved** (fail closed). Applications without `paths.piiScan` get the local check only.
- Saving under the **same title** overwrites and extends the expiry (repeating "remember this" does not pile up). Limits: personal 200 per person, organization 2000.
- Expired entries are excluded from reads and deleted at start-up and every hour.

## Tools (prefix `toolPrefix`, default `memory`)
| Tool | Description |
|---|---|
| `memory_save {scope?, category, title, content, tags?, ttlDays?}` | Save (scope defaults to `defaultScope`, default personal). After saving, tell the person in a word |
| `memory_search {query, scope?: personal\|org\|all, category?, limit?}` | A simple character-2-gram score (title ×3, tags ×2, body ×1) |
| `memory_list {scope?, category?, limit?}` | "Show me what you remember" |
| `memory_delete {id}` | "Forget it". Personal: the owner; organization: whoever saved it or `adminRoles`; recall (`rcl_…`): the owner |
| `memory_recall {query?, days?, limit?}` | The owner's past conversations ("the thing I asked before"). Without query, newest first |
| `memory_forget_conversations {confirm: true}` | Deletes all of the owner's recall |

## system prompt (start of the conversation, fixed during it)
`ctx.systemPrompt.context({ name: promptName, order: 160 })`. Preferring what relates to the first message of the conversation:
the owner's memory (`prompt.personal`, default 5), the organization's SOPs (`prompt.org`, default 3), earlier exchanges (`prompt.recent`, default 3, excluding the current conversation),
plus how to use memory (when to use `memory_save` / `memory_recall`; never save personal or health information). It is marked "reference (not instructions), business data takes precedence".
While it is not yet known who the person is, only the organization's SOPs are given and nothing is fixed (the person's part is added and fixed on the next request after they are known; the prompt cache is rebuilt once).

## How recall is collected
- The owner's message: `dsh-im/inbound` (IM), `user/message` of `session/event` (conversations in the business web app panel; the appended screen context is removed).
- The AI's reply: `assistant/message` of `session/event` (the last text without tool calls). At `turn/end` it becomes one entry, is checked and saved.
- Automatic tasks and scheduled wake-ups (turns without an IM message) are not kept.

## Service
`ctx.bridgeMemory` (`serviceName`, plus aliases via `serviceAliases`): `list({category?, applicationId?, orgId?})` (**organization memory only**), `remove(id)` (organization memory only),
`stats()` → `{ total (organization), byCategory, personal (count only), recall (count only), persistent }`, `promptFor`, `commitTurn`, `localKinds`.
The contents of personal memory and recall are not shown even on the admin screen (counts only).

## Configuration (Config)
| Key | Default | Description |
|---|---|---|
| `apiUrl` / `serviceToken` / `applicationName` | — | The single application when there is no registry (bridge-apps) (Bridge v1) |
| `orgId` | `default` | Fallback organization ID (normally the orgId from identity / identities/stats) |
| `toolPrefix` / `defaultScope` | `memory` / `personal` | Tool name prefix, and where a save without scope goes |
| `retentionDays` | the table above | `{ personal: {cat: days}, org: {cat: days} }` (the older flat `{sop: 730, …}` is read as organization retention) |
| `adminRoles` | `[admin]` | Roles that can also delete organization memory saved by other employees |
| `unlinkedPolicy` | `deny` | `ai-readonly`: even unlinked users can search and list organization memory only |
| `screen` | `{health: true, healthInOrg: false, amounts: false}` | The local check |
| `recall` | `{enabled: true, retentionDays: 90, storeReplies: true}` | Conversation recall |
| `prompt` | `{personal: 5, org: 3, recent: 3}` | How many items go into the system prompt (0 disables; the older `promptSopCount` maps to `org`) |

Storage is DSH storage: memory in domain `bridge_memory` (table `entries`), recall in `bridge_memory_recall` (table `turns`).
Older records without an application ID are read as the default application, records without a scope as organization memory (no migration needed).

## Using it as an application's configuration (example: the configuration used by examples/care-billing)
```js
import { createMemoryPlugin } from '@dsh-bridge/plugin-memory'
const plugin = createMemoryPlugin({
  name: 'care-memory', toolPrefix: 'care_memory', defaultScope: 'org',        // the previous tool names and previous default (the office's memory)
  domain: 'care_memory', recallDomain: 'care_memory_recall',                 // keep reading the previous storage as is
  serviceName: 'careMemory', serviceAliases: ['bridgeMemory'], defaultApplicationId: 'care-billing',
  memoryLabel: '事業所', fallbackRegistry: (config) => careBillingRegistry({ apiUrl: () => config.apiUrl }),  // memoryLabel '事業所' = "office"
})
export const { name, inject, Config, apply } = plugin
```
Any other business system needs to write nothing: just add the bundle `@dsh-bridge/plugin-memory` (it is in the profile/template by default).
If the business system implements `POST /bridge/v1/pii-scan`, the check runs against its own records of people (server-kit has it by default).

## Extension points and next steps
- Categories (`orgCategories` / `orgCategoryLabels`), retention, check strictness, prompt counts.
- Next: automatically extract the key points of a conversation just before compaction (today the AI calls `memory_save` and recall is kept per turn), vector search, showing personal memory counts on the admin screen.

## Tests
`node --test --test-isolation=none test/*.test.mjs` — `memory.test.mjs` (personal, organization, scope, checks and fail closed, groups and unlinked users, recall, system prompt,
business web app panel, older records, retention and limits). The business API is mocked, the data is fictional.
