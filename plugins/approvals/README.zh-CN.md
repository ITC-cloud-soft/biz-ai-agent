# @dsh-bridge/plugin-approvals（DSH 插件 `bridge-approvals`）

[English](README.md) · [日本語](README.ja.md) · **简体中文**

把业务系统的审批请求送到 IM（聊天工具），审批人用按钮或文字回复做出决定。审批本身、谁有权决定以及期限，都以业务系统为准。

## 流程（路由取自 registry 的 `paths`，默认是 Bridge v1）
1. `approval.requested`（bridge-events）→ 只取有 bot 的平台，按 `platformPriority`（默认 `DEFAULT_PLATFORM_PRIORITY`，不使用 email）排序，
   最多 10 个，**只调用一次** `POST /bridge/v1/approvals/{id}/deliveries {platforms}`。业务系统为每位审批人在其已绑定的、优先级最高的平台上发出 1 个 delivery。
   - 已有 delivery 的平台仍在列表中时返回 `reused`（不重发）。对于已从列表中移除的平台，业务系统会使其 delivery 失效，因此把旧卡片
     更新为【ご報告】…（無効）（即“【通知】…（已失效）”），而其他平台上的新 delivery 用键 `approval:<id>:<userId>:<deliveryId>` 重新发送。
2. `ctx.dshIm.sendCard`（`idempotencyKey = approval:<id>:<userId>`，非默认应用为 `approval:<applicationId>:<id>:<userId>`）。发送用的 bot 依次为：审批人
   绑定时使用的 bot（属于该应用）→ 配置 → registry → listBots。按钮 actionId 为 `bridge_approval:approve|reject:<deliveryId>`
   （非默认应用为 `<applicationId>/<deliveryId>`），value 只放 deliveryId。发送前先记录并建立索引（即使收到后立刻按按钮也能查到）。
3. 按钮（`onAction('bridge_approval:')`）→ `POST /bridge/v1/approvals/{id}/im-decision {token, action, comment?, source, channelMessageId}`。
   驳回理由（B-028）：① 写在卡片输入框里的文字（驳回按钮带 `input`；Teams 为 Input.Text，Feishu / Lark 为 form）
   （`e.inputText`）→ ② `openReasonDialog`（Slack 的模态框）→ ③ 两者都没有或为空时，把此人在 10 分钟内向同一会话发送的
   **下一条消息**作为理由（发送「取消」/“cancel”即放弃；LINE 等只有文字的渠道也能借此不输入编号就驳回）。
   也可以用文字回复「差戻 123456 理由」（即“驳回 123456 理由”；编号与理由之间可以不加空格）。
4. 文字回复（`claimReplies`，用词取自 `replyWords`，默认 承認 / 差戻（批准 / 驳回），可用全角字符）→ `POST /bridge/v1/approvals/im-decisions {replyCode, action, comment?, source}`。
   由业务系统确定是哪一条审批并核对本人。驳回却没有理由时不发送，而是提示用户。
5. 结果和错误以应用的语言回复（默认日语，见[扩展点](#扩展点)）（`identity_mismatch` / `invalid_reply_code`（附剩余次数）/ `role_not_permitted` / `self_approval_forbidden` / `delivery_locked` /
   `too_many_attempts` / `already_<status>` / `delivery_used` / `delivery_revoked` / `expired` / 无法连接等；`decisionErrorMessage`）。
6. 决定成功时，以及收到 `approval.decided`（executed = 批准 / rejected / cancelled）、`approval.expired` 时，用 `updateCard` 更新所有相关卡片（去掉按钮，改为【ご報告】…（承認済み）（即“【通知】…（已批准）”）等）。
   幂等。能确定无法更新原因的（WeChat 上下文失效、收件人无效）记录原因后放弃，不阻塞事件流。临时性失败则整条事件重试。

## 隔离与机密
- card token 和 replyCode 只保存在插件内部（DSH 存储服务的 domain `bridge_approvals`），不会出现在按钮、卡片正文或 LLM 上下文中。决定、取消、过期时清除，记录 7 天后删除。
- token / 回复编号**只发给签发它的应用**：按钮操作只接受来自发送该卡片的 bot 或同一应用的 bot；回复编号会先用本地记录确认
  签发方，发给其他应用 bot 的编号不转发而直接拒绝（本地没有记录的编号则发往该会话所属的应用）。
- deliveries 在业务系统一侧是幂等的（`reused: true` 且 token 不变），因此即使丢失本地状态，也能通过重新处理恢复。

## 文案（AI 秘书）
请求卡片：标题【承認のお願い】<审批事项>（即“【请审批】…”；取业务系统的卡片标题并去掉「の承認依頼」（“的审批申请”）），正文依次为问候、
▶ お願いしたいこと（“需要您处理的事项”；只有存在 expiresAt 时才写期限）、按钮说明、业务系统的正文（「ご参考：…」（“参考：…”）；设置 `showBusinessBody: false` 则不显示），
footer 为回复编号的说明和署名「— <应用名> AI 秘書」（即“— <应用名> AI 秘书”；如果 AI 员工有昵称，则为「— <昵称>（<应用名> AI 秘書）」。来自业务系统的 profile，bridge-persona）。字段（fields）和链接（`webUrl` 中的 `{id}`）取自业务系统 / 配置。
业务系统可以给卡片附加可选的 `wording`（`lead`、`ask`、`buttons.approve / reject`、`replies.approved / rejected`、
`statusBody.approved / rejected / expired / cancelled`；每项最多 300 字，`cardWording`），仅对该审批，用这些文字替换问候后的第一句、
需要处理的事项、按钮说明、按钮 / 文字决定后的回复，以及更新后卡片的正文（未提供的项目使用默认文字；标题不变）。

## 服务
- 提供：`ctx.bridgeApprovals` — `ready`、`handleEvent(event)`、`status()`、`platformPriority()`。
- inject：`dshIm`（bridge fork：`sendCard` / `updateCard` / `onAction` / `claimReplies`）、`storageDomain`。可选：`bridgeApps`、`bridgeEvents`。

## 配置（Config）
`apiUrl` / `serviceToken` / `applicationName`（没有 registry 时）、`platformPriority`、`bots`（平台 → botId）、`webUrl`（`{id}` 替换为审批 ID）、
`showBusinessBody`（true）、`replyWords`（`{approve: [承認], reject: [差戻]}`；按钮名称和回复编号的说明也使用同样的词）、
`applications.<id>`（`platformPriority` / `bots` / `webUrl` / `showBusinessBody`）。
`messages`（业务系统的错误码 → 回复文字，例如 `identity_not_linked: …業務Webの「設定」画面で連携してください。`（“…请在业务 Web 的「设置」页面完成绑定。”）；替换 `MSG.code` 中的条目；
`invalid_reply_code` 后面会附上剩余次数）。
`actionPrefix`（默认 `bridge_approval:`）、`stateDomain`（默认 `bridge_approvals`）：只在接手以其他名称运行过的部署时才修改
（已发送卡片的按钮 ID 和发送记录可以原样继续使用；`actionPrefix` 在启动时确定，修改后需要重启）。

## 扩展点
- 用词：`replyWords`。文案常量为 `MSG`（export，日语），各语言版本为 `MESSAGES.{ja,en,zh}`（`src/messages.js`）。错误文字用 `messages` 覆盖。
- 语言：应用 manifest 的 `system.locale` / `system.timezone`（dsh-core 的 `localeOf` / `timeZoneOf`；没有则为日语、日本时间）。未设置 `replyWords`（或与日语默认值相同）时，卡片使用该语言的默认用词（承認 / 差戻、Approve / Reject、批准 / 驳回），文字回复则接受三种语言中任意一种的用词。
- 组件：`createApprovalsIm`（无需 ctx）、`replyMatcher`、`parseActionTarget`、`actionPrefixOf` / `actionPattern`、`decisionErrorMessage(error, overrides)`、`normalizeStatus`、`approvalSubject`。

## 测试
`node --test --test-isolation=none test/*.test.mjs` — `approvals.test.mjs`（与 bridge-events 组合的 E2E：卡片、按钮、对话框、回复编号、
错误、过期、取消、重启、状态恢复、平台变更、送不到的卡片）、`linked-bot.test.mjs`（绑定时使用的 bot、不使用 email）、
`multi-app.test.mjs`（两个应用、按应用的路由、token / 回复编号的隔离、`replyWords`）。数据均为虚构。
