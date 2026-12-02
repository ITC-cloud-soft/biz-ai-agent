# @dsh-bridge/help

[English](README.md) · **日本語** · [简体中文](README.zh-CN.md)

職員は SNS で AI 秘書に「どうやって…？」「…はどこ？」と尋ねる。このパッケージは、業務システムが**自分のマニュアルから**、
**その画面の URL を添えて**、**尋ねた人の役割に合わせて**答えられるようにし、マニュアルと画面のずれを CI で防ぐ。日本語・中国語は
トークナイザなしで動く（文字 bigram）。実行時の依存はなし。I/O は指定したマニュアルのフォルダを読むことだけ。

```
manual (Markdown)  →  index (JSON, in CI)  →  search API (server-kit help, or your own route)  →  AI tool (dsh-core help-tool)
                                                                                                   →  【ご案内】 answer + link guard
```

## マニュアルの形式

1 画面 = 1 節：`## ` の見出し、アンカー `<a id="manual-…"></a>`、表、短い要約、そのあとに小見出し。

```markdown
## Monitoring
<a id="manual-cm-monitoring"></a>

| 項目 | 内容 |
|---|---|
| URL | `/cm/monitoring`（detail：`/cm/monitoring/:id`） |
| メニュー | Workspace › Group › Monitoring |
| 使える役割 | …（CI で画面のガードと照合） |
| 関連する画面 | [Benefit](#manual-cm-benefit) |
| キーワード | 人が実際に使う言葉を 5〜10 個 |

1〜3 文。

### できること / ### 操作の流れ / ### 注意・決まりごと / ### よくある質問 (- **Q. …** / A. …)
```

行の名前は `DEFAULT_LABELS`（日本語と英語。変えるときは `labels` を渡す）。モバイルアプリの節は URL の代わりに「アプリの画面」（画面 ID、
タブ）を持つ。チャネルの節は「関係する画面」を挙げてよい。「（要確認）」の付いた行は `unconfirmed` になる（AI は管理者に確認するよう
伝える）。章（`NN-name.md`）と同じ場所に：`_synonyms.yml`（1 行 1 グループ、`- [word, …]`、先頭の語がマニュアル自身の言葉）と
`_exclude.txt`（節を持たない経路と、その理由）。

## 部品

| module | exports | 何をするか |
|---|---|---|
| `manual` | `parseChapter`, `parseManual`, `parseSynonyms`, `parseExclusions`, `DEFAULT_LABELS`, `UNCONFIRMED_RE` | Markdown → 節 `{ id, chapter, title, menu, paths, screens, app, roleText, keywords, summary, can, steps, notes, qa, related, unconfirmed }` |
| `files` | `readManualDir(dir)` | `{ files, synonyms, exclusions }` |
| `routes` | `routePattern`, `routeOf`, `listPath` | 画面のパターン（`:id`、末尾の `/*`）。詳細画面は一覧画面にリンクする |
| `build` | `buildHelpIndex({ chapters, routes, roles, appRoles?, appChapters?, publicSections?, synonyms? })`, `serializeIndex`, `setManifestWebRoutes` | インデックス：**役割は業務システムの経路表**（`[{ path, roles, caps?, open? }]`）から取り、マニュアルの文からは決して取らない。`public` の節（サインイン、SNS 連携）は未連携の発信者向け。決定的（CI が比較する）。`setManifestWebRoutes` は manifest の `web.routes`（リンクガードの一覧）を書く |
| `check` | `checkAnchors`, `checkSectionPaths`, `checkCoverage`, `checkRoleText`, `checkMenuLabels`, `checkLinks`, `checkLinksAreRoutes` | CI：すべてのパスが経路であること、すべての経路とメニュー項目に節（または除外）があること、「使える役割」がガードの通すすべての役割を挙げていること、メニューの表記が一致すること、アンカーが一意であること、リンクが解決すること、システムが送るリンク（通知、manifest の entities）が経路であること。どれも問題の一覧を返す |
| `search` | `createSearcher`, `searchManual`, `answerOf`, `normalize`, `terms`, `expandQuery`, `canUse` | NFKC とかなの統一、文字 bigram の BM25F（タイトル・キーワード ×3、FAQ の質問 ×2、本文 ×1、タイトルそのものの質問 ×1.5）、つなぎ言葉の除去、同義語の追加。`found` にはスコア（マニュアルの大きさで調整）**と**質問自身の語の網羅の両方が要る。役割ごと：章を `prefer`、尋ねた人が開けない画面を `demote`。答えに `url` が付くのはその役割が画面を開けるときだけ（それ以外は `alt` = 誰に頼むか）、ほかに `manualUrl`（`manualPage`、既定 `/help/{chapter}#{id}`） |
| `service` | `createHelpService(index, { webBase, roleLabels, prefer, demote, manualPage, altText })` | `{ search(question, { role, limit, publicOnly }), section(id, { role }) }` — server-kit の `help` オプション |

## 組み込み方

1. **マニュアルと CI**（業務リポジトリ）：`docs/manual/NN-*.md` を書く。スクリプトがマニュアルと**自分の経路表**
   （画面のガードがある場所。例：アプリのルーター）からインデックスを作ってコミットし、古ければ CI を落とす。テストで `check*` 関数を走らせる。
   最初の本番利用者もこの形で組み込んでいる。最小の参考は
   `examples/equipment-inspection/src/help.mjs` と `test/help.test.mjs`。
2. **API**：server-kit の `createBridgeApp({ …, help: createHelpService(index, { webBase, roleLabels }) })` が
   `GET /bridge/v1/help/search`、`/help/public`、`/help/sections/:sectionId`（Bridge v1 の任意の操作）を提供する。`help.onQuestion` で
   ログを残せる（ルールは各自：個人情報は入れない）。独自の API を持つシステムは同じ形を返す（例：最初の本番利用者は `/api/help/*`、v1 のパスは別名）。
3. **Manifest**：ツールと能力を宣言する：
   ```yaml
   help:
     tool: myapp_help_search          # GET /bridge/v1/help/search の読み取りツール（tools に宣言する）
     manualPage: /help/{chapter}#{id} # 任意
   web:
     routes: ['/', '/orders', '/orders/:id', '/help/*']   # AI の答えがリンクしてよい画面（setManifestWebRoutes）
   ```
   DSH は `myapp_help_search` をマニュアルの検索として生成する（`@dsh-bridge/dsh-core` の help-tool：描き方、URL の規則、拒否する
   引数）。AI 社員のペルソナに `helpRules(<tool>)`（`HELP_RULES_JA`）を加える。
4. **DSH**：bridge-identity は、まだ連携していない発信者に public の節から答え（`paths.publicHelp`。manifest に `help` のある
   アプリケーションだけ）、AI のすべての答えにリンクガードをかける（`linkGuard.webUrl`、manifest の `web.routes`）。
5. **Web**：`@dsh-bridge/web-kit/core` の `manualChapters` / `parseMarkdown` が、同じ Markdown を業務 Web のヘルプページ
   （`manualPage`）に HTML の注入なしで描く。

テスト：`node --test test/*.test.mjs`（`examples/equipment-inspection/manual` の架空のマニュアルで）。
