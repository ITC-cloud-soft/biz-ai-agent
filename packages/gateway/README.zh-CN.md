# @dsh-bridge/gateway

[English](README.md) · [日本語](README.ja.md) · **简体中文**

嵌入业务 Web 的 BFF 的认证网关，用于在业务 Web 的 `/dsh/*` 下安全地显示 DSH 的设置画面。
ESM，只使用 Node 内置模块。整体架构见 `docs/ARCHITECTURE.md`。

```js
import { createDshGateway, gatewayOptionsFromEnv } from '@dsh-bridge/gateway'

const env = gatewayOptionsFromEnv(process.env)          // null = 未配置（/dsh 返回 503）
const gateway = env && createDshGateway({
  target: env.target,                                   // DSH_URL（默认 http://127.0.0.1:3180）
  mountPath: env.mountPath,                             // DSH_MOUNT_PATH（默认 /dsh）
  publicPaths: env.publicPaths,                         // DSH_PUBLIC_HOOK_PATHS 中的完全匹配路径
  publicPrefixes: env.publicPrefixes,                   // DSH_PUBLIC_HOOK_PATHS 中的 '/wecom-app-callback/*'
  launchToken: env.launchToken,                         // DSH_LAUNCH_LOG / DSH_SUPERVISE=1 / DSH_LAUNCH_TOKEN
  getSessionUser: async (req) => /* 用 req 的 cookie 调用业务 API 的登录确认（例如 GET /api/auth/me） */ null,
  isAllowed: (u) => u?.role === 'admin',
  rpcAllowlist: [/* 见下文 */],
})

http.createServer(async (req, res) => {
  if (gateway && await gateway.handleRequest(req, res)) return   // ← 必须在把 /api/* 转给业务 API「之前」调用
  // ... 静态文件 / 业务 API 代理
}).on('upgrade', async (req, socket, head) => {
  if (gateway && await gateway.handleUpgrade(req, socket, head)) return
  socket.destroy()
})
```

- `/dsh` → 308 `/dsh/`。`getSessionUser` 返回 null → 401，`isAllowed` 返回 false → 403（JSON）。跨站 / 其他源的 `Origin` → 403。
- launch token 换 cookie 在服务器端完成。DSH 的 cookie 只保存在内存 jar 中，不会发给浏览器（`Set-Cookie` 被吸收）。浏览器的
  cookie、`Authorization`、`x-service-token`、`x-bff-secret`、`x-delegation-token`、`x-bridge-actor`（旧名 `x-care-actor`）不会转发给 DSH
  （`DEFAULT_STRIP_REQUEST_HEADERS`；业务特有的请求头用 `stripRequestHeaders` 追加）。
- DSH 返回 401（重启、过期）时自动重新交换，GET/HEAD/upgrade 只重发一次。
- 响应会加上 `X-Frame-Options: SAMEORIGIN` 和 `Content-Security-Policy: frame-ancestors 'self'`（覆盖上游的框架嵌入策略）。
- `rootPaths`（默认 `DEFAULT_ROOT_PATHS`）：忽略挂载点、直接访问绝对 URL 的插件（dsh-proactive、dsh-auto-tasks）的路径，也以同样的授权中转。

测试：`node --test --test-isolation=none test/*.test.mjs`（在仓库根目录为 `pnpm test:gateway`）。试验服务器：`examples/trial-server.mjs`（:3190，固定的假 admin）。

## 环境变量（`gatewayOptionsFromEnv` / `launchTokenFromEnv` / `readEnv`）

网关本体（`createDshGateway`）不读取环境变量。读取方式集中在这里，方便 BFF 使用相同的变量名。

| 名称 | 含义 | 旧名（仅在新名为空时读取） |
|---|---|---|
| `DSH_URL` | DSH 的 listener（默认 `http://127.0.0.1:3180`） | |
| `DSH_MOUNT_PATH` | BFF 内的挂载点（默认 `/dsh`） | |
| `DSH_LAUNCH_LOG` | DSH 启动日志（`dsh web: ...?token=`）的文件 → `fromFile` | |
| `DSH_SUPERVISE=1` | 由 BFF 以子进程方式启动 DSH → `supervise`（必须设置 `DSH_HOME`；不使用个人的 `~/.dsh`） | |
| `DSH_HOME` / `DSH_PROFILE` / `DSH_BIN` | 被 supervise 的 DSH 的主目录、产品 profile 名（默认 `bridge`）、CLI 位置 | |
| `DSH_PUBLIC_URL` / `PUBLIC_ORIGIN` | 被 supervise 的 DSH 的 `--public-url`（默认 `<PUBLIC_ORIGIN>/dsh/`，`PUBLIC_ORIGIN` 默认 `http://127.0.0.1:3010`） | |
| `DSH_LAUNCH_TOKEN` | launch token 的值（或带 `?token=` 的 URL）→ `fromEnv` | |
| `DSH_PUBLIC_HOOK_PATHS` | 逗号分隔的公开 webhook（`/dsh-hooks/line,/dsh-hooks/teams,/wecom-app-callback/*`） | |
| `DSH_WECOM_APP_CALLBACK_URL` | `/wecom-app-callback/*` 的转发目标（默认为 `DSH_URL` 主机的 30987 端口） | |
| `BRIDGE_API_URL` | BFF 所代理的业务 API（也以 `BRIDGE_API_URL` 传给被 supervise 的 DSH） | `CARE_API_URL` |
| `BRIDGE_BFF_SECRET` | 与业务 API 共享的 BFF 专用密钥（`x-bff-secret`） | `CARE_BFF_SECRET` |
| `BRIDGE_DSH_WORKSPACE` | 被 supervise 的 DSH 的工作目录（默认 `<DSH_HOME>/workspace`） | `CARE_DSH_WORKSPACE` |

旧名是为了兼容首个生产用户的 BFF（`ENV_ALIASES`）。如果被 supervise 的 DSH 的环境需要旧名，用
`launchTokenFromEnv(env, { childEnv: { CARE_API_URL: ... } })` 追加。launch token 的优先顺序为 `DSH_LAUNCH_LOG` → `DSH_SUPERVISE=1` →
`DSH_LAUNCH_TOKEN`。三者都没有且也没有 `DSH_URL` 时，`gatewayOptionsFromEnv` 返回 `null`（BFF 对 `/dsh` 返回 503 `dsh_gateway_not_configured`）。

## 公开 webhook 路径（`publicPaths` / `publicPrefixes`）

```js
createDshGateway({
  // ...
  ...splitPublicHooks(process.env.DSH_PUBLIC_HOOK_PATHS, { dshUrl: process.env.DSH_URL }), // 例：'/dsh-hooks/line,/dsh-hooks/teams'
})
```

- 只有对**完全匹配**路径名的 **POST** 会不经 BFF 认证转发给 DSH（路径保持在源的根下；不能指定挂载点下的路径）。同一路径的其他方法返回 405；`/dsh-hooks/line/`、`/dsh-hooks/line/x` 这类相近路径不在范围内（落到 BFF）。
- 丢弃浏览器的 cookie、actor 请求头、`x-service-token` 和 `forwarded` 类请求头，**不注入 DSH 的 cookie**（也不会发生 launch token 交换）。`Authorization`（Teams 的 Bot Framework JWT）和 `X-Line-Signature` 原样传递。上游的 `Set-Cookie` 不返回。
- `publicPrefixes`：企业微信（WeCom）自建应用的回调 `/wecom-app-callback/<botId>/<secret>`（dsh-im 的独立 listener，默认端口 30987）。前缀之下只允许 1～4 个简单路径段，路径和 query 原样保留（由企业微信签名），默认方法为 GET（URL 验证）+ POST。
- 签名验证在 DSH 侧进行（dsh-im 的 `/dsh-hooks/line` = HMAC-SHA256，`/dsh-hooks/teams` = Bot Framework JWT，wecom-app = msg_signature）。未指定时为空（不公开任何路径）。

## 服务器端 RPC（`gateway.rpc`，必须配置许可列表）

非 admin 用户在自己的画面上（例如在“IM 关联”中扫码连接自己的微信）使用 dsh-im 的管理 RPC 时，BFF 不让浏览器访问 `/dsh/*`，而是在服务器端调用它。

```js
const gateway = createDshGateway({
  // ...
  rpcAllowlist: [
    { channel: '/weixin', methods: ['provision.begin', 'provision.poll', 'provision.verify', 'provision.cancel', 'bot.delete'] },
    // dsh-im 以外的插件：业务 Web 的 AI 助手（@dsh-bridge/plugin-assistant。POST /api/bridge-assistant/assistant，method bridge-assistant/assistant）
    { plugin: 'bridge-assistant', channel: '/assistant', methods: ['agents.list', 'conversation.get', 'message.send', 'message.cancel', 'conversation.reset'] },
  ],
})
const result = await gateway.rpc('/weixin', 'provision.begin', {}, { signal })
const answer = await gateway.rpc('/assistant', 'message.send', { ticket, agent: 'business-assistant', text }, { plugin: 'bridge-assistant' })
// ticket = 业务系统的 POST /bridge/v1/assistant/tickets，针对员工本人的 Web 会话签发（仅限 BFF）。
// 助手的错误：ticket-invalid / api-unavailable（连不上业务 API）/ rate-limited / agent-busy / text-too-long / ...（见 plugin-assistant README）
// agents.list 中每个 agent 的 displayName = AI 员工的称呼（面板标题）。harness-unavailable 表示连不上 DSH 的 Harness（typertGateway）
// → { ok: true, value } | { ok: false, error: { code, message } }（原样返回 DSH-IM 的 result）
```

- 向 `POST {target}/api/dsh-im{channel}`（指定 `plugin` 时为 `/api/<plugin><channel>`）发送 `{ type: 'client-request', rpcId, method, payload: { method, payload } }`，只返回 `server-response` 的 `result`。owner cookie 由网关注入，返回值和异常中都不含 cookie。DSH 返回 401（重启、过期）时，重新交换 launch token 并只重发一次。
- **许可列表之外的调用不发给 DSH，直接拒绝**（`error.code === 'rpc_not_allowed'`）。默认为空 = 全部拒绝。其他失败为 `dsh_rpc_failed`（带 `status`）/ `dsh_rpc_timeout`。
- 微信的 method 名（`vendor/dsh-im/plugin-src/host/channels/weixin/rpc.mjs` 的 `WEIXIN_ENDPOINTS`）：生成二维码 `provision.begin` `{}`（或 `{ locale: 'zh-CN' }`），查询状态 `provision.poll` `{ attemptId }`，输入验证码 `provision.verify` `{ attemptId, verifyCode }`（4～8 位；仅在被要求时），取消 `provision.cancel` `{ attemptId }`，删除机器人 `bot.delete` `{ botId, confirm: true }`。
- **确认归属是 BFF 的责任**：网关不知道“这是哪个用户的机器人”。调用 `bot.delete` 前，必须由 BFF（业务 API 的关联记录）确认 `botId` 是该用户本人的连接。

## AI 助手的附件（`prepareAssistantAttachments`，`@dsh-bridge/gateway/assistant-attachments`）

业务 Web 的面板向 `POST /api/assistant/messages` 发送 `attachments: [{ name, mediaType, data（base64） }]` 时 BFF 使用的部件（docs/ASSISTANT_ATTACHMENTS.md）。
无依赖的纯函数，不访问网络（对业务系统的调用由 BFF 作为 `callPrepare` 传入）。

```js
import { prepareAssistantAttachments, DEFAULT_ATTACHMENT_PROMPT } from '@dsh-bridge/gateway'
const r = await prepareAssistantAttachments({
  files: body.attachments,                    // 浏览器的 [{ name, mediaType, data }]
  settings,                                   // 可选：GET /bridge/v1/assistant/attachment-settings 的 { enabled, types }
  imagesSupported: agent.capabilities?.images, // 可选：false 时拒绝图片（null = 不确定 → 放行）
  limits,                                     // 可选：{ maxFiles, maxFileBytes, maxTotalBytes }（只能调小）
  // 带本人的 cookie 和 x-bff-secret 调用 POST /bridge/v1/assistant/attachments/prepare（图片不带 data，文档带 data）
  callPrepare: (body) => callBusiness('POST', '/bridge/v1/assistant/attachments/prepare', body, { cookie, bffSecret }),
})
if (!r.ok) return send(r.status, { ok: false, error: r.error, details: r.details })   // 403 / 422 / 502
await gateway.rpc('/assistant', 'message.send', { ticket, agent, text, attachments: r.attachments }, { plugin: 'bridge-assistant' })
```

- 预先检查：数量（5）、单个文件 10 MB、合计 20 MB（解码后）、文件名、base64、扩展名与文件头字节是否一致、设置中允许的类型、模型是否支持图片。
  业务系统会再检查一遍（文档内容、带宏的 Office 文件等深度检查在业务系统侧）。
- 返回值：`{ ok: true, attachments, summary: { count, types, totalBytes }, labels: [{ name, kind }] }`。`attachments` 为 message.send 的形状
  （图片 `{ kind:'image', mediaType, data, name }`，文档 `{ kind:'document', name, kind2, text, truncated, pageImages? }`）。失败为 `{ ok: false, error, status, details? }`
  （`attachmentErrorStatus`：`attachments_not_allowed` 403，连不上业务系统的 `attachment_prepare_failed` 502，其余 422）。
- 文件名和内容不写入日志（`summary` 只有数量、类型和大小）。文本为空时使用 `DEFAULT_ATTACHMENT_PROMPT`（bridge-assistant 也使用同一句）。
  英文、中文的业务系统用 `attachmentPromptFor(manifest.system.locale)`（`ATTACHMENT_PROMPTS` 中的 ja / en / zh；其他语言用 en，
  未设置时用 ja）。即使把空文本原样传给 message.send，bridge-assistant 也会以该应用的语言填入同一句。
- 扫描版 PDF（OCR）：业务系统返回的文档 `pageImages`（JPEG 页面，最多 `MAX_SCANNED_PAGES` = 10 页，只取格式正确的）会附在文档附件上一并传递。
  `labels` 中带 `scannedPages`（页数）。`imagesSupported === false` 时返回 `images_not_supported`（`details.reason: 'scanned_pdf'`）。

## supervise（让 DSH 作为 BFF 的子进程运行）

`supervise({ command, args, env, cwd })` 启动 DSH，从 stdout 读取 launch token，意外退出时自动重启（间隔逐次翻倍，最长 30 秒）。
输出到日志的行会隐去 token（`redactToken`）。`resolveDshBin()` 按 `DSH_BIN` → `pnpm root -g` → `npm root -g` 的顺序查找 `@deepseek-ai/dsh/lib/bin.js`
（Windows 的 `.cmd` 不经 shell 启动：因为杀掉 shell 后 DSH 本体会残留）。
