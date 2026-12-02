# @dsh-bridge/plugin-approvals (DSH plugin `bridge-approvals`)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

Delivers the business system's approval requests to IM and lets the approver decide with a button or a text reply. The approval itself, who may decide and the deadline all stay with the business system.

## Flow (routes come from the registry's `paths`; the default is Bridge v1)
1. `approval.requested` (bridge-events) → only the platforms that have a bot, in `platformPriority` order (default `DEFAULT_PLATFORM_PRIORITY`; email is never used),
   up to 10 of them, are sent **once** to `POST /bridge/v1/approvals/{id}/deliveries {platforms}`. For each approver, the business system issues one delivery on the highest-priority platform that approver has linked.
   - If an existing delivery's platform is in the list, it comes back `reused` (not sent again). Deliveries on platforms that dropped out of the list are revoked by the business system, so the old card is
     updated to 【ご報告】…（無効） ("[FYI] … (invalid)"), and a new delivery on a different platform is sent again under the key `approval:<id>:<userId>:<deliveryId>`.
2. `ctx.dshIm.sendCard` (`idempotencyKey = approval:<id>:<userId>`; for non-default applications `approval:<applicationId>:<id>:<userId>`). The sending bot is: the bot the approver
   used for linking (one belonging to that application) → config → registry → listBots. Button actionIds are `bridge_approval:approve|reject:<deliveryId>`
   (for non-default applications `<applicationId>/<deliveryId>`); the value is the deliveryId only. The delivery is recorded and indexed before sending (so a button pressed right away can still be looked up).
3. Button (`onAction('bridge_approval:')`) → `POST /bridge/v1/approvals/{id}/im-decision {token, action, comment?, source, channelMessageId}`.
   Reason for a rejection (B-028): ① the text written in the card's input field (`input` on the reject button; Input.Text on Teams, a form on Feishu / Lark)
   (`e.inputText`) → ② `openReasonDialog` (a Slack modal) → ③ if neither is available or the text is empty, the **next message** that person sends to the same conversation within 10 minutes
   is taken as the reason (「取消」 / "cancel" aborts; this also lets text-only channels such as LINE reject without a code).
   A text reply 「差戻 123456 理由」 ("reject 123456 reason") also works (the space between the code and the reason is optional).
4. Text reply (`claimReplies`; words from `replyWords`, default 承認 / 差戻 (approve / reject), full-width characters accepted) → `POST /bridge/v1/approvals/im-decisions {replyCode, action, comment?, source}`.
   The business system identifies the approval and verifies the person. A rejection without a reason is not sent; the user is told what to add instead.
5. Results and errors are replied in the application's language (Japanese by default; see [Extension points](#extension-points)) (`identity_mismatch` / `invalid_reply_code` (with the remaining attempts) / `role_not_permitted` / `self_approval_forbidden` / `delivery_locked` /
   `too_many_attempts` / `already_<status>` / `delivery_used` / `delivery_revoked` / `expired` / unreachable, etc.; `decisionErrorMessage`).
6. On a successful decision, and on `approval.decided` (executed = approved / rejected / cancelled) and `approval.expired`, every related card is updated with `updateCard` (buttons removed, 【ご報告】…（承認済み） ("[FYI] … (approved)"), etc.).
   Idempotent. When the reason a card cannot be updated is known (WeChat context expired, invalid recipient), the reason is recorded and the update is given up without stopping the event flow. Transient failures retry the whole event.

## Isolation and secrets
- Card tokens and replyCodes live only inside the plugin (domain `bridge_approvals` of DSH's storage service). They never appear in buttons, card text or the LLM context. They are cleared on decision, cancellation and expiry, and records are deleted after 7 days.
- A token / reply code is **only ever sent to the application that issued it**: a button press is accepted only from the bot that sent the card or a bot of the same application; for a reply code, the issuing application is checked
  against the local records, and a code sent to a bot of another application is refused instead of forwarded (a code not in the local records goes to the conversation's application).
- Deliveries are idempotent on the business-system side (`reused: true` with the same token), so if local state is lost it is restored by reprocessing.

## Wording (AI secretary)
Request card: subject 【承認のお願い】<what is being approved> ("[For your approval] …"; the business system's card subject with 「の承認依頼」 ("approval request for") removed). The body has a greeting,
▶ お願いしたいこと ("what we ask of you"; the deadline only when there is an expiresAt), an explanation of the buttons, and the business system's body (「ご参考：…」 ("For reference: …"); hidden with `showBusinessBody: false`).
The footer has the reply-code instructions and the signature 「— <app name> AI 秘書」 ("— <app name> AI secretary"; with an AI employee nickname, 「— <nickname>（<app name> AI 秘書）」. From the business system's profile, bridge-persona). The fields and the link (`{id}` in `webUrl`) come from the business system / config.
The business system can attach an optional `wording` to a card (`lead`, `ask`, `buttons.approve / reject`, `replies.approved / rejected`,
`statusBody.approved / rejected / expired / cancelled`; up to 300 characters each, `cardWording`). For that approval only, these replace the sentence after the greeting,
the "what we ask of you" text, the button explanation, the reply after a button / text decision, and the body of the updated card (missing items use the default text; the subject never changes).

## Services
- Provides: `ctx.bridgeApprovals` — `ready`, `handleEvent(event)`, `status()`, `platformPriority()`.
- inject: `dshIm` (bridge fork: `sendCard` / `updateCard` / `onAction` / `claimReplies`), `storageDomain`. Optional: `bridgeApps`, `bridgeEvents`.

## Configuration (Config)
`apiUrl` / `serviceToken` / `applicationName` (when there is no registry), `platformPriority`, `bots` (platform → botId), `webUrl` (`{id}` is replaced with the approval ID),
`showBusinessBody` (true), `replyWords` (`{approve: [承認], reject: [差戻]}`; the button labels and the reply-code instructions use the same words),
`applications.<id>` (`platformPriority` / `bots` / `webUrl` / `showBusinessBody`).
`messages` (business-system error code → reply text, e.g. `identity_not_linked: …業務Webの「設定」画面で連携してください。` ("…please link it on the Settings screen of the business web app."); replaces the entries of `MSG.code`;
`invalid_reply_code` gets the remaining attempts appended).
`actionPrefix` (default `bridge_approval:`) / `stateDomain` (default `bridge_approvals`): change these only when taking over a deployment that ran under another name
(cards already sent keep their button IDs and delivery records; `actionPrefix` is fixed at startup, so restart after changing it).

## Extension points
- Words: `replyWords`. The wording constants are `MSG` (exported, Japanese); per language `MESSAGES.{ja,en,zh}` (`src/messages.js`). Error texts are overridden with `messages`.
- Language: the application manifest's `system.locale` / `system.timezone` (dsh-core `localeOf` / `timeZoneOf`; without them, Japanese and Japan time). If `replyWords` is not set (or equals the Japanese default), cards use that language's default words (承認 / 差戻, Approve / Reject, 批准 / 驳回), and text replies accept the words of any of the three languages.
- Building blocks: `createApprovalsIm` (no ctx), `replyMatcher`, `parseActionTarget`, `actionPrefixOf` / `actionPattern`, `decisionErrorMessage(error, overrides)`, `normalizeStatus`, `approvalSubject`.

## Tests
`node --test --test-isolation=none test/*.test.mjs` — `approvals.test.mjs` (E2E together with bridge-events: cards, buttons, dialogs, reply codes,
errors, expiry, cancellation, restart, state restore, platform changes, undeliverable cards), `linked-bot.test.mjs` (the bot used for linking, email not used),
`multi-app.test.mjs` (two apps, per-app routes, token / reply-code isolation, `replyWords`). All data is fictional.
