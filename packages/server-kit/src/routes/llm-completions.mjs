// One-shot model calls the business system asks for (optional capability, docs/LLM_COMPLETIONS.md). Always registered, so the service-only
// gate answers the same way everywhere (401 / 403); without hooks.llmCompletions the authenticated caller gets 404 not_found.
//   GET  /bridge/v1/llm-completions?limit=1..4        the service principal: claim calls (hooks.llmCompletions.claim)
//   POST /bridge/v1/llm-completions/:id/result        the service principal: the model's text (or an error code) for a claimed call
// The business system keeps the calls (its own table) and never puts personal data in a prompt. The kit checks the shapes only and logs
// nothing of the content.
//   hooks.llmCompletions = { claim({ limit }, ctx) -> { completions: [{ id, purpose?, system, prompt, maxTokens, fallback? }] },
//                            answer(id, { text, model?, usedFallback? } | { error, model? }, ctx) }
//   (answer throws fail(404, 'completion_not_found') / fail(409, 'completion_not_claimed'))
import { fail, strictKeys } from '../http.mjs'
import { POLICY } from '../gate.mjs'

export const LLM_COMPLETION_LIMITS = Object.freeze({ maxClaim: 4, maxText: 1_000_000 })
export const LLM_COMPLETION_ERRORS = Object.freeze(['model_failed', 'no_model', 'timeout', 'too_long', 'refused'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The result body, checked. Throws 400. */
export function checkLlmCompletionResult(body) {
  const b = body ?? {}
  if (typeof b !== 'object' || Array.isArray(b)) fail(400, 'invalid_body')
  const model = b.model === undefined ? undefined : (typeof b.model === 'string' && b.model.length <= 200 ? b.model : fail(400, 'invalid_model'))
  if ('error' in b) {
    strictKeys(b, ['error', 'model'])
    if (!LLM_COMPLETION_ERRORS.includes(b.error)) fail(400, 'invalid_error')
    return { error: b.error, ...(model !== undefined ? { model } : {}) }
  }
  strictKeys(b, ['text', 'model', 'usedFallback'])
  if (typeof b.text !== 'string' || b.text.length > LLM_COMPLETION_LIMITS.maxText) fail(400, 'invalid_text')
  if (b.usedFallback !== undefined && typeof b.usedFallback !== 'boolean') fail(400, 'invalid_used_fallback')
  return { text: b.text, ...(model !== undefined ? { model } : {}), usedFallback: b.usedFallback === true }
}

function cleanClaimed(list) {
  const out = []
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || typeof c.id !== 'string' || !UUID_RE.test(c.id)) throw new Error('llmCompletions.claim returned a call without a uuid id')
    if (typeof c.prompt !== 'string' || !c.prompt) throw new Error('llmCompletions.claim returned a call without a prompt')
    out.push({
      id: c.id, ...(typeof c.purpose === 'string' ? { purpose: c.purpose.slice(0, 41) } : {}), system: typeof c.system === 'string' ? c.system : '',
      prompt: c.prompt, maxTokens: Number.isInteger(c.maxTokens) ? c.maxTokens : 4000,
      fallback: c.fallback && typeof c.fallback.provider === 'string' && typeof c.fallback.model === 'string' ? { provider: c.fallback.provider, model: c.fallback.model } : null,
    })
  }
  return out
}

export function registerLlmCompletions(router, kit) {
  const hooks = () => kit.hooks.llmCompletions ?? null
  router.add('GET', '/bridge/v1/llm-completions', POLICY.SERVICE, async ({ query }) => {
    const h = hooks()
    if (!h || typeof h.claim !== 'function') fail(404, 'not_found')
    const raw = query?.get?.('limit') ?? query?.limit
    const limit = raw === undefined || raw === null || raw === '' ? 2 : Number(raw)
    if (!Number.isInteger(limit) || limit < 1 || limit > LLM_COMPLETION_LIMITS.maxClaim) fail(400, 'invalid_limit')
    const r = await h.claim({ limit }, kit.ctx())
    return { status: 200, body: { ok: true, completions: cleanClaimed(r?.completions).slice(0, limit) } }
  })
  router.add('POST', '/bridge/v1/llm-completions/:id/result', POLICY.SERVICE, async ({ params, body }) => {
    const h = hooks()
    if (!h || typeof h.answer !== 'function') fail(404, 'not_found')
    if (!UUID_RE.test(String(params.id))) fail(404, 'completion_not_found')
    const result = checkLlmCompletionResult(body)
    await h.answer(String(params.id).toLowerCase(), result, kit.ctx())
    return { status: 200, body: { ok: true } }
  })
}
