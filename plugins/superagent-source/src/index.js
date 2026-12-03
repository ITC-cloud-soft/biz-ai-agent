// superagent-bridge-source — registers the `bridge` Source kind with DeepSeek's dsh-superagent (its `orchestrator` service),
// so a business system that speaks Bridge v1 wakes the agent the way GitHub and Feishu do. Without dsh-superagent it logs
// that once and stays idle. See README.md.
import { createApplicationRegistry, makeLogger, watchRegistry, whenServices } from '@dsh-bridge/dsh-core'
import {
  HEALTH, KIND, bridgeTrigger, createBridgeKind, eventInfo, systemRule, threadIdOf, validEvent,
} from './kind.js'

export * from './kind.js'

export const name = 'superagent-bridge-source'
// `orchestrator` is waited for inside apply (ctx.inject), not required here: the plugin must start, and say so, without it
export const inject = []
/** The orchestrator service dsh-superagent provides (src/app/runtime.ts: `ctx.orchestrator: SourceHost`). */
export const ORCHESTRATOR = 'orchestrator'
/** Pages read from one system in one round at most (the rest comes next round; the cursor is kept per page). */
export const MAX_PAGES_PER_ROUND = 10
/** KV key of a system's read cursor in dsh-superagent's store (a number: the last event id taken in). */
export const cursorKey = (system) => `bridge-cursor:${system}`

/**
 * Plugin config (cordis.patch.yml / the profile), optional:
 *   applications  application entries in the bridge-apps format ({ id, apiUrl, serviceTokenEnv, ... }), used only when the
 *                 bridge-apps registry (ctx.bridgeApps) is absent or empty
 *   notice        seconds to wait for dsh-superagent before logging that it is not installed (default 30; 0 = at once)
 */
export function apply(ctx, config = {}) {
  const log = makeLogger(ctx, name)
  let fallback = null
  const own = () => {
    if (fallback !== null) return fallback
    const applications = Array.isArray(config?.applications) ? config.applications : []
    try {
      fallback = applications.length ? createApplicationRegistry({ applications, logger: log }) : undefined
    } catch (error) {
      log.error('[superagent-bridge-source] the applications config is invalid: %s', error?.message ?? error)
      fallback = undefined
    }
    return fallback
  }
  const registry = watchRegistry(ctx, () => own() ?? null)

  let present = false
  const waitMs = Math.max(0, Number(config?.notice ?? 30)) * 1000
  const notice = setTimeout(() => {
    if (!present) {
      log.info('[superagent-bridge-source] dsh-superagent is not installed (no "%s" service): the bridge Source is not registered and nothing is read', ORCHESTRATOR)
    }
  }, waitMs)
  notice.unref?.()
  const clearNotice = () => clearTimeout(notice)
  if (typeof ctx?.effect === 'function') ctx.effect(() => clearNotice)

  whenServices(ctx, [ORCHESTRATOR], (sub) => {
    present = true
    clearNotice()
    return attach(sub[ORCHESTRATOR], { registry, log })
  })
}

/**
 * Registers the kind on a SourceHost and runs its polling loop; returns the disposer (stop the loop, then unregister).
 * Exported for tests and for hosts that hand over the orchestrator themselves.
 */
export function attach(host, { registry, log = console, pause = sleep } = {}) {
  let source = null
  const kind = createBridgeKind({ registry, config: () => source?.config(KIND) })
  let unregister
  try {
    unregister = host.sources.register(kind)
  } catch (error) {
    log.error?.('[superagent-bridge-source] could not register the bridge Source kind: %s', error?.message ?? error)
    return () => {}
  }
  source = host.context(kind)
  log.info?.('[superagent-bridge-source] registered the "%s" Source kind with dsh-superagent', KIND)
  const controller = new AbortController()
  // an unhandled rejection ends the DSH process, so a failure that escapes the loop becomes the Source's health instead
  const running = watch(source, { registry, signal: controller.signal, pause })
    .catch((error) => { source.report(HEALTH, { state: 'error', detail: String(error?.message ?? error) }) })
  return async () => {
    controller.abort()
    await running
    unregister?.()
  }
}

/** The loop: wait for superagent's setup, follow the switch, one round per interval, health after each round. */
export async function watch(source, { registry, signal, pause = sleep }) {
  await source.ready
  // superagent restarts once its setup resolves the deployment; until then no Source reads anything
  if (!source.configured()) { source.report(HEALTH, { state: 'paused', detail: 'Waiting for the deployment check', code: 'setupPending' }); return }
  let failures = 0
  while (!signal.aborted) {
    const config = source.config(KIND)
    if (!config) source.report(HEALTH, { state: 'paused', detail: 'Off', code: 'sourceOff' })
    else if (!config.systems.length) source.report(HEALTH, { state: 'paused', detail: 'No business system is listed' })
    else {
      const at = new Date().toISOString()
      try {
        const result = await pollRound(source, { registry, config, signal })
        failures = 0
        if (!signal.aborted) source.report(HEALTH, { state: 'ready', detail: roundDetail(result), at })
      } catch (error) {
        failures += 1
        if (!signal.aborted && failures >= config.failuresBeforeError) {
          source.report(HEALTH, {
            state: 'error', detail: `${failures} consecutive failed polls; last: ${String(error?.message ?? error)}`, code: 'pollFailures',
            values: { count: String(failures), error: String(error?.message ?? error) },
          })
        }
      }
    }
    await pause((config?.pollSeconds ?? 30) * 1000, signal)
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const roundDetail = (r) => `${plural(r.received, 'event')} from ${plural(r.systems, 'system')}${r.unreadable ? `, ${r.unreadable} unreadable skipped` : ''}`

/**
 * One round over every listed system: read events after the system's cursor, page by page, take each in with `receive`
 * (awaited), then move the cursor past the page. A system fails on its own; the round throws (toward the error threshold)
 * after every system was tried.
 * @returns {{ received: number, unreadable: number, systems: number }}
 */
export async function pollRound(source, { registry, config, signal }) {
  const totals = { received: 0, unreadable: 0, systems: 0 }
  const failures = []
  for (const row of config.systems) {
    if (signal?.aborted) break
    try {
      const r = await pollSystem(source, { registry, config, system: row.id, signal })
      totals.received += r.received
      totals.unreadable += r.unreadable
      totals.systems += 1
    } catch (error) {
      if (signal?.aborted) break
      failures.push(`${row.id}: ${String(error?.message ?? error)}`)
    }
  }
  if (failures.length) throw new Error(failures.slice(0, 3).join('; '))
  return totals
}

/** Reads one system up to MAX_PAGES_PER_ROUND pages. The cursor moves only after every Trigger of a page was received. */
export async function pollSystem(source, { registry, config, system, signal }) {
  const app = registry?.()?.get?.(system)
  if (!app?.api) throw new Error(`${system} is not in the DSH application registry (bridge-apps or this plugin's applications)`)
  const rule = systemRule(config, system)
  const manifest = await manifestOf(app)
  const apiUrl = safeCall(() => app.apiUrl?.()) ?? ''
  const path = app.paths?.events || '/bridge/v1/events'
  let received = 0
  let unreadable = 0
  for (let page = 0; page < MAX_PAGES_PER_ROUND; page++) {
    const after = Number(source.state.get(cursorKey(system)) ?? 0)
    const body = await app.api.get(path, { query: { after, limit: config.batchSize }, signal })
    const events = Array.isArray(body?.events) ? body.events : null
    if (!events || !Number.isInteger(body?.nextAfter)) throw new Error(`${system} answered GET ${path} without events / nextAfter`)
    for (const event of events) {
      if (signal?.aborted) throw new Error('the bridge Source stopped during the read')
      if (!validEvent(event)) { unreadable += 1; continue }
      if (event.id <= after) continue
      const info = eventInfo(manifest, event, apiUrl)
      await source.receive(bridgeTrigger(system, event, rule, info))
      received += 1
      source.threads.describe(`${KIND}:${threadIdOf(system, event.aggregateType, event.aggregateId)}`, {
        label: `${info.entityLabel ?? event.aggregateType} ${event.aggregateId}`,
        ...(info.link ? { url: info.link } : {}),
        facts: { system: { label: { zh: '业务系统', en: 'Business system' }, value: system } },
      })
    }
    // never step back, and never past what the system says it served
    const next = Math.max(after, body.nextAfter)
    if (next !== after) source.state.set(cursorKey(system), next)
    if (events.length < config.batchSize || next === after) break
  }
  return { received, unreadable }
}

async function manifestOf(app) {
  try {
    await app.ensureManifest?.()
  } catch { /* labels are optional */ }
  return safeCall(() => app.manifest?.()) ?? null
}
function safeCall(fn) {
  try { return fn() } catch { return undefined }
}

/** Waits `ms` or until `signal` aborts. */
export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return }
    const stop = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}
