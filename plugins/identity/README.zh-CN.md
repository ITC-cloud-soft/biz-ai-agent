# @dsh-bridge/plugin-identity（DSH 插件 `bridge-identity`）

[English](README.md) · [日本語](README.ja.md) · **简体中文**

把 IM（聊天工具）的发送者（dsh-im 根据平台事件生成的可信 `ImSource`）对应到业务应用的员工。
负责绑定码、访问判定（只有已绑定的员工才能使用 AI），以及共用 bot 窗口内的应用切换。不包含任何业务用语。

## 职责
- **访问控制**：`ctx.dshIm.setAccessResolver`。已绑定为 `allow`，未绑定为 `deny` 并给出提示
  （默认「…業務Webで連携コードを発行し、『連携 123456』と送信してください…」（“…请在业务 Web 生成绑定码，并发送『連携 123456』…”））。同一账号的提示每 `guideIntervalSeconds` 最多一次。
  连不上业务 API 时同样拒绝（「接続できません」（“无法连接”））。不属于任何应用的 bot 不调用 API 直接拒绝。
- **群聊**（`ImSource.conversationKind` 不是 `direct`）：默认 `deny`。AI 不运行，也不查询业务 API，只返回固定提示
  `messages.groupChat`（默认「業務の内容は個別チャットでお尋ねください。」（“业务相关内容请在单聊中询问。”）；即 @dsh-bridge/dsh-core 的 `GROUP_CHAT_GUIDE`）
  （同一会话每 `guideIntervalSeconds` 最多一次）。因为即使以发言者本人的权限回答，答案也会被群里的其他成员看到。
  可以按应用用 registry 的 `applications[].groupChat: allow`、或整体用插件的 `groupChat: allow` 恢复以前的行为（按发言者判定）。
  bridge-tools 也以同样的判定拒绝业务工具（双重防护）。没有 `conversationKind` 的来源（非 IM）按一对一处理。
- **按 bot 查询**：在业务 API 的查询（`paths.identity`）中附上接收消息的 bot 的 `botId`（缓存也按 bot 区分；绑定和失效时
  清除该账号所有 bot 的缓存）。如果 `botId` 是已登记的个人 bot，业务系统只在绑定对象是其所有者时才返回已绑定
  （同一工作区的其他员工找别人的个人 bot 搭话也无法通过。判定在业务系统一侧，`docs/GUIDELINE.md` d.9）。
- **绑定码**：通过 `ctx.dshIm.claimReplies` 拦截“<关键词> 123456”（可用全角数字，关键词为 `linkKeywords`，默认 `連携`），
  不交给 agent 处理 → 该应用的 `paths.link`（v1 为 `POST /bridge/v1/identities/link`）。同时发送 `source.botId`。
  群聊中不受理（提示在私聊中重新生成）；每个账号每 10 分钟最多 `linkAttemptsPerWindow` 次；
  404 / 410（无效、过期）、409（已绑定）、429（尝试过多）分别给出对应回复。
- **email 只用于通知**：发件人可以伪造（dsh-im 不验证 DKIM / DMARC），因此对绑定码回复「メールでは連携できません」（“无法通过邮件绑定”），
  AI 的使用则不回复直接拒绝（不向被伪造的地址回信）。也不查询业务 API。
- **解除绑定**：收到 bridge-events 的 `sns_identity.unlinked {identityId, userId, platform}` 时，立即清除该员工、该平台的缓存
  （解除前已开始的查询结果也不再缓存），并通知 `onUnlinked` 的订阅者（bridge-tools 的委托 token）。
  只针对事件中 `applicationId` 所指的应用。
- **会话分流（共用 bot）**：`src/app-switch.js`。只对 registry 中登记为 `{ platform: weixin, botId, multiApp: true }` 的 bot 生效。

| 发送 | 回复（示例：设备点检、备品预约两个应用） |
|---|---|
| `#一覧`（“列表”） | 【アプリ一覧】このチャットで使える業務アプリ：／・設備点検（#点検）← いま／・備品予約（#予約）／…（“【应用列表】这个聊天中可以使用的业务应用：／・设备点检（#点検）← 当前／・备品预约（#予約）／…”） |
| `#備品予約`（name、aliases、id、namespace 均可；可用全角 ＃） | 【備品予約】備品予約に切り替えました。…（“【备品预约】已切换到备品预约。…”；未绑定时附上绑定提示） |
| `#いま`（“当前”）/ `#ヘルプ`（“帮助”） | 当前应用 / 使用方法（示例使用这个聊天中应用的名称） |

  普通消息由 dsh-im 的会话路由（`setConversationRouter`）把“当前应用”写入 `ImSource.applicationId`，
  进入该应用对应的 DSH 会话。回复和通知都以【应用名】开头。对通知的回复（引用或紧接着的回复）进入该通知所属的应用。
  状态保存在 `switchStatePath`（默认 `$DSH_HOME/integrations/bridge-identity/app-switch.json`）。

## 服务
- 提供：`ctx.bridgeIdentity` — `resolve(source)` → `{linked, orgId, user?:{id, role, displayName}}`（`cacheTtlSeconds` 的短期缓存、
  合并并发查询）、`forSession(sessionId)` → `{source, linked, user?, applicationId}` / `null`（DSH Web 的 owner 会话等）、
  `invalidate(source)`、`onUnlinked(fn)`、`applicationOf(source)`、`currentApplication(source)`、`stats()`、`api.baseUrl()` / `api.hasServiceToken()`（默认应用）。
- inject：`dshIm`（bridge fork 版 dsh-im：`sourceForTurn` / `setAccessResolver` / `claimReplies` / `setConversationRouter`；缺少的会发出警告并降级运行）。
- 可选：`bridgeApps`（@dsh-bridge/dsh-core 的 registry；没有则使用插件配置中的那一个）、`bridgeEvents`（解除绑定的事件）。

## 配置（Config）
| 项目 | 默认 | 说明 |
|---|---|---|
| `apiUrl` / `serviceToken` / `applicationName` | — | 没有 registry（bridge-apps）时使用的那一个应用（Bridge v1 的路由） |
| `cacheTtlSeconds` | 60 | 绑定状态缓存 |
| `linkKeywords` | `[連携]` | 绑定码的关键词（例如 `[link, 連携]`）。提示中使用第一个 |
| `unlinkedReply` | 提示文 | 对未绑定者的回复（registry 的 `applications[].messages.unlinkedReply` 优先） |
| `messages` | {} | 回复的覆盖：`unavailable` / `linked`（可用 `{displayName}`）/ `invalidCode` / `alreadyLinked` / `groupNotAllowed` / `tooMany` / `failed` / `noApplication` / `emailNotLinkable` / `groupChat`（registry 的 `messages.<key>` 优先） |
| `groupChat` | deny | 是否允许在群聊中使用 AI（`deny`：只返回固定提示 / `allow`：按发言者判定）。registry 的 `applications[].groupChat` 优先 |
| `guideIntervalSeconds` | 600 | 不向同一未绑定账号重复发送提示的秒数 |
| `linkAttemptsPerWindow` | 5 | 绑定码尝试上限（每 10 分钟、每个账号） |
| `switchReplyWindowSeconds` | 600 | 共用 bot：通知发出后，把第一条未引用的回复关联到该通知所属应用的秒数 |
| `switchStatePath` | `$DSH_HOME/...` | 共用 bot 状态的保存位置 |
| `switchWords` | 日语 + 英语 + 中文 | 切换命令的用词 `{ list, current, help }`（例如 `list: [apps, メニュー]`） |
| `switchMessages` | {} | 共用 bot 回复的覆盖（`listTitle` / `listFooter` / `helpTitle` / `helpExample` = 使用方法中“#应用名（例 …）”的示例；默认为这个聊天中第一个应用的切换名） |
| `publicHelp` | `{ enabled: true, perWindow: 10 }` | 对未绑定发送者的提问（一对一），通过应用的路由 `paths.publicHelp`（v1 为 `GET /bridge/v1/help/public`，Bridge v1 的可选操作，即 server-kit 的 `help`；`care-billing` 的 compat 路由为 `/api/ai/help/public`）查找公开章节，**不使用 AI**，以【ご案内】（“【使用说明】”）的形式回答并附上绑定提示（仅限 manifest 中有 `help` 的应用；署名带 AI 员工的昵称）。没有路由、找不到或达到上限（每 10 分钟、每个账号）时，发送原有的提示 |
| `linkGuard` | `{ enabled: true }` | 发送 AI 回答（IM 的一轮）前的链接检查（dsh-im 的 `setAnswerFilter`，@dsh-bridge/dsh-core 的 `createLinkGuard`）：对 `webUrl`（默认应用）/ `webUrls.<id>` 的业务 Web URL，只保留 manifest `web.routes` 中的画面；其他主机只保留 `allowHosts`（其余替换为「（リンクを省きました）」（“（已省略链接）”））。没有 `webUrl` 或 `web.routes` 的应用不做处理（fail open；有 routes 却没有 URL 的应用，在第一次回答时警告一次。**请为所有应用填写**：第二个及以后的应用用 `webUrls.<id>`） |
| `errorGuard` | `{ enabled: true }` | 和 linkGuard 在同一个 answer filter 里，先于链接检查执行：答案里如果还引用着工具的原始错误（`Error: <tool>: …`、HTTP 状态码、内部错误码），就把那一段删掉并记日志，员工只会看到普通的句子。工具本身已经只把一句普通的话交给模型（`@dsh-bridge/dsh-core` 的 `guardTool`），这里是最后一道保险 |

系统使用方法的回答（与首个生产用户的设计相同）：已绑定员工的提问由 AI 借助操作手册工具回答（链接会经过上述检查），未绑定的发送者则由 `publicHelp` 只用公开章节回答。

## 扩展点
- 文案：`messages` / `unlinkedReply`（插件）以及 registry 的 `applications[].messages`（按应用）。
- 用词：`linkKeywords`、`switchWords`。日语默认值保持不变。`linkKeywords` 保持默认时，連携 / link / 绑定 任一词都可以绑定，提示使用应用语言的用词。
- 语言：回复、提示、【ご案内】框、链接检查的替换文字、切换的回复，都按应用 manifest 的 `system.locale`（ja / en / zh，`src/messages.js`）。`messages` 的覆盖如果与日语默认文字相同，则视为默认（使用该语言的文字）。
- 组件：包入口 export 了 `createIdentityService` / `createRateLimiter` / `linkPattern`，`src/app-switch.js` export 了 `installAppSwitch` / `createSwitchParser`（无需 ctx 即可使用）。

## 测试
`node --test --test-isolation=none test/*.test.mjs` — `identity.test.mjs`（绑定、提示、email、解除绑定、关键词）、
`multi-app.test.mjs`（两个应用、按应用的路由、strict）、`shared-bot.test.mjs`（共用 bot 的切换、对通知的回复、委托的隔离、持久化）、
`group-chat.test.mjs`（群聊的拒绝与提示、覆盖、registry 的 allow）、
`help.test.mjs`（链接检查、对未绑定发送者的公开章节回答、没有路由 / 无效 / 上限）。
业务 API 为 node:http 的 mock，数据均为虚构。
