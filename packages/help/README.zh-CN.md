# @dsh-bridge/help

[English](README.md) · [日本語](README.ja.md) · **简体中文**

员工在 SNS 上问 AI 秘书“怎么……？”“……在哪里？”。本包让业务系统能**依据自己的手册**、**附上对应画面的 URL**、**按提问者的角色**作答，
并在 CI 中保证手册与画面同步。日文、中文无需分词器即可工作（字符 bigram）。运行时无依赖；唯一的 I/O 是读取你指定的手册目录。

```
manual (Markdown)  →  index (JSON, in CI)  →  search API (server-kit help, or your own route)  →  AI tool (dsh-core help-tool)
                                                                                                   →  【ご案内】 answer + link guard
```

## 手册格式

一个画面 = 一节：`## ` 标题、锚点 `<a id="manual-…"></a>`、一张表、简短摘要，然后是若干小节。

```markdown
## Monitoring
<a id="manual-cm-monitoring"></a>

| 項目 | 内容 |
|---|---|
| URL | `/cm/monitoring`（detail：`/cm/monitoring/:id`） |
| メニュー | Workspace › Group › Monitoring |
| 使える役割 | …（在 CI 中与画面的守卫比对） |
| 関連する画面 | [Benefit](#manual-cm-benefit) |
| キーワード | 人们提问时用的词，5～10 个 |

一到三句话。

### できること / ### 操作の流れ / ### 注意・決まりごと / ### よくある質問 (- **Q. …** / A. …)
```

行名为 `DEFAULT_LABELS`（日文和英文；要改名请传入 `labels`）。移动应用的节用「アプリの画面」（画面 ID、
标签页）代替 URL；渠道的节可以列出「関係する画面」。标有「（要確認）」的行会成为 `unconfirmed`（AI 会让提问者去问
管理员）。与各章（`NN-name.md`）放在一起的还有：`_synonyms.yml`（每行一组，`- [word, …]`，第一个词是手册自己的用词）和
`_exclude.txt`（没有对应节的路由，以及原因）。

## 组成部分

| module | exports | 作用 |
|---|---|---|
| `manual` | `parseChapter`, `parseManual`, `parseSynonyms`, `parseExclusions`, `DEFAULT_LABELS`, `UNCONFIRMED_RE` | Markdown → 节 `{ id, chapter, title, menu, paths, screens, app, roleText, keywords, summary, can, steps, notes, qa, related, unconfirmed }` |
| `files` | `readManualDir(dir)` | `{ files, synonyms, exclusions }` |
| `routes` | `routePattern`, `routeOf`, `listPath` | 画面模式（`:id`、末尾的 `/*`）；详情画面链接到其列表画面 |
| `build` | `buildHelpIndex({ chapters, routes, roles, appRoles?, appChapters?, publicSections?, synonyms? })`, `serializeIndex`, `setManifestWebRoutes` | 索引：**角色取自业务系统的路由表**（`[{ path, roles, caps?, open? }]`），从不取自手册正文；`public` 节（登录、SNS 绑定）面向尚未关联的发送者；结果是确定性的（CI 会比对）。`setManifestWebRoutes` 写入 manifest 的 `web.routes`（链接守卫的列表） |
| `check` | `checkAnchors`, `checkSectionPaths`, `checkCoverage`, `checkRoleText`, `checkMenuLabels`, `checkLinks`, `checkLinksAreRoutes` | CI：每条路径都是路由；每个路由和菜单项都有节（或已排除）；「使える役割」列出了守卫放行的所有角色；菜单文字一致；锚点唯一；链接可解析；系统发出的链接（通知、manifest 的 entities）都是路由。每个函数都返回问题列表 |
| `search` | `createSearcher`, `searchManual`, `answerOf`, `normalize`, `terms`, `expandQuery`, `canUse` | NFKC 与假名归一、字符 bigram 的 BM25F（标题 / 关键词 ×3，FAQ 问题 ×2，正文 ×1，与标题完全相同的问题 ×1.5），去除填充词，加入同义词。`found` 既需要分数（按手册规模缩放）**也**需要覆盖问题本身的词。按角色：`prefer` 优先某些章，`demote` 降低提问者打不开的画面。只有当该角色能打开画面时，答案才带 `url`（否则 `alt` = 应该找谁），另带 `manualUrl`（`manualPage`，默认 `/help/{chapter}#{id}`） |
| `service` | `createHelpService(index, { webBase, roleLabels, prefer, demote, manualPage, altText })` | `{ search(question, { role, limit, publicOnly }), section(id, { role }) }` —— 即 server-kit 的 `help` 选项 |

## 接入方式

1. **手册与 CI**（业务仓库）：编写 `docs/manual/NN-*.md`；用一个脚本根据手册和**你的路由表**
   （画面守卫所在之处，例如应用的 router）生成索引并提交，索引过期时让 CI 失败；再用一个测试运行各 `check*` 函数。
   首个生产用户就是这样接入的；最小的参考是
   `examples/equipment-inspection/src/help.mjs` 和 `test/help.test.mjs`。
2. **API**：server-kit 的 `createBridgeApp({ …, help: createHelpService(index, { webBase, roleLabels }) })` 提供
   `GET /bridge/v1/help/search`、`/help/public`、`/help/sections/:sectionId`（Bridge v1 的可选操作）。`help.onQuestion` 可以
   记录日志（规则自定：不含个人信息）。有自己 API 的系统返回相同的结构（例如首个生产用户：`/api/help/*`，v1 路径作为别名）。
3. **Manifest**：声明工具和能力：
   ```yaml
   help:
     tool: myapp_help_search          # 对应 GET /bridge/v1/help/search 的只读工具（在 tools 下声明）
     manualPage: /help/{chapter}#{id} # 可选
   web:
     routes: ['/', '/orders', '/orders/:id', '/help/*']   # AI 回答可以链接的画面（setManifestWebRoutes）
   ```
   DSH 会把 `myapp_help_search` 生成为手册检索（`@dsh-bridge/dsh-core` 的 help-tool：呈现方式、URL 规则、被拒绝的
   参数）。在 AI 员工的人设中加入 `helpRules(<tool>)`（`HELP_RULES_JA`）。
4. **DSH**：bridge-identity 用 public 节回答尚未关联的发送者（`paths.publicHelp`，仅限 manifest 中有 `help` 的
   应用），并对 AI 的每个回答执行链接守卫（`linkGuard.webUrl`，manifest 的 `web.routes`）。
5. **Web**：`@dsh-bridge/web-kit/core` 的 `manualChapters` / `parseMarkdown` 在业务 Web 的帮助页（`manualPage`）
   渲染同一份 Markdown，且不会注入 HTML。

测试：`node --test test/*.test.mjs`（使用 `examples/equipment-inspection/manual` 的虚构手册）。
