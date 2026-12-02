# @dsh-bridge/gateway

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

An authentication gateway built into the business web app's BFF, so that DSH's settings screens can be shown safely under the business web app's `/dsh/*`.
ESM, Node built-in modules only. For the overall architecture see `docs/ARCHITECTURE.md`.

```js
import { createDshGateway, gatewayOptionsFromEnv } from '@dsh-bridge/gateway'

const env = gatewayOptionsFromEnv(process.env)          // null = not configured (/dsh answers 503)
const gateway = env && createDshGateway({
  target: env.target,                                   // DSH_URL (default http://127.0.0.1:3180)
  mountPath: env.mountPath,                             // DSH_MOUNT_PATH (default /dsh)
  publicPaths: env.publicPaths,                         // exact-match paths in DSH_PUBLIC_HOOK_PATHS
  publicPrefixes: env.publicPrefixes,                   // '/wecom-app-callback/*' in DSH_PUBLIC_HOOK_PATHS
  launchToken: env.launchToken,                         // DSH_LAUNCH_LOG / DSH_SUPERVISE=1 / DSH_LAUNCH_TOKEN
  getSessionUser: async (req) => /* call the business API's login check (e.g. GET /api/auth/me) with req's cookie */ null,
  isAllowed: (u) => u?.role === 'admin',
  rpcAllowlist: [/* see below */],
})

http.createServer(async (req, res) => {
  if (gateway && await gateway.handleRequest(req, res)) return   // ← call this BEFORE proxying /api/* to the business API
  // ... static files / business API proxy
}).on('upgrade', async (req, socket, head) => {
  if (gateway && await gateway.handleUpgrade(req, socket, head)) return
  socket.destroy()
})
```

- `/dsh` → 308 `/dsh/`. `getSessionUser` returns null → 401; `isAllowed` returns false → 403 (JSON). A cross-site / other-origin `Origin` → 403.
- The launch token → cookie exchange happens on the server. DSH's cookie is kept only in an in-memory jar and never reaches the browser (`Set-Cookie` is absorbed). The browser's
  cookies, `Authorization`, `x-service-token`, `x-bff-secret`, `x-delegation-token` and `x-bridge-actor` (legacy name `x-care-actor`) are not forwarded to DSH
  (`DEFAULT_STRIP_REQUEST_HEADERS`; add business-specific headers with `stripRequestHeaders`).
- When DSH answers 401 (restart, expiry), the gateway re-exchanges automatically and resends GET/HEAD/upgrade once.
- Responses get `X-Frame-Options: SAMEORIGIN` and `Content-Security-Policy: frame-ancestors 'self'` (overriding the upstream's framing policy).
- `rootPaths` (default `DEFAULT_ROOT_PATHS`): routes of plugins that ignore the mount and call absolute URLs (dsh-proactive, dsh-auto-tasks) are relayed with the same authorization.

Tests: `node --test --test-isolation=none test/*.test.mjs` (`pnpm test:gateway` from the repo root). Trial server: `examples/trial-server.mjs` (:3190, a fixed fake admin).

## Environment variables (`gatewayOptionsFromEnv` / `launchTokenFromEnv` / `readEnv`)

The gateway itself (`createDshGateway`) does not read environment variables. How they are read is collected here so that BFFs can use the same names.

| Name | Meaning | Legacy name (read only when the new name is empty) |
|---|---|---|
| `DSH_URL` | DSH listener (default `http://127.0.0.1:3180`) | |
| `DSH_MOUNT_PATH` | Mount point inside the BFF (default `/dsh`) | |
| `DSH_LAUNCH_LOG` | File with DSH's startup log (`dsh web: ...?token=`) → `fromFile` | |
| `DSH_SUPERVISE=1` | The BFF starts DSH as a child process → `supervise` (`DSH_HOME` required; a personal `~/.dsh` is never used) | |
| `DSH_HOME` / `DSH_PROFILE` / `DSH_BIN` | Home, product profile name (default `bridge`) and CLI location of the supervised DSH | |
| `DSH_PUBLIC_URL` / `PUBLIC_ORIGIN` | `--public-url` of the supervised DSH (default `<PUBLIC_ORIGIN>/dsh/`; `PUBLIC_ORIGIN` defaults to `http://127.0.0.1:3010`) | |
| `DSH_LAUNCH_TOKEN` | Launch token value (or a URL with `?token=`) → `fromEnv` | |
| `DSH_PUBLIC_HOOK_PATHS` | Comma-separated public webhooks (`/dsh-hooks/line,/dsh-hooks/teams,/wecom-app-callback/*`) | |
| `DSH_WECOM_APP_CALLBACK_URL` | Target of `/wecom-app-callback/*` (default: port 30987 on `DSH_URL`'s host) | |
| `BRIDGE_API_URL` | The business API the BFF fronts (also passed to the supervised DSH as `BRIDGE_API_URL`) | `CARE_API_URL` |
| `BRIDGE_BFF_SECRET` | BFF-only secret shared with the business API (`x-bff-secret`) | `CARE_BFF_SECRET` |
| `BRIDGE_DSH_WORKSPACE` | Working directory of the supervised DSH (default `<DSH_HOME>/workspace`) | `CARE_DSH_WORKSPACE` |

The legacy names keep compatibility with the BFF of the first production user (`ENV_ALIASES`). If the supervised DSH's environment needs a legacy name, add it with
`launchTokenFromEnv(env, { childEnv: { CARE_API_URL: ... } })`. Launch token precedence is `DSH_LAUNCH_LOG` → `DSH_SUPERVISE=1` →
`DSH_LAUNCH_TOKEN`. If none is set and there is no `DSH_URL` either, `gatewayOptionsFromEnv` returns `null` (the BFF answers `/dsh` with 503 `dsh_gateway_not_configured`).

## Public webhook paths (`publicPaths` / `publicPrefixes`)

```js
createDshGateway({
  // ...
  ...splitPublicHooks(process.env.DSH_PUBLIC_HOOK_PATHS, { dshUrl: process.env.DSH_URL }), // e.g. '/dsh-hooks/line,/dsh-hooks/teams'
})
```

- **Only POST** to an **exact-match** path name is forwarded to DSH without BFF authentication (the path stays directly under the origin; paths under the mount cannot be listed). Other methods on the same path get 405; near paths such as `/dsh-hooks/line/` or `/dsh-hooks/line/x` are not covered (they fall through to the BFF).
- Browser cookies, actor headers, `x-service-token` and `forwarded`-type headers are dropped, and **DSH's cookie is not injected** (no launch token exchange happens either). `Authorization` (Teams' Bot Framework JWT) and `X-Line-Signature` are passed through as-is. The upstream's `Set-Cookie` is not returned.
- `publicPrefixes`: the callback of a WeCom (企业微信) self-built app, `/wecom-app-callback/<botId>/<secret>` (a separate dsh-im listener, default port 30987). Below the prefix only 1–4 simple segments are allowed; path and query are kept as-is (WeCom signs them); the default methods are GET (URL verification) + POST.
- Signatures are verified on the DSH side (dsh-im's `/dsh-hooks/line` = HMAC-SHA256, `/dsh-hooks/teams` = Bot Framework JWT, wecom-app = msg_signature). If unset, the list is empty (nothing is public).

## Server-side RPC (`gateway.rpc`, allowlist required)

When a non-admin user uses dsh-im's admin RPC from their own screen (e.g. connecting their own WeChat by QR code under "IM linking"), the BFF calls this on the server instead of letting the browser through to `/dsh/*`.

```js
const gateway = createDshGateway({
  // ...
  rpcAllowlist: [
    { channel: '/weixin', methods: ['provision.begin', 'provision.poll', 'provision.verify', 'provision.cancel', 'bot.delete'] },
    // A plugin other than dsh-im: the business web app's AI assistant (@dsh-bridge/plugin-assistant; POST /api/bridge-assistant/assistant, method bridge-assistant/assistant)
    { plugin: 'bridge-assistant', channel: '/assistant', methods: ['agents.list', 'conversation.get', 'message.send', 'message.cancel', 'conversation.reset'] },
  ],
})
const result = await gateway.rpc('/weixin', 'provision.begin', {}, { signal })
const answer = await gateway.rpc('/assistant', 'message.send', { ticket, agent: 'business-assistant', text }, { plugin: 'bridge-assistant' })
// ticket = POST /bridge/v1/assistant/tickets of the business system for the employee's own web session (BFF only).
// Errors of the assistant: ticket-invalid / api-unavailable (the business API is unreachable) / rate-limited / agent-busy / text-too-long / ... (plugin-assistant README)
// displayName of each agent in agents.list = the AI employee's name (the panel's heading). harness-unavailable = DSH's Harness (typertGateway) is unreachable
// → { ok: true, value } | { ok: false, error: { code, message } } (DSH-IM's result is returned as-is)
```

- Sends `{ type: 'client-request', rpcId, method, payload: { method, payload } }` to `POST {target}/api/dsh-im{channel}` (`/api/<plugin><channel>` when `plugin` is given) and returns only the `result` of the `server-response`. The gateway injects the owner cookie; neither return values nor exceptions contain cookies. If DSH answers 401 (restart, expiry), the launch token is re-exchanged and the request is resent once.
- **Anything outside the allowlist is refused without being sent to DSH** (`error.code === 'rpc_not_allowed'`). The default is empty = everything refused. Other failures are `dsh_rpc_failed` (with `status`) / `dsh_rpc_timeout`.
- WeChat method names (`WEIXIN_ENDPOINTS` in `vendor/dsh-im/plugin-src/host/channels/weixin/rpc.mjs`): create QR `provision.begin` `{}` (or `{ locale: 'zh-CN' }`), check status `provision.poll` `{ attemptId }`, enter verification code `provision.verify` `{ attemptId, verifyCode }` (4–8 digits; only when asked), cancel `provision.cancel` `{ attemptId }`, delete bot `bot.delete` `{ botId, confirm: true }`.
- **Checking ownership is the BFF's job**: the gateway does not know whose bot it is. Before calling `bot.delete`, confirm in the BFF (the business API's link records) that `botId` is that user's own connection.

## AI assistant attachments (`prepareAssistantAttachments`, `@dsh-bridge/gateway/assistant-attachments`)

The BFF building block for when the business web app's panel sends `attachments: [{ name, mediaType, data (base64) }]` to `POST /api/assistant/messages` (docs/ASSISTANT_ATTACHMENTS.md).
A pure function with no dependencies; it never touches the network (the BFF passes the call to the business system as `callPrepare`).

```js
import { prepareAssistantAttachments, DEFAULT_ATTACHMENT_PROMPT } from '@dsh-bridge/gateway'
const r = await prepareAssistantAttachments({
  files: body.attachments,                    // the browser's [{ name, mediaType, data }]
  settings,                                   // optional: { enabled, types } from GET /bridge/v1/assistant/attachment-settings
  imagesSupported: agent.capabilities?.images, // optional: false refuses images (null = unknown → let through)
  limits,                                     // optional: { maxFiles, maxFileBytes, maxTotalBytes } (can only be lowered)
  // POST /bridge/v1/assistant/attachments/prepare with the employee's cookie and x-bff-secret (images without data, documents with data)
  callPrepare: (body) => callBusiness('POST', '/bridge/v1/assistant/attachments/prepare', body, { cookie, bffSecret }),
})
if (!r.ok) return send(r.status, { ok: false, error: r.error, details: r.details })   // 403 / 422 / 502
await gateway.rpc('/assistant', 'message.send', { ticket, agent, text, attachments: r.attachments }, { plugin: 'bridge-assistant' })
```

- Checked first: count (5), 10 MB per file, 20 MB in total (after decoding), names, base64, extension matching the leading bytes, the types allowed in the settings, and whether the model supports images.
  The business system checks the same things again (deep inspection, such as document contents or Office files with macros, happens there).
- Returns `{ ok: true, attachments, summary: { count, types, totalBytes }, labels: [{ name, kind }] }`. `attachments` is in message.send's shape
  (image `{ kind:'image', mediaType, data, name }`, document `{ kind:'document', name, kind2, text, truncated, pageImages? }`). Failures are `{ ok: false, error, status, details? }`
  (`attachmentErrorStatus`: `attachments_not_allowed` 403, `attachment_prepare_failed` (business system unreachable) 502, everything else 422).
- File names and contents are never logged (`summary` has only counts, types and sizes). If the text is empty, `DEFAULT_ATTACHMENT_PROMPT` is used (bridge-assistant uses the same text).
  For English or Chinese business systems use `attachmentPromptFor(manifest.system.locale)` (ja / en / zh in `ATTACHMENT_PROMPTS`; any other language gets en,
  and no locale gets ja). Even if message.send receives an empty text, bridge-assistant inserts the same text in that application's language.
- Scanned PDFs (OCR): the document's `pageImages` returned by the business system (JPEG pages, up to `MAX_SCANNED_PAGES` = 10, only well-formed ones) are attached to the document attachment.
  `labels` gets `scannedPages` (the page count). When `imagesSupported === false`, the result is `images_not_supported` (`details.reason: 'scanned_pdf'`).

## supervise (running DSH as a child process of the BFF)

`supervise({ command, args, env, cwd })` starts DSH, reads the launch token from stdout and restarts DSH on an unexpected exit (the interval doubles each time, up to 30 seconds).
Lines passed to the log have the token masked (`redactToken`). `resolveDshBin()` looks for `@deepseek-ai/dsh/lib/bin.js` in the order `DSH_BIN` → `pnpm root -g` → `npm root -g`
(Windows `.cmd` files are not started through a shell: killing the shell would leave DSH itself running).
