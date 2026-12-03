# table-bridge —— 一张表 + 一个配置文件 = 会自己开口的业务系统

[English](README.md) · [简体中文](README.zh-CN.md)

你手边有一张表——SQLite 或 PostgreSQL 里的 `requests (id, title, status, assignee, updated_at)`，或者一张飞书多维表格。
写一个小小的 YAML 文件，不写后端代码，table-bridge 就把这张表变成一个 **Biz AI 业务系统**（Bridge v1）：

- **会自己开口**——某一行的状态变成你指定的值时，该知道的人会在自己的聊天里收到消息；
- **在聊天里审批**——等待审批的状态会把 [同意] [驳回] 卡片发到审批人的聊天里（绝不发给申请人自己），结果**写回那一行**；
- **AI 按提问者的权限读**——只读你的规则允许他看的行（`assignee = :userId`），只读你列出的列；
- **AI 只起草，人来决定**——AI 可以提议改状态，由人接受；它永远不能替人审批。

Biz AI 面向 DeepSeek Harness（DSH）的插件都能直接用：`bridge-events`、`bridge-notify`、`bridge-approvals`、`bridge-tools`、
`bridge-reader`。配合 [`plugins/superagent-source`](../../plugins/superagent-source/README.zh-CN.md)，这张表的事件还能唤醒
DeepSeek 的 dsh-superagent。

```sh
pnpm install                                     # 在仓库根目录（Node 22.19+、pnpm 10）
pnpm --filter @dsh-bridge/table-bridge demo
```

demo 会建一个带 `requests` 表的 SQLite 文件，在上面启动 table-bridge，然后像你的应用那样（用自己的连接、普通 SQL）改一行：

```
3. Your app: update requests set status = 'pending_approval' where id = 2
   #1 request.pending_approval  {"recordId":"2","status":"pending_approval","previousStatus":"open","assigneeUserId":"…","requesterUserId":"…"}
   #2 approval.requested  {"approvalId":"…","subjectType":"request","subjectId":"2","requiredRole":"manager","expiresAt":"…"}
4. Morgan approves
   POST /api/approvals/…/decision → 200 approved
   your table now: {"id":2,"status":"approved"}  (written back by table-bridge)
   #3 approval.decided  {…"decision":"approve","status":"approved","channel":"web"…}
   #4 request.approved  {"recordId":"2","status":"approved","previousStatus":"pending_approval",…}
```

事件里只有 ID 和状态值——绝不带标题或这一行的其他文字。加 `--keep`（在本目录执行 `node demo/run.mjs --keep`，或在仓库根目录执行
`node packages/table-bridge/demo/run.mjs --keep`）会让它在 8787 端口继续运行，你可以用任何 SQLite 客户端改行，再看
`GET /bridge/v1/events`；`demo/try.mjs`（绑定码、加行、提案）就是对着这个运行中的演示用的。

## 用在你自己的表上

1. 把 [`examples/requests.table-bridge.yaml`](examples/requests.table-bridge.yaml) 复制到数据库旁边，命名为 `table-bridge.yaml`，
   改成你的表名、列名和状态值。
2. 设置两个密钥（各 24 个字符以上）——前者给 DSH 用，后者给你的 Web BFF 用。用 Node 生成即可（不需要 openssl）：

   ```sh
   # bash / zsh（macOS、Linux、WSL、Git Bash）
   export TABLE_BRIDGE_SERVICE_TOKEN=$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")
   export TABLE_BRIDGE_BFF_SECRET=$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")
   ```

   ```powershell
   # Windows PowerShell
   $env:TABLE_BRIDGE_SERVICE_TOKEN = node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   $env:TABLE_BRIDGE_BFF_SECRET = node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   ```

3. 添加人员（密码来自环境变量，绝不写在命令参数里）。`--ref` 是表里“人”的那几列怎么称呼这个人（默认是登录 ID）：

   ```sh
   TABLE_BRIDGE_USER_PASSWORD=… node packages/table-bridge/bin/table-bridge.mjs user add --config table-bridge.yaml --login morgan --role manager
   ```

4. 检查，然后启动：

   ```sh
   node packages/table-bridge/bin/table-bridge.mjs check --config table-bridge.yaml      # 检查配置和生成的 manifest
   node packages/table-bridge/bin/table-bridge.mjs --config table-bridge.yaml            # HTTP + 轮询
   ```

第一次启动时表里已有的行是基线：此后每次状态变化都会被比对，规则里写了的就变成事件。你的应用照旧写这张表，什么都不用改。

## 配置

| 键 | 含义 |
|---|---|
| `system` | manifest 的 `id`、`name`、`locale`、`timezone`（默认从表名推出） |
| `database` | `kind: sqlite` + `file`（不存在就创建），或 `kind: postgres` + `url: ${DATABASE_URL}`。Bridge 的状态存在这里（`bridge_*` 和 `table_bridge_*` 表）；SQL 表本身也在这里 |
| `table` | `name`、`primaryKey`（+ `keyType: integer \| text`）、`statuses`（状态列的所有取值）、`columns.status` / `assignee` / `requester` / `updatedAt`、`label`、`entity`（事件前缀，默认是表名的单数）、`link`（带 `{id}` 的 Web 路径或 https URL，默认 `/api/records/{id}`） |
| `read.columns` | AI 唯一能读的列；`read.pii`：这些列里最高的个人信息等级（`none`、`personal` 等） |
| `access.<role>` | 每个角色（`admin`、`manager`、`staff`）能看哪些行：`all`、`none`、`"assignee = :userId"`（可用 `and`、`col = 'value'`、`col = 42`）、`{ 列名: ':userId' }`，或它们的列表（满足任一即可） |
| `events[]` | `when: { status, from? }` → 事件 `<entity>.<status>`（或自定 `type`）；`notify`：`assignee`、`requester`、`{ roles: [manager] }` 或它们的列表；`message` / `action`（只有整数主键才能用 `{recordNumber}`）。不写 `notify` 的事件只进事件流 |
| `approval` | `when: { status }` 等待 `roles`（admin / manager）审批；`approve: { status }` 和 `reject: { status }` 写回那一行；`ttlDays`（14） |
| `proposals` | AI 可以提议的 `statuses`（永远不包括审批结果）以及哪些 `roles` 的 AI 可以提议；`notes: false` 关闭 `agent_note`（dsh-superagent 经 superagent-source 留下的备注） |
| `poll.intervalMs` | 比对这张表的间隔（2000） |
| `users[]` | 启动时若不存在就创建的人员：`loginId`、`password: ${…}`、`role`、`displayName`、`ref` |
| `server` | `port`、`host`、`serviceToken: ${…}`、`bffSecret: ${…}` |

`${NAME}` 会替换成环境变量 NAME 的值；没设置就报错，绝不会悄悄变成空字符串。配置文件里的所有问题会在启动时一次性列出。

## 它提供什么

| | |
|---|---|
| Bridge v1 | `/bridge/v1` 的全部接口（`@dsh-bridge/server-kit`）：manifest、身份与绑定码、委托、事件、通知、审批卡片、提案、报表、PII 检查 |
| `GET /api/records?status&limit`、`GET /api/records/{recordId}` | AI 的读工具（manifest 的 `tools`），按提问者的行级规则过滤，只返回 `read.columns`；别人的行一律“不存在” |
| `POST /bridge/v1/proposals`，kind `<entity>_status` | AI 提议 `{ recordId, status }`；审核人（admin / manager）接受后才写进那一行 |
| `GET /bridge/v1/proposals?status=pending_review`、`POST /bridge/v1/proposals/{id}/accept` · `/reject` | 审核人（已登录）查看并处理提案——放在你自己的画面里，或在演示中用 `demo/try.mjs proposals` / `accept <id>` / `reject <id>` |
| `GET /api/approvals`、`POST /api/approvals/{id}/decision` | 审批人在 Web 上决定（与聊天卡片同一条规则） |
| `POST /api/auth/login`、`/logout`、`GET /api/me` | 人员自己的登录（cookie 或 bearer） |
| `GET / POST /api/admin/users`、`PATCH /api/admin/users/{id}` | 人员名册（管理员）；停用某人会立刻终止他的会话和委托 |

生成的 manifest（`table-bridge manifest`）声明三个角色（`admin`、`manager`、`staff`）、一个实体、每条 `events[]` 规则一个事件
（payload：`recordId`、`status`、`previousStatus`、`assigneeUserId`、`requesterUserId`）、审批事件、读 / 提议工具，以及按状态统计
行数的日报。

## 接上 AI

像其他 Bridge v1 系统一样，登记到 DSH 的应用注册表。注册表就是 DSH **产品 profile 的 `cordis.patch.yml`** 里的 `bridge-apps` 条目
（`@dsh-bridge/dsh-core`；这个 profile 是 [`profile/template/`](../../profile/README.md) 的副本，由 `profile/scripts/install.mjs` 装进隔离的 DSH home）：

```yaml
- id: bridge-apps
  name: '@dsh-bridge/dsh-core'
  config:
    applications:
      - id: requests                       # = system.id
        name: Requests                     # = system.name
        namespace: request                 # = 表的 entity：table-bridge 的工具名是 request_list、request_get …
        default: true
        paths: v1
        apiUrl: http://127.0.0.1:8787
        serviceTokenEnv: TABLE_BRIDGE_SERVICE_TOKEN   # 与 table-bridge 启动时相同的值；这里绝不写 token 本身
        manifestUrl: /bridge/v1/manifest
        generateTools: true                # 读工具由 manifest 生成
        bots: []
```

这个示例的现成 profile 在 [`dsh-profile/`](dsh-profile)（就是填好了上面条目的模板；用
`node profile/scripts/check.mjs packages/table-bridge/dsh-profile/cordis.patch.yml` 检查）。从安装 DSH 到聊天里收到第一条消息的完整步骤：
[docs/QUICKSTART_DSH.zh-CN.md](../../docs/QUICKSTART_DSH.zh-CN.md)——在仓库根目录执行 `pnpm try:chat`，会同时启动这个示例和 DSH。

读工具（`request_list`、`request_get`）会自动生成，提议工具（`request_propose_status` → 提案种类 `request_status`）也会：现成的 profile
在 `bridge-tools` 里打开了 `generateProposals: true`（[plugins/tools](../../plugins/tools/README.zh-CN.md)）。
在聊天里说「提议把 3 号申请改成完成」，就会生成一条提案，由审核人（admin / manager）用上面两个接口采纳或驳回
（table-bridge 没有网页：在你自己的应用里放个按钮调用它们；演示中执行 `node packages/table-bridge/demo/try.mjs proposals`，再
`accept <id>`）。采纳后才会改那一行；AI 自己从不改数据。

要接 dsh-superagent，就把同一个系统加到 [`plugins/superagent-source`](../../plugins/superagent-source/README.zh-CN.md)（`applications`
或上面的注册表）：Source 读取 `GET /bridge/v1/events`（内部的审批事件会被过滤），agent 的回复以 `agent_note` 提案写回，由 manager
标记已读或驳回。

## 各后端：验证了什么，没验证什么

| 后端 | 已验证 | 未验证 |
|---|---|---|
| SQLite（`node:sqlite`，一个文件） | `@dsh-bridge/protocol` 的 conformance 套件 52 / 52；行为测试；`npm run demo` | — |
| PostgreSQL（`pg`） | conformance 套件在 PostgreSQL 16 上 52 / 52（`FW_TEST_DATABASE_URL`） | 其他版本 |
| 飞书 / Lark 多维表格 | conformance 套件 52 / 52 和行为测试，**但都是对着飞书开放 API 的 fake 跑的**（`test/fake-feishu.mjs`：tenant access token、`records/search`、读取和更新单条记录，按公开文档描述的形状实现） | **真实的飞书 / Lark 租户**：权限、频率限制、文本 / 单选 / 人员以外的字段类型、token 的真实过期 |

多维表格的配置见 [`examples/bitable.table-bridge.yaml`](examples/bitable.table-bridge.yaml)：在你的租户里建一个自建应用，开通多维表格
权限并添加到该多维表格；`appId` / `appSecret` / `appToken` / `tableId` 都从环境变量读取。主键是记录 ID（`rec…`），字段名就是列名
（`状态`、`负责人` 等）；人员字段代表其人员的 `open_id`，所以每个用户要设 `ref: ou_…`。Bridge 的状态仍放在本地 SQLite 文件里。

## 限制

- **轮询。** 每一轮都读出所有行的（主键、状态、人员、更新时间）并与上一轮比对，适合几万行以内的表。两轮之间状态改了又改回去，
  是看不到的。
- **主键。** 10 位以上的纯数字主键（如雪花 ID）在事件防护看来像电话号码：这些行不会产生事件（只记一次日志，不含值）。请用更短的主键。
- **SQLite**：一个文件只跑一个 table-bridge 进程（你的应用可以同时写同一个文件，WAL 模式）。
- **多维表格**没有条件更新：审批时先读这一行、确认它仍在等待，再写入。每一轮都通过开放 API 读整张表（注意频率限制：示例里是
  `poll.intervalMs: 5000`）。
- 只有三个角色（`admin`、`manager`、`staff`）；人员存在 table-bridge 自己的名册（`table_bridge_user`）里，而不是你的用户表。

## 测试

```sh
pnpm --filter @dsh-bridge/table-bridge test
FW_TEST_DATABASE_URL=postgres://<user>:<password>@<host>:5432/<db> pnpm --filter @dsh-bridge/table-bridge test   # 加上 PostgreSQL
```

`conformance-sqlite` / `conformance-postgres` / `conformance-bitable`（每个后端跑完整的 Bridge v1 套件；PostgreSQL 用临时数据库
`tb_conformance_test`，未设置 `FW_TEST_DATABASE_URL` 时跳过），`app`（基线、事件不含行文字、审批写回、审批撤回、行级规则、提案、
报表、不安全的主键、token 刷新、配置错误），`demo`（`npm run demo` 端到端）。
