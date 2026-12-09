# @dsh-bridge/plugin-completions (bridge-completions)

A DSH plugin that answers **one-shot model calls the business system asks for** (docs/LLM_COMPLETIONS.en.md). The business system cannot reach DSH,
so it leaves the call (system, prompt, maxTokens, optional fallback model) at `GET /bridge/v1/llm-completions` (service token, optional feature).

- Each call is one `ctx.llm.stream` request with **DSH's default model** (`session.modelCatalog`), temperature 0. The text goes back to
  `POST /bridge/v1/llm-completions/{id}/result` as `{ text, model, usedFallback }`.
- **Fallback**: when the default model fails (unreachable, 5xx, empty answer, timeout) and the call names `fallback: { provider, model }`, the
  fallback answers once more (`usedFallback: true`). `refused` / `too_long` are not retried. Otherwise `{ error }`.
- **No conversation is created**; prompts and answers are never logged (counts and error codes only). Keeping personal data out of the prompt is the business system's promise.
- Per application: only apps whose bridge-apps entry has `paths.llmCompletions` / `paths.llmCompletionResult`. An app that answers 404 is not asked again for 10 minutes.

## Configuration

| Key | Default | Description |
|---|---|---|
| `enabled` | `true` | Answer the business system's calls |
| `intervalSeconds` | `10` | How often to ask |
| `claimLimit` | `2` | Calls claimed per request (1–4) |
| `concurrency` | `2` | Model requests at the same time (1–8) |

inject: `llm`, `connection`, `typertGateway`. Provides: `ctx.bridgeCompletions` (`tick()`, `stats()`).
