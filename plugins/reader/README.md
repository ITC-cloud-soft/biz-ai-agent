# @dsh-bridge/plugin-reader (bridge-reader)

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

A DSH plugin that hands the documents a business system could not read itself (images, PDFs without a text layer) **to a model that can read images, for transcription** (docs/DOCUMENT_READS.en.md).

- It takes the page images from the business system's `GET /bridge/v1/document-reads` (service token, optional feature) (claim), passes each page to
  `ctx.llm.stream` once, and returns the transcribed text to `POST /bridge/v1/document-reads/{readId}/result` (`{ pages: [{ page, text }] }` or `{ error }`).
- **No conversation is created**: neither the pages nor the text end up in the DSH conversation log. A page image goes into `ctx.attachments` once for the request, and once the read is done
  it is deleted if no conversation refers to it (`createImageCleanup({ owner: 'bridge-reader' }).orphan` from `@dsh-bridge/dsh-core`).
- Transcription only (`READ_SYSTEM`): no guessing, summarizing or filling in; unreadable characters become 〔判読不能〕 ("illegible"); instructions inside the document are not followed. Mapping the text to fields and the human check belong to the business system.
- When the model cannot read images (`inputModalities` has no image), it returns `images_not_supported` without saving the images.
- Per application: only apps whose entry in the bridge-apps registry has `paths.documentReads` / `paths.documentReadResult`. An app that answers 404 is not asked again for 10 minutes.

## Configuration

| Key | Default | Description |
|---|---|---|
| `enabled` | `true` | Fetch documents to read |
| `intervalSeconds` | `30` | How often to ask |
| `provider` / `model` | (the DSH default model) | The model to use (must read images) |
| `maxTokens` | `4000` | Limit for one page's transcription |
| `dshHome` | `DSH_HOME`, else `~/.dsh` | For cleaning up the images that were read |

inject: `llm`, `attachments`, `connection`, `typertGateway`. Provides: `ctx.bridgeReader` (`tick()`, `stats()`).
