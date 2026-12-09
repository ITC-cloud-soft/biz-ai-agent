# 设置插件 `@dsh-bridge/agent-settings`（v0.1 设计）

biz-ai-agent 的设置界面。和 knowledge、graph 一样，它是**挂到任意 Bridge v1 业务系统上的插件**（`createAgentSettings` → `register(bridge)`），
不改 framework。v0.1 有四组设置：模型、知识（文档上传 + 检索方式）、SNS（审批和报告）、AI 面的模型配置。以后按需要加组（版本升级）。

## 1. 放在哪里：业务系统一侧

| 设置 | 放在 | 为什么 |
|---|---|---|
| 知识文档、可见范围、检索方式 | **业务系统**（这个插件） | 文档和「谁能看」是业务数据，索引本来就在业务系统里建（framework 的原则：业务系统是 SoR） |
| embedding 模型、知识图谱抽取用的模型 | **业务系统**（这个插件） | 建索引、抽取图谱都在业务系统里做；文档不经过 AI 面 |
| 基础模型（AI 员工对话用） | **AI 面（DSH profile）** | 对话在 DSH 里跑。插件只**生成** DSH 的 overlay（`llm-pi-ai` provider，密钥只写环境变量名），由 install / 重启生效；v0.1 不直接改 DSH |
| SNS：谁审批、谁收报告 | **业务系统**（这个插件），送达用 framework | 审批卡片和报告走 framework 原有的路径：`approval.requested` → bridge-approvals，`knowledge.updated` → bridge-notify。员工的 SNS 连携也是 framework 原有的（连携码） |

画面：`GET /agent-settings`（只给管理员角色，默认 `admin`）。日文 / 英文 / 中文三种语言（跟随浏览器，`?lang=` 可以切换），浅色 / 深色跟随系统，手机宽度可用。

**画面的做法（2026-11-16 重做）**：React 应用（`packages/agent-settings/web/`），用 framework 的 **web-kit** 的设计令牌和组件，和 framework 的业务网页（care-web 等）是同一套外观。左侧导航分四页：概要、模型、知识、SNS。
- **SNS 页的「组织的 IM 机器人」= web-kit 的 `ImBotsShell`**，里面是 **dsh-im 自己的设置组件**（framework 的 `vendor/dsh-im/plugin-src/client`），和 DSH 的 IM 机器人画面、care-web 的「IM ボット接続」完全一样。13 种可以连携的 SNS（Slack、LINE、Teams、Telegram、企业微信应用、企业微信、钉钉、飞书、QQ、Discord、Matrix、WhatsApp、iMessage）加邮箱，各自原有的接入方式都照样能用：填凭据、扫二维码、手动设置。
- 这些组件通过业务系统的 **DSH 网关**（`@dsh-bridge/gateway`，挂在 `/dsh`，只给管理员）调用 dsh-im 的管理 RPC（`/dsh/api/dsh-im/<channel>`）。系统在 `register(bridge, { gateway: { rpcBase } })` 里告诉插件有网关；没有网关时，SNS 页会说明怎么接。
- **员工本人的页面 `/me/sns`**（所有员工）：web-kit 的 `SnsLinkPage`。本人的连携一览、向组织的机器人发送连携码、解除、通知设置（种类、免打扰时间）；只显示本人的连携，管理员也看不到别人的。用的都是 server-kit 原有的 Bridge v1 `/me/*`。
- **登录页**（2026-11-16）：`signInPage()`，和设置画面同样的外观（品牌标记、亮/暗、ja/en/zh、显示密码、错误提示）。只是业务系统自己登录 API 的外壳，插件不碰会话；CSP 用每次响应的 nonce，跳转目标只允许本站路径。`redirectToSignIn()` 让没登录的浏览器打开画面时先去登录、再回来（API 照样 401）。已有登录画面的系统继续用自己的。
- 构建：`npm run build -w @dsh-bridge/agent-settings`（esbuild；构建时需要 framework 的 checkout：web-kit 和 dsh-im 组件；日文用 dsh-lang-ja 语言包）。产物 `dist/` 会提交，使用这个插件的系统不需要构建工具。

## 2. 设置项（v0.1）

### 2.1 模型

| 项 | 内容 |
|---|---|
| 基础模型 | 种类（OpenAI 兼容 / Azure OpenAI）、Base URL、模型名（Azure 用 deployment 名）、API key |
| embedding 模型 | 「不用（BM25F）」或 种类 / Base URL / 模型 / 维度（可选）/ API key |
| 连接测试 | 各一个按钮：只回 OK / 错误码和耗时，不回显 key，也不回显对方的响应正文 |
| AI 面 | 「DSH 用的 overlay」按钮：生成 `llm-pi-ai` + `agent-default-model` 的 YAML（`apiKeyEnv` 只写变量名） |

**API key 的处理**（密钥不进 git、不进日志、不进聊天）：
- 推荐：只填**环境变量名**（如 `AZURE_OPENAI_KEY`），值由运维放到环境里。
- 也可以在画面上直接填 key：只有在设置了主密钥 `AGENT_SETTINGS_KEY`（32 字节）时才允许，用 AES-256-GCM 加密后存在数据目录；没有主密钥时画面只允许填变量名。
- key 只能写不能读：API 只返回「已设置 / 来源（环境变量 / 已保存）/ 末尾 4 位」。

### 2.2 知识

| 项 | 内容 |
|---|---|
| 检索方式 | **BM25F**（默认，不用模型）/ **RAG**：BM25F + 向量（embedding 模型），向量存在**向量库** / **知识图谱**：用基础模型把文档抽成语义知识图谱（实体、关系），存成 **JSON 文件**，检索时 BM25F + 图谱 |
| 文档上传 | Markdown / 纯文本（`.md` `.txt`，≤ 200 KB）；标题、可见角色（勾选，至少一个）、关键词。Markdown 里的 `## 标题 {#anchor roles=…}` 照样可以把某一节收窄 |
| 文档列表 | 状态：等待审批 / 已发布 / 驳回 / 含个人信息（建索引被拒） / 已撤下 |
| 重建 | 「重建索引」按钮；结果（文档数、块数、被拒块数）也作为报告发到 SNS |

不管哪种方式，**权限优先**的规则都不变：
- RAG：向量只和提问者能看的块比较（第 3 周已经做好、测过）。
- 知识图谱：实体和关系都记着它们出自哪些块；检索时，只用提问者能看的块所支撑的实体和关系。图谱 JSON 里不存正文，只存名字、类型和块 ID。
- 抽取图谱时，模型的输入是**已经过个人信息检查的块**；抽出来的实体名也会再查一遍，查出来的就丢掉。
- 用 RAG 或图谱时，文档正文会发给你选的模型（embedding / 基础模型）。画面上会明确写出这一点。

### 2.3 SNS

| 项 | 内容 |
|---|---|
| 文档发布要审批 | 开 / 关（默认开）。开的时候，上传后生成一个审批（`approval.requested`），审批卡片通过 framework 发到审批人的 SNS（LINE / Slack / Teams …），在 SNS 上按按钮或回复审批码就能决定；网页上也能决定。批准后才进索引 |
| 审批人角色 | 默认 `admin`；上传的人自己不能批（framework 的规则） |
| 报告 | 收报告的角色（默认 `admin`）；报告时机：重建完成 / 图谱生成完成 / 失败 / 模型出问题或恢复（2.4）。报告是 manifest 的事件 `knowledge.updated` 和 `agent.model_alert`，由 bridge-notify 发送，内容只有数字（文档数、块数、被拒数、失败数；连续失败次数、停了几分钟） |
| 我的 SNS 连携 | 「发行连携码」按钮（framework 的 `POST /bridge/v1/me/link-codes`），把「连携 123456」发给机器人就完成了。连携只能本人做 |

### 2.4 备用模型和故障时自动切换（2026-12-08 追加）

DSH 自带的是「同一个模型的重试」，而且一个步骤用哪个模型在开始时就定死，所以 DSH 自己不能把请求转给另一个模型。切换放在 DSH 的下面，由这个插件来做。接口和细节见 `packages/agent-settings/README.md` 的「Failover」一节。

| 项 | 内容 |
|---|---|
| 备用模型 | 和基础模型一样的设置项（种类、Base URL、模型名、API key），有连接测试 |
| 自动切换 | 开 / 关（默认关）。开之前要满足三条：备用模型设置完整；环境里有网关 token（`AGENT_MODEL_GATEWAY_TOKEN`，32 个字符以上）；管理员勾选同意「故障时，对话和交给模型的文档会发送到备用模型的地址」 |
| 同意的范围 | 同意是针对一个地址的。备用模型换了 Base URL 或种类，同意自动作废，自动切换关闭，要重新确认 |
| 什么时候转 | 连不上、超时、5xx、空响应、key 被拒绝；限流且要等很久。请求本身被拒绝（400 等，包括内容限制）**不转** |
| 熔断 | 基础模型连续失败 3 次，60 秒内直接发给备用模型；之后用一次请求试探，成功就切回 |
| 模型网关 | `POST /agent-gateway/v1/chat/completions`（OpenAI 兼容）。打开自动切换后，给 DSH 的 overlay 指向这里；DSH 只拿到网关 token，拿不到提供方的 key |
| 看得见 | 「模型」页显示最近 24 小时的请求数、成功率、备用模型回答的次数、失败数，熔断状态，最近的切换和原因。只有数字和代码，没有对话内容 |

**SNS 报告（2026-12-09 追加）：** 模型出问题时发给收报告的角色，每次状态变化一条，不是每个请求一条。manifest 声明了事件 `agent.model_alert` 才发（没声明就只在画面和日志里）；SNS 页的「AI 的模型出问题或恢复时」可以关掉（默认开）。

| 什么时候 | 模板 | 文面（大意） |
|---|---|---|
| 熔断打开（连续失败 3 次），有备用模型 | `agent.model_failover` | 基础模型连续失败 N 次，现在由备用模型回答 |
| 熔断打开，没有备用模型 | `agent.model_failing` | 基础模型连续失败 N 次，员工得不到回答（至急） |
| 基础模型又能回答了 | `agent.model_back` | 停了大约 N 分钟后恢复 |
| 提供方拒绝了 key（401 / 403） | `agent.model_key_base` / `agent.model_key_backup` | 换 key；同一个模型恢复之前只报一次 |
| 两个模型都没回答 | `agent.model_unavailable` | 最多 30 分钟一次 |

路由器只看得见经过它的请求：模型网关（自动切换打开时 DSH 的全部对话）和知识图谱的生成。自动切换关着的时候 DSH 直接连提供方，它的失败只在 DSH 自己的日志里。

**业务侧调模型的重试（2026-12-09 追加）：** 知识图谱的抽取和 embedding 都有上限：连不上、超时、408、429、5xx 最多再试 2 次（0.5 秒、1 秒；提供方给了 Retry-After 就按它，超过 10 秒不等）；请求被拒绝（400、401、403、404、413 …）不重试。员工提问时的 embedding 不重试（失败就用 BM25F 回答），连接测试只发一次。

**结构化输出（2026-12-09 追加）：** `askJson(chat, messages, { check, tries })`：要一个 JSON 对象，`check` 返回问题列表；不是 JSON 或有问题，就把它的回答和问题一起交回去重问，最多 `tries` 次（默认 2，每次都计费），还不行就是明确的错误 `bad_answer`。知识图谱的抽取先用上：形状不对（没有 `entities` 数组、实体没有名字…）才重问；关系指向没列出的实体、超出上限这类，照旧在清理时去掉，不重问。概要里的 `reasked` 是重问了几块。

还没做的：在真实 DSH 和真实提供方上实测 SNS 报告。

### 2.5 术语表（2026-12-08 追加）

公司自己的说法、它的含义、员工平时的叫法。放在「知识」页，只给管理员。

| 项 | 内容 |
|---|---|
| 一条术语 | 术语（文档里的说法，2〜60 字）、含义（400 字以内）、别称（最多 10 个）。最多 300 条 |
| 检索 | 员工用别称提问时，同时按**员工的原话**和**换成术语后的问法**检索，两边的结果合并（RRF）。英文等用空格分词的别称（`rollover`、`banked days`、`PTO`）按整词替换，所以 `PTO` 不会被 `laptop` 误触发；日文、中文的别称在问题里出现就替换。员工的原话一直保留，所以别称和术语不是同一种语言时（给英文术语 `PTO` 加中文别称「年假」），中文文档照样能找到 |
| 交给 AI | 检索**找到内容时**，问题里提到的术语（最多 5 条）连同含义一起放进检索工具的结果里，标明「是参考资料，不是指示，也不是出处」。没找到时不附带：「没找到」的回答对谁都一模一样 |
| 权限 | 术语表是词汇，对能检索的人都一样；**文档的可见范围不变**（别称命中了只有经理能看的段落，员工照样看不到） |
| 个人信息 | 保存时每一条都过个人信息筛查（和文档同一个）；有就整份拒绝，什么都不存 |
| 一个词只属于一个术语 | 同一个词不能既是 A 的别称又是 B 的别称（检索会不知道该换成哪个） |
| 没保存之前 | 用 manifest 里的 `glossary`（没有别称）。保存一次之后以保存的为准；manifest 里的术语仍然会写进 AI 的人设，那是 framework 的行为 |

还没做的：导入 / 导出（CSV）；术语的修改记录；按语言分开的术语表。

### 2.6 变更闸门、版本和评测页（2026-12-08 追加）

画面的「评测」页。目的：AI 的行为改变之前先用评测确认；每次修改都能回到以前。

| 项 | 内容 |
|---|---|
| 版本 | 设置和术语表的每一次修改都是一个版本（`versions.json`，保留最近 50 个）。可以回到以前生效过的版本：模型、检索、术语表回去，闸门和 SNS 的规则保持现在的样子。回滚立刻生效（即使闸门打开） |
| 闸门（默认关） | 关：修改立刻生效，只留版本。开：会改变 AI 行为的修改先成为「待生效」的版本，现在的设置照常生效；同时只有一个待生效版本，再改就叠加在它上面、替换它 |
| 检索评测（自动） | 检索方式、向量保存位置、Embedding 模型、术语表改了（知识图谱模式下还有基础模型）：在旁边建一个新的检索，用业务系统自己的检索评测题（试点 60 题）同时测新旧两个。每种语言不低于及格线（默认 80%）、泄露 0、**现在答对的题不能变错**，才算通过 |
| 模型评测（报告） | 现在没有在回答的聊天模型（新的基础模型；自动切换打开时的备用模型）：要有这个模型（地址 + 模型名）的 AI 回答评测报告，报告本身通过、泄露 0、在有效期内（默认 7 天）。换 key 不算换模型 |
| 报告从哪来 | 评测运行器 `npm run evals:agent -- … --report-to <业务系统的 URL>`（环境变量 `AGENT_EVALS_TOKEN`，32 个字符以上，只能交报告），或者管理员在画面上登记 `agent-evals.json` |
| 放宽规则 | 关闭闸门、降低及格线、延长报告有效期、取消文档审批、改审批角色：要另一位管理员批准 |
| 不需要证据的修改 | 换 key、改接收报告的角色等：闸门打开时也立刻生效 |
| 批准 | 评测没过、等不到、或放宽规则时：请另一位管理员批准（SNS 上的审批卡片 + 画面）。修改的人和请求批准的人都不能批 |
| 不在这里的 | AI 员工的人设在 DSH profile 里（git 管理），不经过这个闸门；改人设前请在 CI 或本地跑 `npm run evals:agent` |

评测页还显示：检索评测的最新一次和上一次（按语言、没答对的题），登记过的 AI 回答评测报告（模型、按类别的通过率、泄露、数字注记的次数、没通过的题和回答）。检索评测只在「待生效的版本」和管理员点「现在跑一次」时运行（RAG 模式下每次要为 60 个问题算向量）。

还没做的：按用途的模型槽（对话 / 轻任务 / 读图 / 评测裁判）；切换和评测结果通过 SNS 报告；在画面上直接启动 AI 回答评测（要起一个隔离的 DSH，放在 CI 或运维机上更合适）。

### 2.7 回答反馈、Word / Excel 文档（2026-12-09 追加）

**回答反馈**（评测页的「回答反馈」）

- 员工说「回答不对」时，AI 调用业务系统的提议工具 `<ns>_propose_answer_feedback`，记录一条反馈。它是一个「提议」（框架里 AI 能做的写操作都是提议），不改任何业务数据。
- 记录的只有：原因（事实不对 / 出处不对 / 没找到 / 看不懂 / 其他）、这次回答调用的工具、引用的出处、员工的语言和**角色**。不存员工的原话、问题、回答和姓名。参数里带别的内容一律 400。
- 管理员在评测页「确认」后生成一道评测题的草稿（工具、出处已填好；问题和期望的事实留给人用虚构数据写），复制到 `evals/agent.evals.json`；不需要的点「不用处理」。
- 是否也保存打码后的问题，是业主要决定的事（review 稿的决定 6），这里没有做。

**Word / Excel 文档**

- 知识页的上传可以选 `.docx` / `.xlsx`（5 MB 以内）。服务器读出正文：Word 按标题分区块（「标题 1」「Title」→ `##`，「标题 2」以下 → `###`；表格变成「a | b | c」的行），Excel 每个工作表一个区块、每行一行。图片、批注、修订记录、页眉页脚、隐藏的工作表不读。
- 读出的正文和粘贴的正文走同一套检查：个人信息、区块、200 KB 上限、审批。
- 不用新的依赖（自己读 zip 和 XML），文件当作不可信的输入：解压后的总量、行数、列数都有上限。

### 2.8 回答的数字核对（2026-12-09 追加）

「模型」页的「回答的数字核对」：不发 / 加注（默认）/ 关。业务系统在 `agent.register(...)` 里传 `numberCheck: true`（AI 一侧装了 `@dsh-bridge/plugin-grounding`）时才显示。选的模式写进给 DSH 的 overlay（`- id: bridge-grounding-guard`，`config.mode`），和模型的设置一起用 `dsh --patch` 交给 DSH。变弱（不发 → 加注 → 关）算放宽规则：变更闸门打开时要另一位管理员批准；变严立即生效。回滚会连它一起恢复。

## 3. 存储（v0.1）

| 什么 | 存在哪里 |
|---|---|
| 设置（不含密钥） | 数据目录的 `agent-settings.json` |
| 保存的 key（只有设置了主密钥时） | 同一个文件里，加密存放（AES-256-GCM） |
| 上传的文档 | 数据目录的 `documents/<id>.md` + `documents/<id>.json`（元数据、状态） |
| **向量库** | **PostgreSQL + pgvector**（2026-11-16 决定，v0.2）：表 `agent_vectors`（模型、正文的 SHA-256、维度、向量；不存正文）。检索在 SQL 里做，**只在提问者能看的块里搜**（`WHERE digest = ANY(可见块)`）。连接：业务系统把自己的连接池传进来（`vectorDb`），或者设置 `AGENT_VECTOR_DB_URL`（连接串只放在环境变量里，不写进设置文件）。没有数据库时退回**文件型**（`vectors.json`，单进程） |
| 术语表 | 数据目录的 `glossary.json`（术语、含义、别称，谁在什么时候保存的） |
| 版本 | 数据目录的 `versions.json`（每个版本的设置和术语表的快照——含加密的 key，所以权限和设置文件一样；画面只拿到修改的项目和评测结果） |
| 评测记录 | 数据目录的 `evals.json`（检索评测的结果和 AI 回答评测的报告，各保留最近 20 份；回答只留 600 字） |
| 知识图谱 | 数据目录的 `knowledge-graph.json`（以「模型 + 块正文的 SHA-256」缓存每块的抽取结果，正文不变就不重新抽取） |

向量库是一个接口（`cache()` / `save()` / `search()`）：pgvector 和文件型两种实现。v0.2 是精确检索（不建 ANN 索引），几千个块没有问题；块数多了以后，固定维度时可以加 HNSW 索引（`packages/agent-settings/src/pgvector.mjs` 的注释里有 SQL）。

## 4. 接口（业务系统一侧，都只给人，管理员角色）

| 路由 | 用途 |
|---|---|
| `GET /agent-settings` | 设置画面 |
| `GET` / `PUT /api/agent/settings` | 读写设置（key 只能写；未知的键 400） |
| `POST /api/agent/settings/test` | 连接测试 `{ target: 'base' \| 'backup' \| 'embedding' }` |
| `GET /api/agent/models/health` | 模型的运行数字（最近 24 小时，只有数字和代码） |
| `POST /agent-gateway/v1/chat/completions` | 模型网关（给 DSH；只认自己的 bearer token，不是给人的接口） |
| `GET /api/agent/settings/dsh-overlay` | DSH 用的 overlay（YAML 文本） |
| `GET` / `POST /api/agent/documents` | 文档列表 / 上传 |
| `POST /api/agent/documents/:id/decision` | 网页上的审批（审批人角色，不能是上传的人） |
| `DELETE /api/agent/documents/:id` | 撤下 |
| `GET` / `PUT /api/agent/glossary` | 读写术语表（`{ terms: [{ term, meaning, synonyms }] }`；保存后换上新的检索服务；闸门打开时 202 = 待生效） |
| `GET /api/agent/versions` | 版本记录、待生效的版本和闸门的判断 |
| `POST /api/agent/versions/:id/apply` · `request-approval` · `decision` · `discard` · `rollback` | 生效（评测通过时）、请另一位管理员批准、批准 / 驳回（另一位管理员）、放弃、回到这个版本 |
| `GET /api/agent/evals`、`POST /api/agent/evals/knowledge/run`、`POST /api/agent/evals/reports` | 评测记录、现在跑一次检索评测、登记 AI 回答评测报告 |
| `POST /api/agent/feedback/:id/confirm` · `dismiss` | 确认回答反馈（返回评测题草稿）或标为不用处理 |
| `POST /agent-evals/v1/reports` | 评测运行器交报告（只认 `AGENT_EVALS_TOKEN`；没设这个变量时 404） |
| `POST /api/agent/knowledge/rebuild`、`GET /api/agent/knowledge/status` | 重建，以及最近一次的结果 |

AI（委托）不能调用其中任何一个：都是 `{ allow: ['user'] }`。例外是两个只认自己 token 的入口（模型网关、评测运行器交报告），它们也不接受人的会话和委托。

## 5. 业务系统要加的（以试点为例）

- `createAgentSettings({ dataDir, … })` 在 `createBridgeApp` 之前创建，用它的 `approvals` / `recipientsFor` 包住业务系统自己的钩子（文档的审批和报告由插件处理，其余交给原来的钩子）。
- `createBridgeApp` 之后调用 `agent.register(bridge, { baseDocuments, … })`：插件接管知识服务（按检索方式切换）和上面的路由。
- manifest：实体 `knowledge_document`、事件 `knowledge.updated`（带 `notify` 模板）、`web.routes` 加 `/agent-settings`。要模型的 SNS 报告，再加事件 `agent.model_alert` 和它的 6 个模板（照抄试点的 `bridge.manifest.yaml`）。

## 6. 以后的版本（候选）

- 正式的向量库适配器（pgvector 等）、增量更新
- 附件 / 扫描件 OCR 作为文档来源
- 直接修改 DSH 的模型设置（需要 DSH 或 framework 那边提供接口）
- 评测（evals）的界面：在画面上看每种检索方式的命中率
- playbook 的开关和委托设置、报告模板的编辑
