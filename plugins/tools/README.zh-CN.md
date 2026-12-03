# @dsh-bridge/plugin-tools（DSH 插件 `bridge-tools`）

[English](README.md) · [日本語](README.ja.md) · **简体中文**

一个通用插件，为 DSH 的 AI 员工加载业务工具，每个工具都带委托 gate。**它不改变业务状态**：只调用业务 API 的 GET，
以及 POST“提案”——提案在有人于业务 Web 中采纳之前不会改变任何东西。权限、审批、金额和审计都由业务系统负责。

## 加载什么（按应用）
1. **从 manifest 生成的只读工具**：manifest 的 `tools` 中 `access: read`、对应 `GET <path>` 的条目（以及 `open: true`）。
   参数只取 manifest 的 `input`（JSON Schema），路径参数做 URL 编码，输出为 `{ok, data}`（render 截断到 4000 字符）。
   命名空间（`<namespace>_*`）之外的、`propose` 的、非 GET 的都不生成。bridge-apps 中 `generateTools: true` 的应用由 bridge-apps 自己生成，这里跳过。
   manifest 的 `help.tool` 中列出的只读工具会作为手册检索生成（dsh-core 的 help-tool：【ご案内】的呈现方式、拒绝传入 URL 的参数、
   省略提问者打不开的画面的 URL。见 `@dsh-bridge/help`、`docs/GUIDELINE.md` b.8）。
2. **手写工具**（主要是提案工具）：`toolModules`（包名或路径），或由其他插件调用 `ctx.bridgeTools.register(appId, factory)`。
   **从 manifest 生成提案工具**（设 `generateProposals: true` 开启）：`POST /bridge/v1/proposals` 上 `access: propose` 的工具，只要参数是平的
   （string / integer / number / boolean / enum、`format: date`、`maxLength`、`pattern`），就不用写模块。提案的种类取 `proposalKinds.<工具名>`，
   没有就按命名规则 `<ns>_propose_<x>` → `<ns>_<x>`（table-bridge 的 `request_propose_status` → `request_status`）。
   同名的手写工具优先；嵌套参数不生成（日志里写明原因）。提案仍由业务系统校验，由人采纳。
3. 示例：`@dsh-bridge/plugin-tools/examples/equipment-inspection` —— 设备点检的 `facility_propose_reschedule`（提议修改下次点检日期：
   `POST /bridge/v1/proposals {kind: inspection_reschedule, payload: {equipmentId, dueOn, reason?}}`）。
   设备点检的只读工具（`facility_list_equipment` / `facility_list_overdue`）由 manifest 生成。

业务特有的工具（例如账单、记录、计划书、措辞检查等）不放进本插件。请在各应用自己的仓库里写成工具模块，
用 `toolModules` 加载。

## 委托 gate（每次调用的授权；@dsh-bridge/dsh-core 的 tools-sdk）
- IM 发送者：bridge-identity 的 `forSession(sessionId)` → 已关联的员工 → 从该应用的 `paths.delegations` 获取委托令牌
  （按（应用, 发送者）缓存，到期前重新获取）。调用业务 API 时带 `x-service-token` 和 `x-delegation-token`。
  遇到 401 只重新获取一次并重试；遇到 404（已解除关联）则丢弃缓存并拒绝。
- 群聊（发送者的 `conversationKind` 不是 `direct`）中的轮次：默认拒绝（`groupChat: deny`；不获取委托令牌，也不降级为 `ai-readonly`）。
  拒绝文案指示模型只回复“業務の内容は個別チャットでお尋ねください。”（业务内容请在单聊中询问）。设为 `groupChat: allow`（`applications.<id>`、
  注册表的 `applications[].groupChat` 或插件配置；按此顺序，先设置者优先）时，与以前一样按每轮发言者本人的委托执行。
- 会话（机器人）所属的应用与工具所属的应用不同时拒绝（不获取委托令牌）。令牌只发送给签发它的应用。
- 业务 Web 的 AI 助手（bridge-assistant）会话：仅在本人从面板发出的轮次期间，使用本人的委托。
- 定时报告（bridge-notify 的 `aiReportOwner` 和 dsh-proactive 以 business 模式唤醒）：仅当本人在该会话中启用时，以本人的委托只读执行。
- 自动任务（没有 IM 发送者的 event / schedule 轮次）：仅当 `unattendedPolicy: delegate` 且配置了 `unattendedOnBehalfOf`（或注册表的
  `delegation`）时，并且只限于在 auto-tasks 中登记的会话，以该员工的委托允许读取，以及**只允许该会话任务的 `source.tools`
  （playbook 的 tools）中列出的提案**。如果没有任何任务带 `source.tools`，则使用 `unattendedDefaultTools`（默认无）。
- 自动任务的委托分类（playbook 的 `delegation` → 任务的 `source.delegation`；正在运行的那一次用 `ctx.autoTasks.activeRun(sessionId)`，
  运行之外仅当该会话的任务只有一种分类时）：`<class>` 以 `unattendedDelegates.<class>` 中的员工执行（没有则用 `unattendedOnBehalfOf`）。
  `<class>=each` 表示**每次运行都使用触发该次运行的事件当事人的委托**（由业务系统针对 `POST delegations {event: {id}}` 签发；调用方
  不能指定员工；按（应用, 事件）缓存）。仅当部署方写了 `unattendedDelegates.<class>: each`（install.mjs
  `--auto-task-delegate <class>=each`）时生效。运行之外、没有事件的运行、其他应用的运行、业务系统不签发委托的事件，一律拒绝（不会改用默认员工）。
  如果以 `unattendedWarnRoles` 中角色的员工的委托运行，会记录一次警告（不会停止运行）。
- 未关联 / 无发送者：默认拒绝。设为 `unlinkedPolicy: ai-readonly` 时，只允许以 AI 自身（mode: ai）的权限读取。提案始终拒绝。
- 只读工具只能调用 GET（写入只能通过提案工具）。经 `bridge-identity` 的 `onUnlinked` 解除关联的员工，其令牌会被丢弃。

## 服务
- 提供：`ctx.bridgeTools` —— `ready`、`refresh()`、`register(applicationId, factory | tools)`、`list()` → `[{application, name, access, generated}]`、`gate(applicationId)`。
- inject：`tools`（DSH 的 tools.register）。可选：`bridgeApps`、`bridgeIdentity`、`bridgeAssistant`、`bridgeNotify`、`dshProactive`、`autoTasks`。

## 配置（Config）
| 项 | 默认 | 说明 |
|---|---|---|
| `apiUrl` / `serviceToken` / `applicationName` / `namespace` | — | 没有注册表时使用的单个应用 |
| `only` | 全部 | 要加载工具的应用 ID |
| `generate` | true | 生成 manifest 的只读工具 |
| `generateProposals` | false | 同时生成 manifest 的提案工具（只限平的参数；`applications.<id>.generateProposals` 可覆盖） |
| `proposalKinds` | {} | 名字不符合 `<ns>_propose_<x>` 的提案工具的种类 `{ <工具名>: <kind> }` |
| `unlinkedPolicy` | deny | `deny` / `ai-readonly` |
| `groupChat` | deny | 群聊轮次中是否允许使用业务工具（`deny` / `allow`） |
| `unattendedPolicy` / `unattendedOnBehalfOf` | deny | 默认应用的自动任务委托（其他应用用 `applications.<id>` 或注册表的 `delegation`） |
| `unattendedDelegates` | — | 每个委托分类对应的员工 `{ <class>: {platform, userId, teamId?} \| each }`（`each` 允许 `<class>=each` 的 playbook 按触发事件使用委托） |
| `unattendedWarnRoles` | [] | 自动任务以这些角色的员工的委托运行时，警告一次 |
| `unattendedDefaultTools` | [] | 没有 `source.tools` 的自动任务允许的提案 |
| `unattendedTools` | 全部提案工具 | 自动任务可用提案工具的上限（按此顺序列在拒绝文案中；空列表等同于未设置）。即使 playbook 的 `source.tools` 写了，不在此处的提案也会被拒绝 |
| `toolKind` | `<应用名> tools` | 拒绝文案中工具的称呼（`… <toolKind> run only on behalf of a linked employee; <hint>`） |
| `denyHints` | `DEFAULT_DENY_HINTS` | 拒绝文案中的提示 `{ linked, noSender }`（例如业务 Web 中关联页面的名称） |
| `applications.<id>` | {} | 覆盖 `unlinkedPolicy` / `groupChat` / `unattendedPolicy` / `unattendedOnBehalfOf` / `unattendedDelegates` / `unattendedWarnRoles` / `unattendedDefaultTools` / `unattendedTools` / `toolKind` / `denyHints` |
| `toolModules` | [] | `[{ module, application? }]`。module 的 default export 为 `(kit) => tools`（若 module 导出了 `application` 则可省略） |

## 扩展点：工具模块
```js
// my-app-tools.js
export const application = 'my-app'
export default (kit) => [
  kit.defineTool({ name: 'myapp_count_open', description: 'Read-only: …', async execute() {
    return { ok: true, data: await kit.requestJson('myapp_count_open', '/api/open-items') } } }),
  kit.proposeTool({ name: 'myapp_propose_close', kind: 'close_item', description: 'propose closing one item.',
    parameters: { type: 'object', properties: { itemId: { type: 'string' } }, required: ['itemId'] },
    forbidden: ['amount'], forbiddenReason: 'amounts are computed by the business system' }),
]
```
`kit`：`applicationId`、`application()`、`namespace`、`requestJson(tool, path, query?, {method, body})`（该应用的 API，
带本次调用的委托令牌）、`text(lines)`、`args`（string / date / integer 校验）、`principal()`、`defineTool`、`proposeTool`。
`defineProposeTool(spec, { requestJson })` 也可单独使用（未知参数和 forbidden 参数报错，payload 由 `validate` 生成，结果只含提案的 ID、种类和状态）。

## 测试
`node --test --test-isolation=none test/*.test.mjs` —— `delegation`（委托、缓存、401、解除关联、单应用配置）、`auto-proposals`（source.tools 的限制）、
`multi-app`（两个应用、命名空间、only / generate）、`assistant`（助手会话）、`tools`（生成、仅 GET、示例提案工具、定时报告的调用方）、
`group-chat`（拒绝群聊轮次以及 allow 覆盖）、`delegation-classes`（委托分类与 `<class>=each` 的按事件委托）。
fixture 为 `test/fixtures/equipment-inspection.manifest.yaml`（虚构）。

## 外部对接工具（docs/AI_EMPLOYEE_PROFILE.md §3）

根据业务系统在 `paths.connectorCatalog`（`GET /bridge/v1/connectors/catalog`）公布的操作列表，生成 `<namespace>_ext_<对接方>_<操作>`
（配置 `connectorTools: true`；每隔 `connectorRefreshSeconds: 60` 重新获取列表，并加载新增的操作）。

- 读操作（access: read）：以本人的委托调用 `POST <paths.connectorRun>`。由业务系统调用外部 API，只返回许可列表中的字段。
  只读工具只能通过这条路径 POST（`requestJson(..., { connectorRun: true })`；其他路径会被 tools-sdk 拒绝）。
- 写操作（access: propose）：只能提案（v1 为 `POST /bridge/v1/proposals` 的 kind `connector_write`；首个生产用户将其作为审批请求）。有人审批后，业务系统才会执行。
- 参数只接受操作输入的形状（扁平 object）。每次执行都会确认该操作仍在列表中（已删除或已停用的操作不会执行）。角色由业务系统检查。
- AI 不知道对接方的 URL、API 密钥和响应正文。
