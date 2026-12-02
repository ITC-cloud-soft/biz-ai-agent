# @dsh-bridge/telemetry

[English](README.md) · [日本語](README.ja.md) · **简体中文**

运行在 Biz AI 上的业务系统的日志格式（`docs/RSI_SELF_IMPROVING_SYSTEM.md` §5.1）。没有依赖，除了通过你传入的 `write` 函数之外不做任何 I/O。

| 部件 | 作用 |
|---|---|
| `createLogger({ app, service, version, env, level, write })` | 每个事件写一行 JSON：`ts level app service version env kind trace_id span_id request_id tenant_id actor event msg http err attrs pii`。默认脱敏，且从不抛出异常。`child(bindings)` 接受对象或函数，函数在写入该行时才读取。`security(event, fields)` 写一行 `kind: security`，保留原始 `ip` 并标记 `pii: restricted`。`console()` 是给旧式 `log.error('[x] text', error)` 调用用的适配器。 |
| `mask` | 分两层脱敏。第一层替换敏感键（`name`、`email`、`phone`、`note`、`body`、`password`、`token`、`account_number`、`insured_number`、`my_number` …）的值。第二层按值的形态替换：电子邮件、电话号码、7 位及以上的连续数字、JWT、bearer 令牌和 `?token=`。`maskMessage` 还会去掉引号中的值，包括 PostgreSQL 的 `Key (col)=(value)`。修改这些列表属于 A2 类：由人来决定。 |
| `trace` | 实现 W3C traceparent 的传入与传出。UUID 形式的 `x-request-id`（Caddy 的 `{http.request.uuid}`）会成为 trace id。`runWithTrace` / `currentTrace` 使用 AsyncLocalStorage，因此请求期间写入的 outbox 行、ai_event 或审计行都能记录其 trace。`traceFromStored` 在 worker 中延续该 trace。 |
| `fingerprint` | `errorFields(err, { service, route })` 返回 `{ kind, code, constraint, table, message (masked), frames, fingerprint }`。同一原因得到同一个 16 位十六进制 fingerprint。从不复制 pg 的 `detail` / `where` / 参数。 |
| `http` | `instrumentRequest(req, res, { logger, trustForwarded, skip, stats })` 从传入请求读取 trace，并在响应上设置 `x-request-id`。响应结束时写一行 `kind: access`：处理程序设置的路由模板（从不写原始路径）、状态码、耗时、IP 哈希和 IP 的 /24。404 和健康检查只计数。 |

调用方的规则：

- ID、数量、代码和耗时放进 `attrs`。绝不放姓名或自由文本。
- `msg` 保持简短且固定。值放进 `attrs`。
- 事件命名为 `domain.action[.result]`，例如 `http.request`、`auth.login.failed`、`outbox.event.gave_up`。

它的首个用户是一个正在生产环境中运行的业务系统。
