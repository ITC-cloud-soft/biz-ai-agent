// The model router: one chat-completions request goes to the PRIMARY model and, when that provider is failing, to the BACKUP.
//
//   const router = createModelRouter({ targets: () => ({ primary: { cfg, key }, backup: { cfg, key } | null }) })
//   const out = await router.request(body, { signal })      body = an OpenAI chat-completions request (stream or not)
//   out = { status, target, stream: ReadableStream | null, text: string | null, contentType }
//
// What moves a request to the backup (the provider is failing, another model can still answer):
//   unreachable / timeout / no first byte / 408 / 5xx / an empty answer / 401 / 403 (a broken key) / 402 (the provider will not
//   bill this key: no balance, or the project's spending limit — a backup in another project or provider can still answer);
//   401 / 402 / 403 are reported as an alert
//   429 when the provider asks to wait longer than rateWaitMaxMs (a shorter wait is waited once on the same model)
// What never moves (another model would fail the same way, or must not be asked):
//   400 / 404 / 413 / 422 … — the request itself is refused. This includes a provider's content-policy refusal: the backup is
//   not a way around the primary's policy. The provider's answer goes back to the caller unchanged.
// A stream that breaks after its first bytes cannot be continued by another model: the caller sees a broken response (and
// retries); the breaker counts the failure, so the retry goes straight to the backup when the primary keeps failing.
//
// Circuit breaker (primary only): `threshold` consecutive failures open it for `cooldownMs` — requests go straight to the backup,
// without waiting for the primary to fail first. After the cool-down ONE request probes the primary; success closes the breaker.
//
// Records: metadata only (time, model slot, outcome code, duration). Never a prompt, an answer, a key or a provider's error body.
//
// Alerts (onAlert, for the SNS report to the administrators): one per change of state, never one per request —
//   failover / failing   the breaker opened (`threshold` failures in a row): the backup answers now / there is no backup
//   back                 the base model answers again after an alert ({ minutes } it was down)
//   key_base / key_backup   the provider refused that model's key or will not bill it (401 / 402 / 403): once, until the model
//                           answers again
//   key_base_recovered / key_backup_recovered   that model answered again after such an alert ({ minutes } since the alert):
//                           once per alert. It replaces `back` when both would be sent for the same answer. The key history keeps
//                           the failure with its recoveredAt; nothing is deleted from it
//   unavailable          neither model answered a request (at most once per `unavailableEveryMs`)
// recheck(slot) asks one model once (a one-token request) on an administrator's request ("re-check now"): an answer marks an
// open key alert recovered, a refused key opens one; the 24-hour numbers and the breaker's failure count are not touched.
// The router sees what goes through it: the gateway (failover on) and the knowledge-graph build. Without failover DSH talks to
// the provider directly, and only DSH's own logs see its failures.
import { LlmError, endpointOf, headersOf, parseJsonAnswer } from './llm.mjs'

export const FAILOVER_STATUS = Object.freeze([401, 402, 403, 408, 500, 502, 503, 504, 529])
/** The provider refused this model's key or will not bill it: reported once as key_base / key_backup. */
const KEY_CODES = new Set(['http_401', 'http_402', 'http_403'])
export const DEFAULTS = Object.freeze({ threshold: 3, cooldownMs: 60_000, firstByteTimeoutMs: 30_000, idleTimeoutMs: 120_000, rateWaitMaxMs: 2_000, recent: 50, unavailableEveryMs: 30 * 60_000 })
export const ALERTS = Object.freeze(['failover', 'failing', 'back', 'key_base', 'key_backup', 'key_base_recovered', 'key_backup_recovered', 'unavailable'])
/** The key history (failures with their recoveredAt) keeps this many entries, newest first. */
const KEY_HISTORY = 20
/** A re-check of the same model is refused within this time (each one is a billed request). */
export const RECHECK_EVERY_MS = 5_000
const HOUR = 3_600_000

/** Seconds or an HTTP date → milliseconds to wait; null when absent or unreadable. */
export function retryAfterMs(value, now = Date.now()) {
  if (!value) return null
  const s = Number(value)
  if (Number.isFinite(s) && s >= 0) return Math.round(s * 1000)
  const t = Date.parse(value)
  return Number.isFinite(t) ? Math.max(0, t - now) : null
}

/** 'ok' | 'pass' (give the provider's answer back) | 'rate' | 'failover'. */
export function classifyStatus(status) {
  if (status >= 200 && status < 300) return 'ok'
  if (status === 429) return 'rate'
  if (FAILOVER_STATUS.includes(status) || status >= 500) return 'failover'
  return 'pass'
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms))

export function createModelRouter({
  targets, fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), sleep = sleepFor, log = () => {},
  threshold = DEFAULTS.threshold, cooldownMs = DEFAULTS.cooldownMs, firstByteTimeoutMs = DEFAULTS.firstByteTimeoutMs,
  idleTimeoutMs = DEFAULTS.idleTimeoutMs, rateWaitMaxMs = DEFAULTS.rateWaitMaxMs, unavailableEveryMs = DEFAULTS.unavailableEveryMs,
  onAlert = () => {},
} = {}) {
  if (typeof targets !== 'function') throw new TypeError('createModelRouter: targets() is required')
  const breaker = { failures: 0, openUntil: 0, probing: false }
  const buckets = new Map() // hour → { requests, ok, rejected, failed, failovers, errors: { code: n }, ms }
  const recent = [] // the last failovers / failures (metadata)
  // primaryAuthAt / backupAuthAt: an open key alert; *RecoveredAt: when the last one was closed by an answer
  const alerts = { primaryAuthAt: null, backupAuthAt: null, primaryRecoveredAt: null, backupRecoveredAt: null }
  const keyHistory = [] // { slot, code, at, recoveredAt } newest first: a failure stays here, recovered or not
  const rechecks = { primary: -Infinity, backup: -Infinity }
  const incident = { since: null, unavailableAt: -Infinity } // since: the time of the failing / failover alert
  const alert = (kind, extra = {}) => {
    try { Promise.resolve(onAlert({ kind, at: new Date(now()).toISOString(), ...extra })).catch(() => {}) } catch { /* a report never breaks a request */ }
  }

  const bucket = () => {
    const h = Math.floor(now() / HOUR)
    for (const k of buckets.keys()) if (k < h - 24) buckets.delete(k)
    if (!buckets.has(h)) buckets.set(h, { requests: 0, ok: 0, rejected: 0, failed: 0, failovers: 0, errors: {}, ms: 0 })
    return buckets.get(h)
  }
  const note = (entry) => {
    recent.unshift({ at: new Date(now()).toISOString(), ...entry })
    recent.length = Math.min(recent.length, DEFAULTS.recent)
  }
  const AUTH = { primary: 'primaryAuthAt', backup: 'backupAuthAt' }
  const RECOVERED = { primary: 'primaryRecoveredAt', backup: 'backupRecoveredAt' }
  const KIND = { primary: 'key_base', backup: 'key_backup' }
  /** A refused / unbilled key (401 / 402 / 403): one alert and one history entry until that model answers again. */
  function keyFailed(slot, code) {
    if (!KEY_CODES.has(code) || alerts[AUTH[slot]]) return
    const at = new Date(now()).toISOString()
    alerts[AUTH[slot]] = at
    alerts[RECOVERED[slot]] = null
    keyHistory.unshift({ slot, code, at, recoveredAt: null })
    keyHistory.length = Math.min(keyHistory.length, KEY_HISTORY)
    alert(KIND[slot])
  }
  /** The model answered: an open key alert becomes recovered (once). → true when a recovered alert was sent */
  function keyAnswered(slot) {
    const since = alerts[AUTH[slot]]
    if (!since) return false
    const at = new Date(now()).toISOString()
    alerts[AUTH[slot]] = null
    alerts[RECOVERED[slot]] = at
    for (const e of keyHistory) if (e.slot === slot && e.recoveredAt === null) e.recoveredAt = at
    note({ slot, outcome: 'recovered', code: keyHistory.find((e) => e.slot === slot)?.code ?? 'key' })
    log(`[model-router] the ${slot} model's key answers again`)
    alert(`${KIND[slot]}_recovered`, { minutes: Math.max(1, Math.round((now() - Date.parse(since)) / 60_000)) })
    return true
  }
  function primaryFailed(code) {
    breaker.failures += 1
    breaker.probing = false
    const b = bucket()
    b.errors[code] = (b.errors[code] ?? 0) + 1
    keyFailed('primary', code)
    if (breaker.failures >= threshold && incident.since === null) {
      incident.since = now()
      alert(targets().backup ? 'failover' : 'failing', { failures: breaker.failures })
    }
    if (breaker.failures >= threshold) {
      if (breaker.openUntil <= now()) log(`[model-router] primary failing (${code}, ${breaker.failures} in a row): backup first for ${Math.round(cooldownMs / 1000)} s`)
      breaker.openUntil = now() + cooldownMs
    }
  }
  /** answered: a real answer (2xx), not a refused request (400 …): only an answer says the key works again. */
  function primaryOk(answered = true) {
    if (breaker.failures >= threshold) log('[model-router] primary is answering again')
    // one report for one answer: a recovered key says the base model is back too
    const recovered = answered && keyAnswered('primary')
    if (incident.since !== null && !recovered) alert('back', { minutes: Math.max(1, Math.round((now() - incident.since) / 60_000)) })
    incident.since = null
    breaker.failures = 0
    breaker.openUntil = 0
    breaker.probing = false
  }

  /** One attempt on one model. → { kind: 'ok' | 'pass' | 'fail', status, code, stream?, text?, contentType?, wait? } */
  async function attempt(slot, { cfg, key }, body, signal) {
    let url
    try {
      if (!key) throw new LlmError('no_key')
      url = endpointOf(cfg, 'chat/completions')
    } catch (error) {
      return { kind: 'fail', status: 0, code: error instanceof LlmError ? error.code : 'not_configured' }
    }
    const payload = { ...body }
    if (cfg.kind === 'azure-openai') delete payload.model
    else payload.model = cfg.model
    const ac = new AbortController()
    const onAbort = () => ac.abort(signal.reason)
    if (signal) { if (signal.aborted) ac.abort(signal.reason); else signal.addEventListener('abort', onAbort, { once: true }) }
    let timedOut = false
    let timer = setTimeout(() => { timedOut = true; ac.abort(new Error('timeout')) }, firstByteTimeoutMs)
    const done = () => { clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort) }
    let res
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headersOf(cfg, key) }, body: JSON.stringify(payload), signal: ac.signal })
    } catch {
      done()
      if (signal?.aborted) return { kind: 'aborted', status: 0, code: 'aborted' }
      return { kind: 'fail', status: 0, code: timedOut ? 'timeout' : 'unreachable' }
    }
    const kind = classifyStatus(res.status)
    if (kind !== 'ok') {
      const wait = kind === 'rate' ? retryAfterMs(res.headers.get('retry-after'), now()) : null
      let text = null
      // 402: keep the provider's text — without a backup it goes back to the caller (it says what to fix: balance or limit)
      if (kind === 'pass' || res.status === 402) text = await res.text().catch(() => '')
      else await res.body?.cancel?.().catch(() => {})
      done()
      if (kind === 'pass') return { kind: 'pass', status: res.status, code: `http_${res.status}`, text, contentType: res.headers.get('content-type') ?? 'application/json' }
      return { kind: 'fail', status: res.status, code: `http_${res.status}`, rate: kind === 'rate', wait, ...(text ? { text, contentType: res.headers.get('content-type') ?? 'application/json' } : {}) }
    }
    const contentType = res.headers.get('content-type') ?? (body?.stream ? 'text/event-stream' : 'application/json')
    if (!body?.stream) {
      let text
      try { text = await res.text() } catch { done(); return signal?.aborted ? { kind: 'aborted', status: 0, code: 'aborted' } : { kind: 'fail', status: res.status, code: timedOut ? 'timeout' : 'unreachable' } }
      done()
      let parsed = null
      try { parsed = JSON.parse(text) } catch { parsed = null }
      if (!Array.isArray(parsed?.choices) || !parsed.choices.length) return { kind: 'fail', status: res.status, code: 'empty_response' }
      return { kind: 'ok', status: res.status, text, contentType }
    }
    // a stream: nothing is promised to the caller before the first bytes arrive
    const reader = res.body?.getReader?.()
    if (!reader) { done(); return { kind: 'fail', status: res.status, code: 'empty_response' } }
    let first
    try { first = await reader.read() } catch { done(); return { kind: signal?.aborted ? 'aborted' : 'fail', status: res.status, code: signal?.aborted ? 'aborted' : timedOut ? 'timeout' : 'unreachable' } }
    if (first.done || !first.value?.length) { done(); return { kind: 'fail', status: res.status, code: 'empty_response' } }
    clearTimeout(timer)
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(new Error('idle')), idleTimeoutMs) }
    arm()
    const stream = new ReadableStream({
      start(c) { c.enqueue(first.value) },
      async pull(c) {
        try {
          const r = await reader.read()
          if (r.done) { done(); c.close(); return }
          arm()
          c.enqueue(r.value)
        } catch (error) {
          done()
          if (slot === 'primary' && !signal?.aborted) primaryFailed('stream_broken')
          if (!signal?.aborted) note({ slot, outcome: 'stream_broken', code: 'stream_broken' })
          c.error(error)
        }
      },
      cancel(reason) { done(); return reader.cancel(reason).catch(() => {}) },
    })
    return { kind: 'ok', status: res.status, stream, contentType }
  }

  async function request(body, { signal = null } = {}) {
    const t0 = now()
    const { primary, backup = null } = targets()
    const b = bucket()
    b.requests += 1
    const open = Boolean(backup) && breaker.openUntil > now()
    // after the cool-down exactly one request probes the primary; the others keep using the backup until it answers
    const probing = Boolean(backup) && !open && breaker.failures >= threshold
    let order
    if (open || (probing && breaker.probing)) order = [['backup', backup]]
    else order = [['primary', primary], ...(backup ? [['backup', backup]] : [])]
    if (probing && !breaker.probing) breaker.probing = true
    const attempts = []
    let last = null
    for (const [slot, target] of order) {
      let r = await attempt(slot, target, body, signal)
      if (r.kind === 'fail' && r.rate && r.wait !== null && r.wait <= rateWaitMaxMs) {
        await sleep(r.wait)
        r = await attempt(slot, target, body, signal)
      }
      attempts.push({ slot, code: r.kind === 'ok' ? 'ok' : r.code })
      if (r.kind === 'aborted') { if (slot === 'primary') breaker.probing = false; return { status: 499, target: slot, aborted: true, text: '', contentType: 'application/json', attempts } }
      if (r.kind === 'ok' || r.kind === 'pass') {
        if (slot === 'primary') primaryOk(r.kind === 'ok')
        else if (r.kind === 'ok') keyAnswered('backup')
        const failedOver = slot === 'backup' && attempts.length > 1
        if (r.kind === 'ok') b.ok += 1
        else b.rejected += 1
        if (slot === 'backup') {
          b.failovers += 1
          note({ slot, outcome: r.kind === 'ok' ? 'failover' : 'rejected', code: failedOver ? attempts[0].code : 'breaker_open', ms: now() - t0 })
        }
        b.ms += now() - t0
        return { status: r.status, target: slot, stream: r.stream ?? null, text: r.text ?? null, contentType: r.contentType, attempts }
      }
      if (slot === 'primary') primaryFailed(r.code)
      else keyFailed('backup', r.code)
      last = r
    }
    b.failed += 1
    b.ms += now() - t0
    // without a backup the failing alert already says it; with one, both models failed: report (not more than every 30 min)
    if (backup && now() - incident.unavailableAt >= unavailableEveryMs) {
      incident.unavailableAt = now()
      alert('unavailable')
    }
    note({ slot: order.at(-1)[0], outcome: 'failed', code: attempts.map((a) => `${a.slot}:${a.code}`).join(' '), ms: now() - t0 })
    // no model answered. Without a backup the caller sees the primary's own status (its retry rules can read it); with one, 503.
    const status = order.length === 1 && order[0][0] === 'primary' ? (last?.status || 502) : 503
    const code = order.length === 1 && order[0][0] === 'primary' ? `upstream_${last?.code ?? 'failed'}` : 'model_unavailable'
    if (status === 402 && last?.text) return { status, target: null, stream: null, contentType: last.contentType, attempts, text: last.text }
    return {
      status, target: null, stream: null, contentType: 'application/json', attempts,
      ...(last?.rate && last.wait !== null ? { retryAfter: Math.ceil(last.wait / 1000) } : {}),
      text: JSON.stringify({ error: { message: 'The model is not available right now.', type: 'server_error', code } }),
    }
  }

  /** The last 24 hours in numbers, the breaker, the alerts and the recent failovers — nothing else. */
  function health() {
    const sum = { requests: 0, ok: 0, rejected: 0, failed: 0, failovers: 0, errors: {}, ms: 0 }
    const h = Math.floor(now() / HOUR)
    for (const [k, v] of buckets) {
      if (k < h - 24) continue
      for (const f of ['requests', 'ok', 'rejected', 'failed', 'failovers', 'ms']) sum[f] += v[f]
      for (const [c, n] of Object.entries(v.errors)) sum.errors[c] = (sum.errors[c] ?? 0) + n
    }
    const answered = sum.ok + sum.failed
    const { backup = null } = targets()
    return {
      window: '24h', requests: sum.requests, ok: sum.ok, rejected: sum.rejected, failed: sum.failed, failovers: sum.failovers,
      successRate: answered ? Math.round((sum.ok / answered) * 1000) / 1000 : null,
      avgMs: sum.requests ? Math.round(sum.ms / sum.requests) : null,
      primaryErrors: sum.errors,
      breaker: { state: breaker.openUntil > now() ? 'open' : breaker.failures >= threshold ? 'probing' : 'closed', failures: breaker.failures, until: breaker.openUntil > now() ? new Date(breaker.openUntil).toISOString() : null },
      backup: Boolean(backup), alerts: { ...alerts }, keyHistory: keyHistory.map((e) => ({ ...e })), recent: recent.slice(0, 20),
    }
  }

  /**
   * "Re-check now": one cheap request (one token, not streamed) to one model — 'primary' | 'backup'. An answer closes that model's
   * open key alert as recovered (and, for the base model, closes the breaker like any answer); a refused key opens one. Not counted
   * in the 24-hour numbers. → { ok, slot, ms, code? } (code: 'not_configured' without that model, 'too_soon' within
   * RECHECK_EVERY_MS of the last re-check of the same model, else the failure's code)
   */
  async function recheck(slot = 'primary', { signal = null } = {}) {
    if (slot !== 'primary' && slot !== 'backup') throw new TypeError('recheck: slot is primary or backup')
    const target = targets()[slot] ?? null
    if (!target) return { ok: false, slot, ms: 0, code: 'not_configured' }
    if (now() - rechecks[slot] < RECHECK_EVERY_MS) return { ok: false, slot, ms: 0, code: 'too_soon' }
    rechecks[slot] = now()
    const t0 = now()
    const r = await attempt(slot, target, { messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, temperature: 0 }, signal)
    const ms = now() - t0
    if (r.kind === 'ok') {
      if (slot === 'primary') primaryOk(true)
      else keyAnswered('backup')
      return { ok: true, slot, ms }
    }
    keyFailed(slot, r.code)
    return { ok: false, slot, ms, code: r.code }
  }

  return { request, health, recheck }
}

/**
 * The router as the { model, json(messages) } the knowledge-graph build uses (the same shape as createChat): one JSON object per
 * call, with up to `retries` more tries (exponential backoff) when no model answered.
 */
export function routedChat(router, { model, retries = 2, backoffMs = 500, sleep = sleepFor } = {}) {
  return {
    model,
    async json(messages) {
      let out
      for (let i = 0; ; i += 1) {
        out = await router.request({ messages, temperature: 0, response_format: { type: 'json_object' } })
        if (out.target !== null || i >= retries) break
        await sleep(backoffMs * 2 ** i)
      }
      if (out.target === null) throw new LlmError(out.attempts?.at(-1)?.code ?? 'failed')
      if (out.status < 200 || out.status >= 300) throw new LlmError(`http_${out.status}`)
      let text
      try { text = JSON.parse(out.text)?.choices?.[0]?.message?.content } catch { text = null }
      if (typeof text !== 'string') throw new LlmError('bad_answer')
      return parseJsonAnswer(text)
    },
  }
}
