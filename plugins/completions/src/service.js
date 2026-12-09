// bridge-completions の本体（ctx に依存しない。テストから直接使う）。docs/LLM_COMPLETIONS.md
//
//  - 業務システムは DSH につながらないので、1 回のモデルの呼び出し（system・prompt・maxTokens・fallback）を GET /bridge/v1/llm-completions に置く。
//    ここで数件ずつ受け取り（受け取ると claim：10 分で業務システムがまた出せる）、モデルに 1 回で答えさせ、
//    POST /bridge/v1/llm-completions/{id}/result に { text, model, usedFallback } か { error } で返す。
//  - モデル：DSH の既定のモデル（主）。主が失敗し、呼び出しに fallback（副モデル {provider, model}）があれば副でもう 1 回。
//  - 会話は作らない（DSH の会話のログに prompt も答えも残らない）。ログに出すのは件数と理由のコードだけ。中身は出さない。
//  - 業務システムが機能を持たない（paths.llmCompletions が無い・404）アプリケーションは、しばらく聞きに行かない。
import { appPath, registryGetter } from '@dsh-bridge/dsh-core'

export const COMPLETION_DEFAULTS = Object.freeze({ intervalSeconds: 10, claimLimit: 2, concurrency: 2, maxText: 1_000_000, maxPrompt: 400_000, maxSystem: 20_000, retryUnsupportedMs: 10 * 60_000 })
const ERROR_CODES = new Set(['model_failed', 'no_model', 'timeout', 'too_long', 'refused'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A completion error with one of the protocol's codes. */
export class CompletionError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'CompletionError'
    this.code = ERROR_CODES.has(code) ? code : 'model_failed'
  }
}

/** One claimed call, checked: { id, purpose, system, prompt, maxTokens, fallback } or null (malformed: skipped). */
export function cleanCompletion(raw, L = COMPLETION_DEFAULTS) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !UUID_RE.test(raw.id)) return null
  if (typeof raw.prompt !== 'string' || !raw.prompt || raw.prompt.length > L.maxPrompt) return null
  if (raw.system != null && (typeof raw.system !== 'string' || raw.system.length > L.maxSystem)) return null
  const maxTokens = Number.isInteger(raw.maxTokens) && raw.maxTokens >= 1 && raw.maxTokens <= 65536 ? raw.maxTokens : 4000
  const f = raw.fallback
  const fallback = f && typeof f === 'object' && typeof f.provider === 'string' && typeof f.model === 'string' && f.provider && f.model
    ? { provider: f.provider.slice(0, 100), model: f.model.slice(0, 100) } : null
  const purpose = typeof raw.purpose === 'string' ? raw.purpose.replace(/[^a-z0-9_.:-]/gi, '').slice(0, 41) : ''
  return { id: raw.id.toLowerCase(), purpose, system: raw.system ?? '', prompt: raw.prompt, maxTokens, fallback }
}

/**
 * @param {object} deps
 * @param {object|(() => object)} deps.registry  the application registry (@dsh-bridge/dsh-core)
 * @param {(call, route) => Promise<string>} deps.generate  one model request (throws CompletionError / any error)
 * @param {() => Promise<{ provider, model } | null>} deps.defaultModel  DSH's default model
 * @param {() => boolean} [deps.enabled]
 */
export function createCompletionService({ registry, generate, defaultModel, enabled = () => true, now = Date.now, logger = console, limits = {} } = {}) {
  const getRegistry = registryGetter(registry)
  const L = { ...COMPLETION_DEFAULTS, ...limits }
  const unsupported = new Map() // applicationId -> until
  const stats = { ticks: 0, answered: 0, fallback: 0, failed: 0, skipped: 0, lastError: null }
  let running = null

  /** One call -> the protocol's result body. Never throws. */
  async function run(call) {
    const routes = []
    let primary = null
    try { primary = await defaultModel() } catch { primary = null }
    if (primary) routes.push({ ...primary, fallback: false })
    if (call.fallback && !(primary && primary.provider === call.fallback.provider && primary.model === call.fallback.model)) routes.push({ ...call.fallback, fallback: true })
    if (!routes.length) return { error: 'no_model' }
    let lastCode = 'model_failed'
    for (const route of routes) {
      try {
        const text = String(await generate(call, route) ?? '')
        if (!text.trim()) { lastCode = 'model_failed'; continue } // an empty answer counts as a failure (the fallback may answer)
        if (route.fallback) stats.fallback += 1
        return { text: text.slice(0, L.maxText), model: `${route.provider}/${route.model}`, usedFallback: route.fallback }
      } catch (error) {
        lastCode = error instanceof CompletionError ? error.code : 'model_failed'
        logger.warn?.('bridge-completions: the %s model failed: %s', route.fallback ? 'fallback' : 'default', lastCode)
        if (lastCode === 'refused' || lastCode === 'too_long') break // the fallback would refuse the same request
      }
    }
    return { error: lastCode, ...(routes.length ? { model: `${routes.at(-1).provider}/${routes.at(-1).model}` } : {}) }
  }

  async function forApp(app) {
    if (!app?.paths?.llmCompletions || !app.paths.llmCompletionResult) return
    const until = unsupported.get(app.id)
    if (until && until > now()) return
    let claimed
    try {
      claimed = await app.api.get(appPath(app, 'llmCompletions'), { query: { limit: L.claimLimit } })
    } catch (error) {
      if (error?.status === 404 || error?.code === 'path_unsupported') unsupported.set(app.id, now() + L.retryUnsupportedMs)
      else logger.warn?.('bridge-completions: claim failed for %s: %s', app.id, error?.code ?? error?.name ?? 'error')
      return
    }
    const calls = []
    for (const raw of Array.isArray(claimed?.completions) ? claimed.completions : []) {
      const c = cleanCompletion(raw, L)
      if (!c) { stats.skipped += 1; logger.warn?.('bridge-completions: a malformed call was skipped (%s)', app.id); continue }
      calls.push(c)
    }
    let i = 0
    await Promise.all(Array.from({ length: Math.min(L.concurrency, calls.length) }, async () => {
      while (i < calls.length) {
        const c = calls[i++]
        const body = await run(c)
        if (body.error) { stats.failed += 1; stats.lastError = body.error } else stats.answered += 1
        try {
          await app.api.post(appPath(app, 'llmCompletionResult', { id: c.id }), body)
        } catch (error) {
          // 409 = the claim expired and the business system handed it out again: the newer answer wins, nothing to do
          if (error?.status !== 409) logger.warn?.('bridge-completions: answering a call failed (%s): %s', app.id, error?.code ?? error?.name ?? 'error')
        }
      }
    }))
  }

  /** One pass over every application; one at a time, never throws. */
  function tick() {
    if (running || !enabled()) return running ?? Promise.resolve()
    running = (async () => {
      stats.ticks += 1
      for (const app of getRegistry()?.list?.() ?? []) {
        try { await forApp(app) } catch (error) { logger.warn?.('bridge-completions: %s', error?.message ?? 'error') }
      }
    })().finally(() => { running = null })
    return running
  }

  return { tick, run, stats: () => ({ ...stats }), _internals: { unsupported } }
}
