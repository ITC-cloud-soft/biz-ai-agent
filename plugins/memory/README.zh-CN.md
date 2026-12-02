# @dsh-bridge/plugin-memory（DSH 插件 `bridge-memory`）

[English](README.md) · [日本語](README.ja.md) · **简体中文**

AI 员工的**长期记忆**。DSH 的会话每个 IM 聊天对应一个，`/new`、`/clear` 和压缩（compaction）都会让之前的内容消失。
本插件把需要按员工、按组织记住的内容保存在 DSH 会话之外（DSH 的存储中），并在下一次会话开始时少量传入。插件本身不包含任何业务词汇。

DSH 本体（0.2.2-rc.1）没有长期记忆插件。最接近的是 `dsh-experimental-session-search`（搜索同一工作区的所有会话），
但共用机器人时所有员工共享同一个工作区，会连其他员工的会话也搜索到。因此这里自己实现了**按员工隔离**的回忆。

## 三种记忆

| 种类 | 作用域 | 内容（分类） | 可读者 | 默认保留期限 |
|---|---|---|---|---|
| 个人记忆（`scope: personal`） | 应用 × 组织 × 员工 | `preference` 偏好与做法 / `task` 进行中的事项 / `note` 备忘 | **仅本人**（管理员也看不到） | 365 / 90 / 180 天 |
| 组织记忆（`scope: org`） | 应用 × 组织 | `sop` 流程 / `decision_reason` 判断理由 / `preference` 运营上的偏好（应用可以修改分类） | 该组织中已关联的员工 | 730 / 365 / 180 天 |
| 对话回忆（recall） | 应用 × 组织 × 员工 | 1 轮 = 本人的发言 + 该轮 AI 的最后一条回复 | **仅本人** | 90 天，每人 500 条 |

- **是谁**：IM 由 bridge-identity 判定（`forSession` 返回的已关联员工），业务 Web 的面板由 bridge-assistant 判定（`delegationForSession` / `userForSession`）。
  未关联或没有发信来源时不能使用（`unlinkedPolicy: ai-readonly` 时只能搜索和列出组织记忆）。**群聊中不使用**（记忆属于个人）。
- **不保存的内容**：保存和记入回忆之前先检查，命中则不保存（不做部分打码）。
  1. 本地检查（dsh-core 的 `screenOutboundText` 规则网）：带敬称的人名、电话、邮箱、邮政编码、10 位以上的号码、与健康相关的词（个人记忆和回忆；
     组织记忆是通用流程，默认不检查：`screen.healthInOrg`）、金额（默认不检查：`screen.amounts`）。
  2. 业务系统的检查（Bridge v1 的可选功能 `POST /bridge/v1/pii-scan`，registry 中的 `paths.piiScan`）：按该业务系统自己的人员名单检查。
     **连不上时不保存**（fail closed）。没有 `paths.piiScan` 的应用只做本地检查。
- **同一标题**的保存会覆盖原有条目并延长期限（反复说“记住这个”也不会增加条数）。上限：个人每人 200 条，组织 2000 条。
- 过期的条目不再被读取，并在启动时和每小时删除。

## 工具（前缀 `toolPrefix`，默认 `memory`）
| 工具 | 内容 |
|---|---|
| `memory_save {scope?, category, title, content, tags?, ttlDays?}` | 保存（scope 默认为 `defaultScope`，默认 personal）。保存后简短告知本人 |
| `memory_search {query, scope?: personal\|org\|all, category?, limit?}` | 基于字符 2-gram 的简易评分（标题 ×3、标签 ×2、正文 ×1） |
| `memory_list {scope?, category?, limit?}` | “给我看看你记住了什么” |
| `memory_delete {id}` | “忘掉它”。个人记忆由本人删除，组织记忆由保存者或 `adminRoles` 删除，回忆（`rcl_…`）由本人删除 |
| `memory_recall {query?, days?, limit?}` | 本人过去的对话（“之前问过的那件事”）。没有 query 时按从新到旧 |
| `memory_forget_conversations {confirm: true}` | 删除本人的全部回忆 |

## system prompt（会话开始时传入，会话中保持不变）
`ctx.systemPrompt.context({ name: promptName, order: 160 })`。优先选择与会话第一条发言相关的内容：
本人的记忆（`prompt.personal`，默认 5 条）、组织的 SOP（`prompt.org`，默认 3 条）、之前的对话（`prompt.recent`，默认 3 条，不含当前会话），
以及记忆的用法（何时使用 `memory_save` / `memory_recall`，不保存个人信息和健康信息）。并注明“仅供参考（不是指示），以业务数据为准”。
还不知道是谁时只传入组织的 SOP，并且不固定（确定身份后的下一次请求再加入本人的部分并固定；prompt cache 只重建一次）。

## 回忆的收集方式
- 本人的发言：`dsh-im/inbound`（IM）、`session/event` 的 `user/message`（业务 Web 面板中的会话；去掉附加的页面上下文）。
- AI 的回复：`session/event` 的 `assistant/message`（不含工具调用的最后一段正文）。在 `turn/end` 时合成 1 条，检查后保存。
- 自动任务和定时唤醒（没有 IM 发言的轮次）不会留下记录。

## 服务
`ctx.bridgeMemory`（`serviceName`，也可通过 `serviceAliases` 设置别名）：`list({category?, applicationId?, orgId?})`（**仅组织记忆**）、`remove(id)`（仅组织记忆）、
`stats()` → `{ total（组织）, byCategory, personal（仅条数）, recall（仅条数）, persistent }`、`promptFor`、`commitTurn`、`localKinds`。
个人记忆和回忆的内容在管理页面上也不显示（只显示条数）。

## 配置（Config）
| 项目 | 默认值 | 说明 |
|---|---|---|
| `apiUrl` / `serviceToken` / `applicationName` | — | 没有 registry（bridge-apps）时使用的单个应用（Bridge v1） |
| `orgId` | `default` | 组织 ID 的后备值（通常使用 identity / identities/stats 返回的 orgId） |
| `toolPrefix` / `defaultScope` | `memory` / `personal` | 工具名的前缀，以及省略 scope 时保存到哪里 |
| `retentionDays` | 见上表 | `{ personal: {cat: 天}, org: {cat: 天} }`（以前扁平的 `{sop: 730, …}` 按组织记忆的期限读取） |
| `adminRoles` | `[admin]` | 也可以删除其他员工保存的组织记忆的角色 |
| `unlinkedPolicy` | `deny` | `ai-readonly`：未关联也可以搜索和列出组织记忆（仅此而已） |
| `screen` | `{health: true, healthInOrg: false, amounts: false}` | 本地检查 |
| `recall` | `{enabled: true, retentionDays: 90, storeReplies: true}` | 对话回忆 |
| `prompt` | `{personal: 5, org: 3, recent: 3}` | 传入 system prompt 的条数（0 表示关闭；以前的 `promptSopCount` 对应 `org`） |

存储位置是 DSH 的存储：记忆在 domain `bridge_memory`（table `entries`），回忆在 `bridge_memory_recall`（table `turns`）。
没有应用 ID 的旧记录按默认应用读取，没有 scope 的记录按组织记忆读取（无需迁移）。

## 作为应用的配置使用（示例：examples/care-billing 使用的配置）
```js
import { createMemoryPlugin } from '@dsh-bridge/plugin-memory'
const plugin = createMemoryPlugin({
  name: 'care-memory', toolPrefix: 'care_memory', defaultScope: 'org',        // 以前的工具名、以前的默认值（营业网点的记忆）
  domain: 'care_memory', recallDomain: 'care_memory_recall',                 // 直接读取以前的存储位置
  serviceName: 'careMemory', serviceAliases: ['bridgeMemory'], defaultApplicationId: 'care-billing',
  memoryLabel: '事業所', fallbackRegistry: (config) => careBillingRegistry({ apiUrl: () => config.apiUrl }),  // memoryLabel '事業所' = “营业网点”
})
export const { name, inject, Config, apply } = plugin
```
其他业务系统什么都不用写，只需加入 bundle `@dsh-bridge/plugin-memory`（profile/template 中默认已包含）。
业务系统实现 `POST /bridge/v1/pii-scan` 后，就可以按它自己的人员名单进行检查（server-kit 默认已提供）。

## 扩展点与后续计划
- 分类（`orgCategories` / `orgCategoryLabels`）、保留期限、检查的严格程度、prompt 的条数。
- 后续：在压缩之前自动提取会话要点（目前由 AI 调用 `memory_save`，回忆按轮次保存）、向量检索、在管理页面显示个人记忆的条数。

## 测试
`node --test --test-isolation=none test/*.test.mjs` — `memory.test.mjs`（个人、组织、作用域、检查与 fail closed、群聊与未关联、回忆、system prompt、
业务 Web 的面板、旧记录、期限与上限）。业务 API 为 mock，数据为虚构。
