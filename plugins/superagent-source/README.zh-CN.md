# @dsh-bridge/plugin-superagent-source（DSH 插件 `superagent-bridge-source`）

[English](README.md) · **简体中文**

**业务系统先开口，人来决定。** DeepSeek 官方的 [dsh-superagent](https://github.com/deepseek-ai/dsh-superagent-prototype) 是运行在
DeepSeek Harness（DSH）上的主动式智能体，开箱只支持两种 Source：GitHub 和飞书。本插件增加第三种 Source kind：`bridge`。
任何实现了 **Bridge v1**（本框架的协议）的业务系统，都能像 GitHub Issue 或飞书消息那样唤醒 superagent。一张等了三天的采购申请、
一次逾期的点检、某人刚记录的一个决定：每个业务事件都成为 superagent 的一个 Trigger；智能体写回的内容，以「提案」的形式进入
业务系统，由人审核。

本插件不修改 superagent，只通过它自己的扩展点注册 kind（`ctx.orchestrator.sources.register`，即它的 `docs/008-cookbook.md`
中「Add a Source」的做法）。

## 需要什么

| | |
|---|---|
| dsh-superagent | 安装在同一个 DSH profile 中，并完成它自己的 setup（部署检查）。superagent 只在这项检查通过后才让 Source 读取，在此之前本 Source 报告 `Waiting for the deployment check`。无论用哪种 Source，它的 setup 都需要一个 GitHub 仓库和一个智能体的 GitHub 账号。没有安装 superagent 时，本插件只记录一次 `dsh-superagent is not installed …`，不读取任何东西 |
| 一个 Bridge v1 业务系统 | 用服务令牌访问 `GET /bridge/v1/events`（基于 `@dsh-bridge/server-kit` 的系统，或手写并通过 `packages/protocol` 一致性测试的系统） |
| 智能体备注用的提案类型 | 仅回复时需要：业务系统声明一个提案类型（默认 `agent_note`），接收 `{ subjectType, subjectId, eventId, messageId, messageKind, text }`，并对重复的 `messageId` 返回 **409**。`examples/purchase-requests` 已经有这个类型。不需要回复时把「回复」设为「不回复」 |
| `@dsh-bridge/dsh-core` | 应用登记（`bridge-apps`，`ctx.bridgeApps`）保存每个系统的 URL 和服务令牌；没有它时，由本插件的 `applications` 配置保存 |
| dsh-im 分支（`vendor/dsh-im`） | **本插件不使用。** 与人的聊天（通知、审批卡片、提问）仍由框架的其他插件通过 dsh-im 分支负责。本 Source 从不发送聊天消息 |

## 业务系统如何对应到 superagent

| superagent | Bridge v1 | |
|---|---|---|
| Source kind | `bridge` | 一种 kind；每个业务系统是一行（登记中的应用 ID） |
| Trigger | `GET /bridge/v1/events` 的一个事件 | id = `['bridge', 系统, 事件 id]` 的 sha256：稳定，重放时是 `duplicate` |
| Thread | 业务对象 | `<系统>:<aggregateType>:<aggregateId>`，例如 `purchase-requests:purchase_request:7f3a…` |
| Actor | 事件指明的、做了这件事的业务用户 | `<系统>:<用户 ID>`，取自该行的 payload 键（默认 `actorUserId`）。不指明任何人的事件（例如定时扫描）没有 actor，`human: false`，superagent 像对待 CI 一样按接收表判断 |
| addressed | 该行标为「发给智能体」的事件类型 | 例如有人在业务系统里点「问智能体」时写入的 `assistant.requested`。`direct` |
| 接收范围 / 接收表的行 | 系统 | `listen: all` 观察全部事件；`addressed` 只接收标出的类型 |
| Channel | 业务对象上的提案 | `POST /bridge/v1/proposals`（只用服务令牌），类型 `agent_note` |
| 链接 | 对象的页面 | 登记项设置了 `manifestUrl` 时，取自 manifest 的 `entities.<type>.link` |

**为什么 Channel 是提案而不是聊天消息。** superagent 的 Channel 写在 Thread 上，而这里的 Thread 是业务对象。Bridge v1 规定业务
系统是唯一的记录来源（不变量 6），AI 只能提案、不能决定（不变量 3）。在申请本身上留一条待审核的备注，同时满足这两条：
做决定的人在做决定的地方看到它，在那里留有审计记录，也没有人的聊天里出现智能体的自由文本。往个人聊天里推送，本来就是业务
系统自己的通知（`bridge-notify`，经 dsh-im 分支）的职责，收件人由业务系统自己决定。

## 遵守的规则

- **智能体提案，人来决定。** 唯一的写操作是 `POST /bridge/v1/proposals`；本插件从不调用 accept、reject、approve、decide 或支付。
  提案保持 `pending_review`，直到有人在业务系统里处理。
- **事件中没有个人信息。** Trigger 只带事件本身的内容：类型、对象 ID，以及 manifest 白名单内的 payload（ID、日期、数量、状态值；
  Bridge 不变量 4）。Actor 是不透明的用户 ID，从不是姓名。
- **凭据留在 DSH 一侧。** 服务令牌保存在 DSH 的应用登记里（或它指定的环境变量中），不在 superagent 的设置里，不在 Trigger 里，
  也不在 Executor 的环境里。Executor 只拿到 `DSH_SUPERAGENT_BRIDGE_SYSTEM`、`_EVENT_ID`、`_EVENT_TYPE` 和 `_SUBJECT`。
- **以提出请求的人的委托行事。** 替某人读取业务数据要用委托令牌：Bridge v1 的按事件委托（`POST /bridge/v1/delegations { event: { id } }`）
  只为业务系统自己的事件所指明的人签发，只能读和提案，最长 5 分钟。本插件为此把事件 ID 交给 Executor。
  **本插件不给 superagent 的 Executor 提供业务工具**，见下面的「不包含」。

## 安装

1. 安装并完成 dsh-superagent 的 setup（它的 `docs/006-deployment.md`）：DSH、`superagent` profile、智能体的 GitHub 账号。
2. 在本仓库的检出目录执行 `pnpm install` 后，把本插件加入同一个 profile（依赖 `@dsh-bridge/dsh-core` 从检出目录解析）：

   ```sh
   dsh plugin --profile superagent add "link:$PWD/plugins/superagent-source"
   ```

3. 告诉它业务系统在哪里。profile 里已有 `bridge-apps` 登记时，把系统登记在那里；否则在
   `~/.dsh/profiles/superagent/cordis.patch.yml` 中加入：

   ```yaml
   - id: superagent-bridge-source
     config:
       applications:
         - id: purchase-requests
           apiUrl: http://127.0.0.1:19760
           serviceTokenEnv: PURCHASE_SERVICE_TOKEN   # 保存令牌的环境变量名
           manifestUrl: /bridge/v1/manifest          # 标签和链接（可选）
   ```

4. 启动 superagent（在它的检出目录执行 `scripts/dsh-superagent start`），打开它的面板：
   - **Sources → 业务系统（Bridge v1）**：添加 `purchase-requests` 一行，接收选「全部事件」（或「仅发给智能体的事件」并填写类型），
     回复选「作为提案写回业务系统」。
   - **Eval → On each Source → 业务系统**：能发起工作的用户（`purchase-requests:<用户 ID>`），以及该系统的接收表行
     （把「不在名单、未指向智能体」设为 **inferred**，`purchase.unanswered` 这样的系统事件才会进入评估）。

### 配置

superagent 面板（`source:bridge`）：

| 字段 | 默认 | |
|---|---|---|
| `systems[]` | 无 | `id`（登记中的应用 ID）、`listen` `addressed` / `all`、`addressed`（事件类型，逗号分隔）、`actor`（payload 键，逗号分隔，默认 `actorUserId`） |
| `reply` | `proposal` | `proposal` / `off` |
| `replyKind` | `agent_note` | 业务系统中用于备注的提案类型 |
| `pollSeconds` | 30 | 5〜3600 |
| `batchSize` | 100 | 每次读取的事件数，1〜500 |
| `failuresBeforeError` | 3 | 连续失败几次后健康状态变为 `error` |

插件配置（`cordis.patch.yml`）：`applications`（bridge-apps 格式的登记项，只在 `ctx.bridgeApps` 不存在或为空时使用）、
`notice`（等待 superagent 多少秒后记录「未安装」，默认 30）。

manifest 标为 `internal` 的事件（审批卡片、聊天绑定：由框架自己的插件处理）以 filtered（`internal_event`）接收，面板能显示原因。

### 健康状态（`bridge`）

| 状态 | 何时 |
|---|---|
| `starting` | 已注册，第一轮尚未完成 |
| `paused` · `Waiting for the deployment check` | superagent 的 setup 尚未通过 |
| `paused` · `Off` / `No business system is listed` | Source 已关闭 / 没有任何行 |
| `ready` · `N events from M systems` | 最近一轮读完了所有列出的系统 |
| `error` · `N consecutive failed polls; last: …` | 连续 `failuresBeforeError` 轮失败（连不上、401、登记中没有该系统、返回的不是事件页）。单次失败不报告 |

读取游标按系统保存（superagent 存储中的 `bridge-cursor:<系统>`）。只有一页的所有 Trigger 都交给 superagent 之后才前进，从不后退；
中途停止的一轮保持原位。

## 示例

`examples/purchase-requests`（真实的 Bridge v1 系统，内存存储，虚构数据）唤醒本 Source。在仓库根目录执行：

```sh
pnpm install
pnpm --filter @dsh-bridge/plugin-superagent-source example
```

它启动 purchase-requests，让一张申请等待三天并执行定时扫描；本 Source 读到 `purchase.unanswered`（stored，接收表判定为 *inferred*）
和 `approval.requested`（filtered：内部事件）。一条回复经 Channel 发送两次（模拟 Outbox 重试），只记录一次：一条 `pending_review`
的 `agent_note` 提案，审批人可以看到。示例中的 superagent 由一个记录用的宿主代替（`test/fakes.mjs`）。

用 superagent 的真实代码（它的 `SourceRegistry`、`Engine`、`Store` 和 Policy gate，与它自己的测试相同的构造）检查本 kind：

```sh
git clone https://github.com/deepseek-ai/dsh-superagent-prototype ../dsh-superagent-prototype
(cd ../dsh-superagent-prototype && pnpm install --ignore-scripts)
node --experimental-transform-types plugins/superagent-source/scripts/verify-with-superagent.mts ../dsh-superagent-prototype
```

## 已验证与未验证

已验证（2026-12-02，superagent `8c32a9d`）：
- 用假的 `orchestrator` 和假的 Bridge v1 服务器做单元测试：映射、游标持久化、去重、接收表和 Policy、健康状态、回复路径及其失败、
  有无 superagent 时的插件行为（`pnpm test`）；
- 对真实 purchase-requests 的端到端示例；
- `scripts/verify-with-superagent.mts` 在 superagent 真实的 registry、engine、store、gate 上：kind 注册成功；事件只存一次，内部事件被
  过滤，重放全部为 `duplicate`；系统事件是 *inferred* 候选；名单内申请人的 addressed 类型事件是 *explicit*，名单外是 `not_a_member`；
  Channel 只发送一次。

未验证：
- **装有 superagent 的、正在运行的 DSH。** 这需要 superagent 的 setup 用真实的智能体 GitHub 账号和仓库通过，本次检查没有这些。
  所以 DSH 内的 Cordis 连接（`orchestrator` 服务到达本插件、bundle patch）、面板对这些字段的显示、模型做出的 Eval，这里都没有测试；
- 模型随后会如何判断、写什么：示例中的回复是脚本写的。

## 不包含

- 给 superagent Executor 的业务工具（读取对象、在本人按事件委托下提出修改）。为此已把事件 ID 放进它的环境；工具是后续工作。
- Thread 上下文（`threadContext`）：Bridge v1 没有读取对象历史的接口，评估只读 Trigger 自身的文本。

## 测试

`node --test --test-isolation=none test/*.test.mjs`（根目录：`pnpm test:plugins`）：`kind.test.mjs`（配置、映射、scope、Policy、接收表、
环境变量、find）、`source.test.mjs`（轮询、游标、去重、分页、失败、健康状态、回复路径、插件入口）、`example.test.mjs`（purchase-requests 端到端）。

许可证：Apache-2.0。dsh-superagent 由其作者以 MIT 许可发布；本包不含它的任何代码。
