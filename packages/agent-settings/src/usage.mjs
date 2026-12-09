// The use of the model slots in numbers — the light model and the embedding model (the base model's numbers are the router's:
// model-router.mjs health()). Hourly buckets for the last 24 hours, in memory (a restart clears them), metadata only: a count
// of requests, failures and retries per slot, never a text.
//
// A limit is a number of requests in the last 24 hours (settings.limits; null = none). Over it, a call is refused before it is
// sent (LlmError('daily_limit')): the graph build counts the chunk as failed, a question is answered with BM25F, the gateway
// answers 429 — nothing is billed beyond the limit.
import { LlmError } from './llm.mjs'

const HOUR = 3_600_000
export const USAGE_SLOTS = Object.freeze(['light', 'embedding'])

export function createUsageMeter({ now = () => Date.now() } = {}) {
  const slots = new Map(USAGE_SLOTS.map((s) => [s, new Map()]))
  const bucket = (slot) => {
    const h = Math.floor(now() / HOUR)
    const m = slots.get(slot)
    for (const k of m.keys()) if (k <= h - 24) m.delete(k)
    if (!m.has(h)) m.set(h, { requests: 0, failed: 0, retries: 0 })
    return m.get(h)
  }
  /** The last 24 hours of one slot: { requests, failed, retries }. */
  function of(slot) {
    const h = Math.floor(now() / HOUR)
    const out = { requests: 0, failed: 0, retries: 0 }
    for (const [k, v] of slots.get(slot) ?? []) if (k > h - 24) for (const f of Object.keys(out)) out[f] += v[f]
    return out
  }
  return {
    of,
    summary: () => Object.fromEntries(USAGE_SLOTS.map((s) => [s, of(s)])),
    request: (slot) => { bucket(slot).requests += 1 },
    failed: (slot) => { bucket(slot).failed += 1 },
    retry: (slot) => { bucket(slot).retries += 1 },
  }
}

/** Throws LlmError('daily_limit') when `used` requests reach `limit` (null / undefined = no limit). */
export function checkLimit(used, limit) {
  if (Number.isInteger(limit) && used >= limit) throw new LlmError('daily_limit')
}

/**
 * A chat client ({ model, json }) counted on a slot, refused over its limit. Each json() call is one request; retries are
 * counted by the client's onRetry (pass meter.retry).
 */
export function meteredChat(chat, meter, slot, limit) {
  return {
    model: chat.model,
    async json(messages) {
      checkLimit(meter.of(slot).requests, limit())
      meter.request(slot)
      try {
        return await chat.json(messages)
      } catch (error) {
        meter.failed(slot)
        throw error
      }
    },
  }
}

/** An embedder counted on the 'embedding' slot (each embed() call is one request: up to 16 texts), refused over its limit. */
export function meteredEmbedder(embedder, meter, limit) {
  return {
    ...embedder,
    async embed(texts, options) {
      checkLimit(meter.of('embedding').requests, limit())
      meter.request('embedding')
      try {
        return await embedder.embed(texts, options)
      } catch (error) {
        meter.failed('embedding')
        throw error
      }
    },
  }
}
