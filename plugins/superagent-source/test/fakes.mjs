// Test doubles: a fake dsh-superagent `orchestrator` (SourceHost: SourceRegistry + SourceContext, with the parts of its gate
// this Source feeds), a fake Bridge v1 business API (node:http on 127.0.0.1) and a fake Cordis context. Data are fictional.
import http from 'node:http'
import { createApplicationRegistry } from '@dsh-bridge/dsh-core'

/**
 * A fake SourceHost. It behaves like dsh-superagent where this Source depends on it:
 *  - register refuses a second kind of the same id and claims its health entries ('starting')
 *  - config(kind) is the parsed config while the instance is enabled (registry.resolve), else undefined
 *  - receive stores a Trigger once by id ('duplicate' after), or 'filtered' when the kind's scope does not listen
 *  - gate(trigger) gives the strength 002-authorization.md describes for a Trigger that is not a follow-up:
 *    explicit = an allowed actor that addresses the agent; otherwise the admission table cell of the row (observed only)
 */
export function fakeOrchestrator({ settings = {}, policy = {}, admission = {}, ready = Promise.resolve(), configured = true } = {}) {
  const kinds = new Map()
  const health = new Map()
  const state = new Map()
  const triggers = new Map()
  const results = []
  const described = new Map()
  const sources = {
    register(kind) {
      if (kinds.has(kind.kind)) throw new Error(`Source kind already registered: ${kind.kind}`)
      kinds.set(kind.kind, kind)
      for (const name of kind.health) health.set(name, { state: 'starting', detail: '' })
      return () => { kinds.delete(kind.kind); for (const name of kind.health) health.delete(name) }
    },
    kind: (id) => kinds.get(id),
    instance(id) {
      const kind = kinds.get(id)
      if (!kind) return undefined
      const stored = settings[id]
      const parsed = kind.schema.safeParse(stored?.config ?? {})
      return { id, enabled: parsed.success && (stored?.enabled ?? true), config: parsed.success ? parsed.data : kind.schema.parse({}) }
    },
    scope(input) {
      const kind = kinds.get(input.source)
      if (!kind) return settings[input.source] ? { listened: false, reason: 'source_not_installed' } : { listened: true, observed: false }
      const instance = sources.instance(input.source)
      if (!instance.enabled) return { listened: false, reason: 'source_disabled' }
      return kind.scope ? kind.scope({ meta: input.meta }, instance.config) : { listened: true, observed: false }
    },
    channelAllowed(channel) {
      const kind = kinds.get(channel.source)
      const instance = kind && sources.instance(channel.source)
      return Boolean(instance?.enabled) && (kind.channel?.allowed?.(channel.address, instance.config) ?? true)
    },
    async send(message) {
      const kind = kinds.get(message.channel.source)
      if (!kind) return 'waiting'
      return kind.channel ? kind.channel.send({ commands: null }, message) : 'gone'
    },
    policyPart(id) {
      const kind = kinds.get(id)
      return kind?.policy ? kind.policy.schema.parse(policy[id] ?? {}) : undefined
    },
  }
  function gate(trigger) {
    const scope = sources.scope({ source: trigger.source, meta: trigger.meta })
    if (!scope.listened) return 'filtered'
    const part = sources.policyPart(trigger.source)
    const listed = Boolean(trigger.actor.id) && (part?.allowed ?? []).some((a) => a.id.toLowerCase() === trigger.actor.id.toLowerCase())
    if (!trigger.human) {
      // a sender that is not a person (CI, a scheduled scan): the cell of an unlisted sender who does not address the agent
      return scope.observed ? (admission[scope.row]?.unlistedUnaddressed ?? 'ignore') : 'ignore'
    }
    if (trigger.addressed) return listed ? 'explicit' : (admission[scope.row]?.unlistedAddressed ?? 'ignore')
    if (!scope.observed) return 'ignore'
    return (listed ? admission[scope.row]?.listedUnaddressed : admission[scope.row]?.unlistedUnaddressed) ?? 'ignore'
  }
  function context(kind) {
    return {
      deployment: {},
      commands: null,
      ready,
      configured: () => configured,
      config(id) {
        const instance = sources.instance(id)
        return instance?.enabled ? instance.config : undefined
      },
      async receive(trigger) {
        let result
        if (triggers.has(trigger.id)) result = 'duplicate'
        else {
          triggers.set(trigger.id, trigger)
          result = sources.scope({ source: trigger.source, meta: trigger.meta }).listened ? 'stored' : 'filtered'
        }
        results.push({ id: trigger.id, result })
        return result
      },
      atomic: (work) => work(),
      state: {
        get: (k) => state.get(k),
        set: (k, v) => { if (v === undefined) state.delete(k); else state.set(k, v) },
        keys: () => [...state.keys()],
      },
      threads: {
        get: () => undefined,
        subscribed: () => [],
        describe: (k, d) => described.set(k, d),
        patch: () => {},
      },
      tickets: { get: () => undefined, open: () => [], bindThread() {}, threadClosed() {} },
      triggers: { get: (id) => triggers.get(id), latest: () => undefined },
      notify() {},
      report(entry, value) {
        if (!kind.health.includes(entry)) throw new Error(`undeclared health entry ${entry}`)
        if (health.has(entry)) health.set(entry, value)
      },
    }
  }
  return { sources, context, kinds, health, state, triggers, results, described, gate, settings, policy }
}

/** A fake business API. handler(call) → { status?, body? } | undefined (404). Calls are recorded with their headers. */
export async function startFakeBridge(handler) {
  const calls = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    const url = new URL(req.url, 'http://x')
    const call = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: raw ? JSON.parse(raw) : null }
    calls.push(call)
    let out
    try { out = (await handler(call)) ?? { status: 404, body: { ok: false, error: 'not_found' } } } catch (error) { out = { status: 500, body: { ok: false, error: String(error?.message ?? error) } } }
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json', 'bridge-protocol': '1' })
    res.end(JSON.stringify(out.body ?? {}))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    callsTo: (path, method) => calls.filter((c) => c.path === path && (!method || c.method === method)),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()) }),
  }
}

/** A Bridge v1 events endpoint over an in-memory list (ids strictly increasing). */
export function eventsHandler(events) {
  return ({ method, path, query }) => {
    if (method !== 'GET' || path !== '/bridge/v1/events') return undefined
    const after = Number(query.after ?? 0)
    const limit = Number(query.limit ?? 100)
    const page = events.filter((e) => typeof e?.id !== 'number' || e.id > after).slice(0, limit)
    const ids = page.map((e) => e?.id).filter(Number.isInteger)
    return { status: 200, body: { ok: true, events: page, nextAfter: ids.length ? Math.max(...ids) : after } }
  }
}

export const registryFor = (url, extra = {}) => {
  const registry = createApplicationRegistry({ applications: [{ id: 'shop', apiUrl: url, serviceToken: 'test-service-token-0000', ...extra }], logger: quietLogger() })
  return () => registry
}

/** A fake Cordis context: `inject(names, cb)` runs cb once every name is provided (provide(name, value)); effects are disposed on stop(). */
export function fakeCordis() {
  const services = {}
  const waiting = []
  const disposers = []
  const logs = []
  const logger = { info: (...a) => logs.push(['info', format(a)]), warn: (...a) => logs.push(['warn', format(a)]), error: (...a) => logs.push(['error', format(a)]), debug() {} }
  const ctx = {
    logger: () => logger,
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    inject(names, cb) { waiting.push({ names, cb, done: false }); flush() },
  }
  function flush() {
    for (const w of waiting) {
      if (w.done || !w.names.every((n) => services[n] != null)) continue
      w.done = true
      const sub = { ...services, effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d) } }
      w.cb(sub)
    }
  }
  return {
    ctx,
    logs,
    provide(name, value) { services[name] = value; flush() },
    async stop() { for (const d of disposers.splice(0).reverse()) await d() },
  }
}

export function quietLogger() { return { info() {}, warn() {}, error() {}, debug() {} } }
const format = (args) => {
  let i = 1
  return String(args[0]).replace(/%[sdo]/g, () => String(args[i++]))
}

export function event(id, fields = {}) {
  return {
    id, type: 'purchase.unanswered', aggregateType: 'purchase_request', aggregateId: `pr-${id}`,
    payload: { purchaseRequestId: `pr-${id}`, requestNumber: 1040 + id, daysWaiting: 3 }, at: '2026-12-02T01:00:00.000Z', ...fields,
  }
}

/** Resolves once `predicate()` holds (polls every 5 ms, fails after `ms`). */
export async function until(predicate, ms = 3000) {
  const end = Date.now() + ms
  while (!predicate()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
