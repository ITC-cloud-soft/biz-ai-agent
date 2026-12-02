# @dsh-bridge/telemetry

[English](README.md) · **日本語** · [简体中文](README.zh-CN.md)

Biz AI の上で動く業務システムのログ形式（`docs/RSI_SELF_IMPROVING_SYSTEM.md` §5.1）。依存はなく、渡した `write` 関数を通す以外の I/O はしない。

| 部品 | 何をするか |
|---|---|
| `createLogger({ app, service, version, env, level, write })` | 1 つの出来事を 1 行の JSON で書く：`ts level app service version env kind trace_id span_id request_id tenant_id actor event msg http err attrs pii`。既定で伏せ字にし、例外を投げない。`child(bindings)` はオブジェクトか関数を受け取り、関数は行を書くときに読む。`security(event, fields)` は `kind: security` の行を書き、生の `ip` を残して `pii: restricted` を付ける。`console()` は旧来の `log.error('[x] text', error)` 呼び出し向けのアダプタ。 |
| `mask` | 2 層で伏せ字にする。1 層目は機微なキー（`name`、`email`、`phone`、`note`、`body`、`password`、`token`、`account_number`、`insured_number`、`my_number` …）の値を置き換える。2 層目は値の形で置き換える：メールアドレス、電話番号、7 桁以上の数字の並び、JWT、bearer トークン、`?token=`。`maskMessage` は引用符で囲まれた値も落とす（PostgreSQL の `Key (col)=(value)` を含む）。これらの一覧の変更はクラス A2：人が決める。 |
| `trace` | W3C traceparent の入出力を実装する。UUID の `x-request-id`（Caddy の `{http.request.uuid}`）は trace id になる。`runWithTrace` / `currentTrace` は AsyncLocalStorage を使うので、リクエスト中に書いた outbox の行・ai_event・監査の行がその trace を記録できる。`traceFromStored` はその trace を worker で引き継ぐ。 |
| `fingerprint` | `errorFields(err, { service, route })` は `{ kind, code, constraint, table, message (masked), frames, fingerprint }` を返す。同じ原因は同じ 16 桁の 16 進 fingerprint になる。pg の `detail` / `where` / パラメータは決して写さない。 |
| `http` | `instrumentRequest(req, res, { logger, trustForwarded, skip, stats })` は受け取ったリクエストから trace を読み、応答に `x-request-id` を付ける。応答が終わると `kind: access` の行を 1 行書く：ハンドラが設定した経路のテンプレート（生のパスは書かない）、ステータス、所要時間、IP のハッシュ、IP の /24。404 とヘルスチェックは数えるだけ。 |

呼び出し側の決まり：

- ID・件数・コード・所要時間は `attrs` に入れる。名前や自由記述は決して入れない。
- `msg` は短く、一定の文にする。値は `attrs` に入れる。
- 出来事の名前は `domain.action[.result]`。例：`http.request`、`auth.login.failed`、`outbox.event.gave_up`。

最初の利用者は本番運用中の業務システム。
