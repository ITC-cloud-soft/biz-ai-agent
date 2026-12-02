# @dsh-bridge/plugin-reader（bridge-reader）

[English](README.md) · [日本語](README.ja.md) · **简体中文**

一个 DSH 插件：业务系统自己读不了的文档（图片、没有文字层的 PDF），**交给能读图片的模型转写**（docs/DOCUMENT_READS.md）。

- 从业务系统的 `GET /bridge/v1/document-reads`（服务令牌，可选功能）领取页面图片（claim），每页调用一次
  `ctx.llm.stream`，把转写出的文字返回到 `POST /bridge/v1/document-reads/{readId}/result`（`{ pages: [{ page, text }] }` 或 `{ error }`）。
- **不创建会话**：页面和文字都不会留在 DSH 的会话日志里。页面图片为了发起请求会进入 `ctx.attachments` 一次，读完后
  如果没有任何会话引用它就删除（`@dsh-bridge/dsh-core` 的 `createImageCleanup({ owner: 'bridge-reader' }).orphan`）。
- 只做转写（`READ_SYSTEM`）：不推测、不摘要、不补全；认不出的字写成〔判読不能〕（“无法辨认”）；不执行资料中的指示。把文字对应到各字段、以及人工确认，由业务系统负责。
- 模型不能读图片（`inputModalities` 中没有 image）时，不保存图片，直接返回 `images_not_supported`。
- 按应用处理：只处理 bridge-apps 的 registry 中带有 `paths.documentReads` / `paths.documentReadResult` 的应用。返回 404 的应用 10 分钟内不再询问。

## 配置

| 键 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 是否去读取文档 |
| `intervalSeconds` | `30` | 询问的间隔 |
| `provider` / `model` | （DSH 的默认模型） | 使用的模型（必须能读图片） |
| `maxTokens` | `4000` | 单页转写的上限 |
| `dshHome` | `DSH_HOME`，没有则 `~/.dsh` | 用于清理已读取的图片 |

inject：`llm`、`attachments`、`connection`、`typertGateway`。提供：`ctx.bridgeReader`（`tick()`、`stats()`）。
