// The model clients of the business side: chat (knowledge-graph extraction) and embeddings (RAG), for OpenAI-compatible endpoints
// and Azure OpenAI deployments; the connection test; the DSH overlay for the AI plane's conversation model.
// Errors carry a code only — never the key, never the endpoint's answer body (it may echo the input).
import { httpEmbedder } from '@dsh-bridge/knowledge'

export const AZURE_API_VERSION = '2024-10-21'
const TIMEOUT_MS = 60_000

export class LlmError extends Error {
  constructor(code) { super(code); this.code = code }
}

export function endpointOf(cfg, path) {
  if (!cfg?.baseUrl || !cfg?.model) throw new LlmError('not_configured')
  const base = cfg.baseUrl.replace(/\/+$/, '')
  if (cfg.kind === 'azure-openai') return `${base}/openai/deployments/${encodeURIComponent(cfg.model)}/${path}?api-version=${AZURE_API_VERSION}`
  return `${base}/${path}`
}
export const headersOf = (cfg, key) => (cfg.kind === 'azure-openai' ? { 'api-key': key } : { authorization: `Bearer ${key}` })

// ── retries: bounded, because every retry is another billed request ──────────────────────────────────────────────────────
// Retried: the provider did not answer (timeout, unreachable), asked to wait (429, 408) or failed on its side (5xx). Never
// retried: the request was refused (400, 401, 403, 404, 413, 422 …) — the same request would be refused again.
export const RETRY_DEFAULTS = Object.freeze({ retries: 2, backoffMs: 500, maxWaitMs: 10_000 })
const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms))

/** True for the codes worth another try. */
export function isRetryable(code) {
  return code === 'timeout' || code === 'unreachable' || code === 'http_408' || code === 'http_429' || /^http_5\d\d$/.test(String(code))
}

/** Seconds or an HTTP date → milliseconds; null when absent or unreadable. */
export function waitFrom(value, now = Date.now()) {
  if (!value) return null
  const s = Number(value)
  if (Number.isFinite(s) && s >= 0) return Math.round(s * 1000)
  const t = Date.parse(value)
  return Number.isFinite(t) ? Math.max(0, t - now) : null
}

/**
 * Runs fn() and retries it on a retryable LlmError: exponential backoff (backoffMs, 2×, 4× …), or the wait the provider asked for
 * (error.wait) when that is longer. A provider that asks to wait longer than maxWaitMs is not waited for: the error goes back.
 * onRetry(code) is called before each retry.
 */
export async function withRetries(fn, { retries = RETRY_DEFAULTS.retries, backoffMs = RETRY_DEFAULTS.backoffMs, maxWaitMs = RETRY_DEFAULTS.maxWaitMs, sleep = sleepFor, onRetry = () => {} } = {}) {
  for (let i = 0; ; i += 1) {
    try {
      return await fn()
    } catch (error) {
      if (!(error instanceof LlmError) || !isRetryable(error.code) || i >= retries) throw error
      const wait = Math.max(backoffMs * 2 ** i, error.wait ?? 0)
      if (wait > maxWaitMs) throw error
      onRetry(error.code)
      await sleep(wait)
    }
  }
}

/**
 * A chat call that must answer one JSON object (response_format json_object; ```json fences tolerated), with bounded retries
 * (withRetries). retry = false: exactly one request (the connection test).
 */
export function createChat(cfg, key, { fetch: fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, retry = {}, sleep } = {}) {
  if (!key) throw new LlmError('no_key')
  const url = endpointOf(cfg, 'chat/completions')
  async function once(messages) {
    let res
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headersOf(cfg, key) },
        body: JSON.stringify({ ...(cfg.kind === 'azure-openai' ? {} : { model: cfg.model }), messages, temperature: 0, response_format: { type: 'json_object' } }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new LlmError(error?.name === 'TimeoutError' ? 'timeout' : 'unreachable')
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {})
      throw Object.assign(new LlmError(`http_${res.status}`), { wait: waitFrom(res.headers?.get?.('retry-after')) })
    }
    const body = await res.json().catch(() => null)
    const text = body?.choices?.[0]?.message?.content
    if (typeof text !== 'string') throw new LlmError('bad_answer')
    return parseJsonAnswer(text)
  }
  return {
    model: cfg.model,
    json: (messages) => (retry === false ? once(messages) : withRetries(() => once(messages), { ...retry, ...(sleep ? { sleep } : {}) })),
  }
}

/** A model's text → the JSON object in it (```json fences tolerated); LlmError('bad_answer') otherwise. */
export function parseJsonAnswer(text) {
  let v
  try {
    v = JSON.parse(String(text).replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''))
  } catch {
    throw new LlmError('bad_answer')
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new LlmError('bad_answer')
  return v
}

/**
 * Structured output: asks chat (createChat / routedChat) for one JSON object and checks it. check(value) returns a list of
 * problems (strings, [] = fine). Not JSON, or problems found: the model is asked again — its answer and the problems go with the
 * question — at most `tries` requests in all (each one is billed). Still wrong: LlmError('bad_answer') with .problems.
 * Returns { value, tries }.
 */
export async function askJson(chat, messages, { check = () => [], tries = 2 } = {}) {
  let convo = [...messages]
  let problems = []
  for (let n = 1; n <= tries; n += 1) {
    let value = null
    try {
      value = await chat.json(convo)
      problems = check(value) ?? []
    } catch (error) {
      if (!(error instanceof LlmError) || error.code !== 'bad_answer') throw error
      problems = ['the answer was not one JSON object']
    }
    if (!problems.length) return { value, tries: n }
    convo = [
      ...messages,
      ...(value ? [{ role: 'assistant', content: JSON.stringify(value).slice(0, 4000) }] : []),
      { role: 'user', content: `That answer cannot be used: ${problems.slice(0, 5).join('; ')}. Answer again with ONLY the JSON object described above.` },
    ]
  }
  throw Object.assign(new LlmError('bad_answer'), { problems: problems.slice(0, 5) })
}

export function createEmbedder(cfg, key, { fetch, sleep, onRetry } = {}) {
  if (!key) throw new LlmError('no_key')
  return httpEmbedder({
    url: endpointOf(cfg, 'embeddings'),
    model: cfg.kind === 'azure-openai' ? undefined : cfg.model,
    headers: headersOf(cfg, key),
    dimensions: cfg.dimensions ?? undefined,
    id: `${cfg.kind}:${cfg.model}${cfg.dimensions ? `:${cfg.dimensions}` : ''}`,
    ...(fetch ? { fetch } : {}),
    ...(sleep ? { sleep } : {}),
    ...(onRetry ? { onRetry } : {}),
  })
}

/** The connection test: { ok, ms, error? } — a code, never a body. */
export async function testConnection(target, cfg, key, { fetch } = {}) {
  const t0 = Date.now()
  try {
    if (target === 'embedding') {
      const [v] = await createEmbedder(cfg, key, { fetch }).embed(['connection test'], { retries: 0 })
      if (!Array.isArray(v) || !v.length) throw new LlmError('bad_answer')
      return { ok: true, ms: Date.now() - t0, dimensions: v.length }
    }
    const r = await createChat(cfg, key, { fetch, timeoutMs: 20_000, retry: false }).json([
      { role: 'system', content: 'Answer with the JSON object {"ok": true} and nothing else.' },
      { role: 'user', content: 'connection test' },
    ])
    if (r?.ok !== true) throw new LlmError('bad_answer')
    return { ok: true, ms: Date.now() - t0 }
  } catch (error) {
    const code = error instanceof LlmError ? error.code : /answered (\d{3})/.exec(error?.message ?? '')?.[1] ? `http_${/answered (\d{3})/.exec(error.message)[1]}` : 'failed'
    return { ok: false, ms: Date.now() - t0, error: code }
  }
}

/**
 * The AI plane's conversation model as a DSH --patch overlay (llm-pi-ai provider + agent-default-model). The key appears only as
 * the NAME of an environment variable (apiKeyEnv); a key stored on the settings screen is not usable by DSH.
 *
 * gateway = { url, tokenEnv } (failover is on): DSH talks to this system's model gateway instead of the provider. The gateway
 * sends each request to the base model and, when that provider is failing, to the backup model; DSH holds the gateway token only.
 * Either way the retry policy is written out and bounded (every retry is another billed request).
 *
 * numberCheck = 'withhold' | 'mark' | 'off' (the AI plane has bridge-grounding-guard): its mode, written whether or not a model
 * is configured yet.
 */
export const DSH_RETRY_POLICY = Object.freeze(['        retryPolicy:', '          mode: normal', '          maxRetries: 3'])
export function dshOverlay(base, { gateway = null, numberCheck = null } = {}) {
  const check = numberCheck ? ['- id: bridge-grounding-guard', '  config:', `    mode: ${numberCheck}`] : []
  if (!base?.baseUrl || !base?.model) return ['# the base model is not configured yet', ...check, ''].join('\n')
  const env = gateway ? gateway.tokenEnv : base.apiKeyEnv || 'BIZ_AI_AGENT_LLM_KEY'
  const baseURL = gateway ? gateway.url : base.kind === 'azure-openai' ? `${base.baseUrl}/openai/deployments/${base.model}` : base.baseUrl
  return [
    '# AI plane (DSH) conversation model, generated by the biz-ai-agent settings screen. Apply with dsh --patch <this file>',
    `# or merge it into the product profile. ${env} must be set in the DSH environment (never write the key here).`,
    ...(gateway ? [
      "# Failover is on: DSH calls this system's model gateway, which answers with the base model and, when that provider is",
      '# failing, with the backup model. The value of the variable is the gateway token, not a provider key.',
    ] : []),
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      biz-ai-agent:',
    `        displayName: ${gateway ? 'biz-ai-agent model gateway' : 'biz-ai-agent base model'}`,
    `        apiKeyEnv: ${env}`,
    '        api: openai-completions',
    `        baseURL: ${baseURL}`,
    ...DSH_RETRY_POLICY,
    '        models:',
    `          - id: ${base.model}`,
    `            name: ${base.model}`,
    '- id: agent-default-model',
    '  config:',
    '    provider: biz-ai-agent',
    `    model: ${base.model}`,
    ...check,
    '',
  ].join('\n')
}
