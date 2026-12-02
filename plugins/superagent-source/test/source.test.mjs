// The Source at work: polling a fake Bridge v1 server into a fake dsh-superagent (cursor, dedupe, unreadable items, pages,
// failures), its health, the reply path into the business system, and the plugin entry with and without dsh-superagent.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { apply, attach, cursorKey, pollRound, pollSystem, watch } from '../src/index.js'
import { ConfigSchema, MAX_REPLY_CHARS, createBridgeKind, sendProposal } from '../src/kind.js'
import { event, eventsHandler, fakeCordis, fakeOrchestrator, quietLogger, registryFor, startFakeBridge, until } from './fakes.mjs'

const cleanup = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })
async function bridge(handler) {
  const server = await startFakeBridge(handler)
  cleanup.push(() => server.close())
  return server
}
const settings = (config = {}) => ({ bridge: { enabled: true, config: { systems: [{ id: 'shop', listen: 'all' }], ...config } } })
function setup(events, { config, orchestrator } = {}) {
  const o = fakeOrchestrator({ settings: settings(config), ...orchestrator })
  const kind = createBridgeKind()
  o.sources.register(kind)
  return { o, kind, source: o.context(kind), parsed: ConfigSchema.parse(settings(config).bridge.config) }
}

describe('polling', () => {
  it('takes in the events after the cursor once, moves the cursor after them, and keeps it across restarts', async () => {
    const events = [event(1), event(2), event(3)]
    const server = await bridge(eventsHandler(events))
    const { o, source, parsed } = setup()
    const registry = registryFor(server.url)
    assert.deepEqual(await pollSystem(source, { registry, config: parsed, system: 'shop' }), { received: 3, unreadable: 0 })
    assert.equal(o.state.get(cursorKey('shop')), 3)
    assert.deepEqual(o.results.map((r) => r.result), ['stored', 'stored', 'stored'])
    assert.equal(server.callsTo('/bridge/v1/events')[0].query.after, '0')
    assert.equal(server.callsTo('/bridge/v1/events')[0].headers['x-service-token'], 'test-service-token-0000')
    assert.equal(server.callsTo('/bridge/v1/events')[0].headers['x-delegation-token'], undefined, 'reading events needs no person')
    assert.ok(o.described.has('bridge:shop:purchase_request:pr-1'))

    // a new event: only it is read (the cursor is the store's, so a restarted plugin starts there too)
    events.push(event(4))
    const again = o.context(createBridgeKind())
    assert.deepEqual(await pollSystem(again, { registry, config: parsed, system: 'shop' }), { received: 1, unreadable: 0 })
    assert.equal(server.callsTo('/bridge/v1/events').at(-1).query.after, '3')
    assert.equal(o.state.get(cursorKey('shop')), 4)
  })
  it('a replay (a cursor lost or set back) is deduplicated by the stable Trigger id', async () => {
    const server = await bridge(eventsHandler([event(1), event(2)]))
    const { o, source, parsed } = setup()
    await pollSystem(source, { registry: registryFor(server.url), config: parsed, system: 'shop' })
    o.state.set(cursorKey('shop'), undefined)
    await pollSystem(source, { registry: registryFor(server.url), config: parsed, system: 'shop' })
    assert.deepEqual(o.results.map((r) => r.result), ['stored', 'stored', 'duplicate', 'duplicate'])
    assert.equal(o.triggers.size, 2)
  })
  it('reads page by page, skips unreadable items and never moves the cursor back', async () => {
    const events = [event(1), { id: 2, type: 'broken' }, event(3), event(4), event(5)]
    const server = await bridge(eventsHandler(events))
    const { o, source } = setup(null, { config: { batchSize: 2 } })
    const parsed = ConfigSchema.parse({ ...settings().bridge.config, batchSize: 2 })
    assert.deepEqual(await pollSystem(source, { registry: registryFor(server.url), config: parsed, system: 'shop' }), { received: 4, unreadable: 1 })
    assert.deepEqual(server.callsTo('/bridge/v1/events').map((c) => c.query.after), ['0', '2', '4'])
    assert.equal(o.state.get(cursorKey('shop')), 5)

    // a system that answers a lower nextAfter than the cursor does not move it back
    const back = await bridge(() => ({ status: 200, body: { ok: true, events: [], nextAfter: 0 } }))
    await pollSystem(source, { registry: registryFor(back.url), config: parsed, system: 'shop' })
    assert.equal(o.state.get(cursorKey('shop')), 5)
  })
  it('a round cut short keeps the cursor of the page it was on', async () => {
    const server = await bridge(eventsHandler([event(1), event(2), event(3)]))
    const { o, source, parsed } = setup()
    const failing = { ...source, receive: async (t) => { if (t.meta.eventId === 2) throw new Error('store busy'); return source.receive(t) } }
    await assert.rejects(pollSystem(failing, { registry: registryFor(server.url), config: parsed, system: 'shop' }), /store busy/)
    assert.equal(o.state.get(cursorKey('shop')), undefined, 'nothing of the page counts as read')
    await pollSystem(source, { registry: registryFor(server.url), config: parsed, system: 'shop' })
    assert.deepEqual(o.results.map((r) => r.result), ['stored', 'duplicate', 'stored', 'stored'])
    assert.equal(o.state.get(cursorKey('shop')), 3)

    const controller = new AbortController()
    const aborting = { ...source, receive: async (t) => { controller.abort(); return source.receive(t) } }
    o.state.set(cursorKey('shop'), 0)
    await assert.rejects(pollSystem(aborting, { registry: registryFor(server.url), config: parsed, system: 'shop', signal: controller.signal }), /stopped/)
    assert.equal(o.state.get(cursorKey('shop')), 0)
  })
  it('events outside the scope are still handed in, as filtered (the panel can say why)', async () => {
    const server = await bridge(eventsHandler([event(1)]))
    const { o, source, parsed } = setup()
    o.settings.bridge.config.systems = [{ id: 'other' }]
    await pollSystem(source, { registry: registryFor(server.url), config: parsed, system: 'shop' })
    assert.deepEqual(o.results.map((r) => r.result), ['filtered'])
  })
  it('fails on an unknown system, a refusal or a body that is not an event page; other systems still run', async () => {
    const good = await bridge(eventsHandler([event(1)]))
    const { source, parsed } = setup()
    await assert.rejects(pollSystem(source, { registry: registryFor(good.url), config: parsed, system: 'hr' }), /hr is not in the DSH application registry/)
    const refusing = await bridge(() => ({ status: 401, body: { ok: false, error: 'invalid_service_token' } }))
    await assert.rejects(pollSystem(source, { registry: registryFor(refusing.url), config: parsed, system: 'shop' }), /401.*invalid_service_token/)
    const odd = await bridge(() => ({ status: 200, body: { ok: true, items: [] } }))
    await assert.rejects(pollSystem(source, { registry: registryFor(odd.url), config: parsed, system: 'shop' }), /without events/)

    const two = ConfigSchema.parse({ systems: [{ id: 'hr' }, { id: 'shop' }] })
    await assert.rejects(pollRound(source, { registry: registryFor(good.url), config: two }), /^Error: hr: /)
    assert.equal(source.state.get(cursorKey('shop')), 1, 'shop was read although hr failed')
  })
})

describe('health', () => {
  const pause = (signal) => async () => { await new Promise((resolve) => setTimeout(resolve, 1)); if (pause.stopAfter && --pause.stopAfter === 0) signal.abort() }
  async function loop(o, registry, rounds) {
    const kind = o.kinds.get('bridge')
    const controller = new AbortController()
    let n = rounds
    await watch(o.context(kind), { registry, signal: controller.signal, pause: async () => { if (--n <= 0) controller.abort() } })
    return o.health.get('bridge')
  }
  it('waits for superagent setup, then follows the switch and the list', async () => {
    const waiting = setup(null, { orchestrator: { configured: false } })
    assert.deepEqual(await loop(waiting.o, () => null, 1), { state: 'paused', detail: 'Waiting for the deployment check', code: 'setupPending' })
    const off = fakeOrchestrator({ settings: { bridge: { enabled: false, config: {} } } })
    off.sources.register(createBridgeKind())
    assert.equal((await loop(off, () => null, 1)).code, 'sourceOff')
    const empty = fakeOrchestrator({ settings: { bridge: { enabled: true, config: {} } } })
    empty.sources.register(createBridgeKind())
    assert.deepEqual(await loop(empty, () => null, 1), { state: 'paused', detail: 'No business system is listed' })
  })
  it('is ready after a round, quiet on a single failure and an error after the threshold', async () => {
    const server = await bridge(eventsHandler([event(1), { id: 2 }]))
    const { o } = setup(null, { config: { failuresBeforeError: 2 } })
    const ready = await loop(o, registryFor(server.url), 1)
    assert.equal(ready.state, 'ready')
    assert.equal(ready.detail, '1 events from 1 systems, 1 unreadable skipped')

    const down = await bridge(() => ({ status: 503, body: { ok: false, error: 'unavailable' } }))
    assert.equal((await loop(o, registryFor(down.url), 1)).state, 'ready', 'one failed poll is retried quietly')
    const failed = await loop(o, registryFor(down.url), 2)
    assert.equal(failed.state, 'error')
    assert.equal(failed.code, 'pollFailures')
    assert.match(failed.detail, /^2 consecutive failed polls; last: shop: .*HTTP 503/)
  })
})

describe('the reply path', () => {
  const message = (fields = {}) => ({ id: 'msg-1', kind: 'reply', text: 'Approver: this request waits for your decision.', ticketId: 't1',
    channel: { source: 'bridge', thread: 'bridge:shop:purchase_request:pr-1', address: { system: 'shop', aggregateType: 'purchase_request', aggregateId: 'pr-1', eventId: '1' } }, ...fields })
  const answering = (status, error = 'x') => () => ({ status, body: status < 300 ? { ok: true, proposal: { id: 'p1', kind: 'agent_note', status: 'pending_review' } } : { ok: false, error } })

  it('posts a proposal on the business object with the service token only (the agent never decides)', async () => {
    const server = await bridge(answering(201))
    assert.equal(await sendProposal(registryFor(server.url), () => ({ replyKind: 'agent_note' }), message()), 'sent')
    const [call] = server.callsTo('/bridge/v1/proposals', 'POST')
    assert.deepEqual(call.body, { kind: 'agent_note', payload: { subjectType: 'purchase_request', subjectId: 'pr-1', eventId: 1, messageId: 'msg-1', messageKind: 'reply', text: 'Approver: this request waits for your decision.' } })
    assert.equal(call.headers['x-service-token'], 'test-service-token-0000')
    assert.equal(call.headers['x-delegation-token'], undefined)
    assert.equal(server.calls.filter((c) => /accept|reject|approv|decision/.test(c.path)).length, 0)
  })
  it('a repeat the system already recorded (409) is sent; an object that can never take it is gone; the rest is retried', async () => {
    for (const [status, expected] of [[409, 'sent'], [404, 'gone'], [410, 'gone'], [422, 'gone']]) {
      const server = await bridge(answering(status))
      assert.equal(await sendProposal(registryFor(server.url), () => null, message()), expected, String(status))
    }
    for (const status of [400, 401, 403, 500, 503]) {
      const server = await bridge(answering(status))
      await assert.rejects(sendProposal(registryFor(server.url), () => null, message()), new RegExp(`HTTP ${status}`))
    }
    await assert.rejects(sendProposal(registryFor('http://127.0.0.1:1'), () => null, message()), /could not reach/)
    await assert.rejects(sendProposal(() => null, () => null, message()), /not in the DSH application registry/)
    await assert.rejects(sendProposal(() => null, () => null, message({ channel: { source: 'bridge', address: {} } })), /names no business object/)
  })
  it('uses the configured kind and cuts an overlong text', async () => {
    const server = await bridge(answering(201))
    await sendProposal(registryFor(server.url), () => ({ replyKind: 'ops_note' }), message({ text: 'x'.repeat(MAX_REPLY_CHARS + 10) }))
    const [call] = server.callsTo('/bridge/v1/proposals', 'POST')
    assert.equal(call.body.kind, 'ops_note')
    assert.equal(call.body.payload.text.length, MAX_REPLY_CHARS)
    assert.ok(call.body.payload.text.endsWith('…'))
  })
  it('goes through superagent\'s registry: allowed while replies are on, then sent', async () => {
    const server = await bridge(answering(201))
    const o = fakeOrchestrator({ settings: settings() })
    const dispose = attach(o, { registry: registryFor(server.url), log: quietLogger(), pause: (_ms, signal) => new Promise((r) => { if (signal.aborted) r(); else signal.addEventListener('abort', r, { once: true }) }) })
    cleanup.push(dispose)
    assert.equal(o.sources.channelAllowed(message().channel), true)
    assert.equal(await o.sources.send(message()), 'sent')
    o.settings.bridge.config.reply = 'off'
    assert.equal(o.sources.channelAllowed(message().channel), false)
  })
})

describe('the plugin entry', () => {
  const idle = { pause: (_ms, signal) => new Promise((r) => { if (signal.aborted) r(); else signal.addEventListener('abort', r, { once: true }) }) }
  it('without dsh-superagent: says so once and registers nothing', async () => {
    const c = fakeCordis()
    apply(c.ctx, { notice: 0 })
    await until(() => c.logs.length > 0)
    assert.deepEqual(c.logs, [['info', '[superagent-bridge-source] dsh-superagent is not installed (no "orchestrator" service): the bridge Source is not registered and nothing is read']])
    await c.stop()
  })
  it('with dsh-superagent: registers the kind, polls, and unregisters on stop', async () => {
    const server = await bridge(eventsHandler([event(1)]))
    const c = fakeCordis()
    apply(c.ctx, { notice: 0.05, applications: [{ id: 'shop', apiUrl: server.url, serviceToken: 'test-service-token-0000' }] })
    const o = fakeOrchestrator({ settings: settings() })
    c.provide('orchestrator', o)
    assert.ok(o.kinds.has('bridge'))
    await until(() => o.health.get('bridge')?.state === 'ready')
    assert.equal(o.triggers.size, 1)
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.ok(!c.logs.some(([, text]) => /not installed/.test(text)), 'no "not installed" notice once it is there')
    assert.ok(c.logs.some(([, text]) => /registered the "bridge" Source kind/.test(text)))
    await c.stop()
    assert.equal(o.kinds.has('bridge'), false)
  })
  it('a kind already registered is logged, not thrown', () => {
    const o = fakeOrchestrator({ settings: settings() })
    o.sources.register(createBridgeKind())
    const errors = []
    const dispose = attach(o, { registry: () => null, log: { info() {}, error: (...a) => errors.push(a.join(' ')) }, ...idle })
    assert.match(errors[0], /could not register/)
    assert.equal(typeof dispose, 'function')
  })
  it('a failure that escapes the loop becomes the Source\'s health, not an unhandled rejection', async () => {
    const o = fakeOrchestrator({ settings: settings() })
    const host = { sources: o.sources, context: (kind) => ({ ...o.context(kind), ready: Promise.reject(new Error('store gone')) }) }
    const dispose = attach(host, { registry: () => null, log: quietLogger(), ...idle })
    await until(() => o.health.get('bridge')?.state === 'error')
    assert.equal(o.health.get('bridge').detail, 'store gone')
    await dispose()
  })
})
