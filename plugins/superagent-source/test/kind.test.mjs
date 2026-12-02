// The kind itself: configuration, translation of an event into a Trigger, scope, Policy part, admission, environment, find.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ConfigSchema, KIND, PolicySchema, actorOf, bridgeTrigger, createBridgeKind, eventInfo, key, systemRule, validEvent,
} from '../src/kind.js'
import { event, fakeOrchestrator } from './fakes.mjs'

const config = (fields = {}) => ConfigSchema.parse({ systems: [{ id: 'shop', listen: 'all', addressed: 'assistant.requested', actor: 'decidedByUserId, actorUserId' }], ...fields })

describe('configuration', () => {
  it('defaults receive nothing and reply as proposals of kind agent_note', () => {
    assert.deepEqual(ConfigSchema.parse({}), { systems: [], reply: 'proposal', replyKind: 'agent_note', pollSeconds: 30, batchSize: 100, failuresBeforeError: 3 })
    assert.deepEqual(ConfigSchema.parse(undefined).systems, [])
  })
  it('keeps the rows as written and refuses what it cannot read', () => {
    assert.deepEqual(config().systems, [{ id: 'shop', listen: 'all', addressed: 'assistant.requested', actor: 'decidedByUserId, actorUserId' }])
    for (const bad of [
      { systems: [{ id: 'Shop' }] }, { systems: [{ id: 'shop' }, { id: 'shop' }] }, { systems: [{ id: 'shop', listen: 'some' }] },
      { systems: [{ id: 'shop', addressed: 'Not A Type' }] }, { systems: [{ id: 'shop', actor: 'user-name' }] }, { systems: [{ id: 'shop', extra: 1 }] },
      { reply: 'chat' }, { replyKind: 'Agent Note' }, { pollSeconds: 1 }, { batchSize: 501 }, { other: true }, { systems: 'shop' },
    ]) assert.equal(ConfigSchema.safeParse(bad).success, false, JSON.stringify(bad))
  })
  it('reads a row into its listening rule', () => {
    const rule = systemRule(config(), 'shop')
    assert.deepEqual([...rule.addressed], ['assistant.requested'])
    assert.deepEqual(rule.actorKeys, ['decidedByUserId', 'actorUserId'])
    assert.deepEqual(systemRule(ConfigSchema.parse({ systems: [{ id: 'shop' }] }), 'shop').actorKeys, ['actorUserId'])
    assert.equal(systemRule(config(), 'other'), null)
  })
})

describe('an event becomes a Trigger', () => {
  const rule = systemRule(config(), 'shop')
  it('with a stable id, the business object as its Thread and a reply address on that object', () => {
    const t = bridgeTrigger('shop', event(7), rule)
    assert.equal(t.id, key('bridge', 'shop', '7'))
    assert.equal(t.id, bridgeTrigger('shop', event(7), rule).id, 'the same event always gives the same id')
    assert.notEqual(t.id, bridgeTrigger('other', event(7), rule).id, 'event ids are per system')
    assert.equal(t.source, KIND)
    assert.deepEqual(t.threads, [{ source: 'bridge', id: 'shop:purchase_request:pr-7' }])
    assert.deepEqual(t.channel, { source: 'bridge', thread: 'bridge:shop:purchase_request:pr-7',
      address: { system: 'shop', aggregateType: 'purchase_request', aggregateId: 'pr-7', eventId: '7' } })
    assert.deepEqual(t.meta, { system: 'shop', eventId: 7, type: 'purchase.unanswered', aggregateType: 'purchase_request', aggregateId: 'pr-7' })
    assert.equal(t.at, '2026-12-02T01:00:00.000Z')
    assert.match(t.text, /^purchase\.unanswered on purchase_request pr-7 in shop\.\nPayload: purchaseRequestId=pr-7, requestNumber=1047, daysWaiting=3$/)
  })
  it('a system event names nobody: no actor, not a person (judged like CI)', () => {
    const t = bridgeTrigger('shop', event(1), rule)
    assert.deepEqual(t.actor, { source: 'bridge', id: '' })
    assert.equal(t.human, false)
    assert.equal(t.addressed, undefined)
  })
  it('the person the event names is the actor, as <system>:<user id>, from the first payload key of the row that holds one', () => {
    const t = bridgeTrigger('shop', event(2, { type: 'approval.decided', payload: { decidedByUserId: 'u-9', actorUserId: 'u-1' } }), rule)
    assert.deepEqual(t.actor, { source: 'bridge', id: 'shop:u-9' })
    assert.equal(t.human, true)
    assert.equal(actorOf({ actorUserId: 42 }, ['actorUserId']), '42')
    assert.equal(actorOf({ actorUserId: 'has space' }, ['actorUserId']), '', 'a value that is not an id names nobody')
    assert.equal(actorOf({ requesterUserId: 'u-1' }, ['actorUserId']), '', 'only the keys of the row count')
  })
  it('an event type the row marks as addressed to the agent is a direct request', () => {
    const t = bridgeTrigger('shop', event(3, { type: 'assistant.requested', payload: { actorUserId: 'u-1' } }), rule)
    assert.equal(t.addressed, 'direct')
  })
  it('the manifest gives labels and a link to the object; internal events are marked', () => {
    const manifest = {
      events: { 'purchase.unanswered': { label: 'Purchase request waiting', description: 'Waited 3 days.' }, 'approval.requested': { internal: 'approvals_im' } },
      entities: { purchase_request: { label: 'Purchase request', link: '/purchase-requests/{id}' } },
    }
    const info = eventInfo(manifest, event(4), 'http://127.0.0.1:1/')
    assert.deepEqual(info, { eventLabel: 'Purchase request waiting', description: 'Waited 3 days.', entityLabel: 'Purchase request', link: 'http://127.0.0.1:1/purchase-requests/pr-4' })
    const t = bridgeTrigger('shop', event(4), rule, info)
    assert.equal(t.url, 'http://127.0.0.1:1/purchase-requests/pr-4')
    assert.equal(t.channel.address.url, t.url)
    assert.match(t.text, /^Purchase request waiting \(purchase\.unanswered\) on Purchase request pr-4 in shop\.\nWaited 3 days\./)
    assert.equal(eventInfo(manifest, event(5, { type: 'approval.requested' }), '').internal, true)
    assert.deepEqual(eventInfo(null, event(5), ''), {})
  })
  it('only a Bridge v1 envelope is an event', () => {
    assert.equal(validEvent(event(1)), true)
    for (const bad of [null, { ...event(1), id: 0 }, { ...event(1), id: '1' }, { ...event(1), type: 'Bad' }, { ...event(1), aggregateId: '' },
      { ...event(1), payload: [] }, { ...event(1), at: 'yesterday' }, { ...event(1), aggregateType: 'Purchase' }]) assert.equal(validEvent(bad), false)
  })
})

describe('scope, Policy part and admission', () => {
  const kind = createBridgeKind()
  it('listens to listed systems; observes unaddressed events only where the row receives all of them', () => {
    assert.deepEqual(kind.scope({ meta: { system: 'shop' } }, config()), { listened: true, observed: true, row: 'shop' })
    assert.deepEqual(kind.scope({ meta: { system: 'shop' } }, config({ systems: [{ id: 'shop', listen: 'addressed' }] })), { listened: true, observed: false, row: 'shop' })
    assert.deepEqual(kind.scope({ meta: { system: 'hr' } }, config()), { listened: false, reason: 'system_not_listed' })
    assert.deepEqual(kind.scope({ meta: { system: 'shop', internal: true } }, config()), { listened: false, reason: 'internal_event' })
  })
  it('the Policy part lists business users as <system>:<user id>', () => {
    assert.deepEqual(PolicySchema.parse({}), { allowed: [] })
    assert.deepEqual(PolicySchema.parse({ allowed: [{ id: 'shop:u-1', name: ' Approver ' }, { id: 'shop:7' }] }), { allowed: [{ id: 'shop:u-1', name: 'Approver' }, { id: 'shop:7' }] })
    for (const bad of [{ allowed: [{ id: 'u-1' }] }, { allowed: [{ id: 'shop:u 1' }] }, { allowed: [{ id: 'shop:u-1', role: 'x' }] }, { other: 1 }]) {
      assert.equal(PolicySchema.safeParse(bad).success, false)
    }
    assert.equal(kind.policy.fields[0].key, 'allowed', 'the first field is allowed')
  })
  it('each system is a row of the admission table; unaddressed cells exist only where the row receives every event', () => {
    assert.deepEqual(kind.policy.rows({ systems: [{ id: 'shop', listen: 'all' }, { id: 'hr' }] }).map((r) => [r.id, r.cells]), [
      ['shop', { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true }],
      ['hr', { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false }],
    ])
    assert.deepEqual(kind.policy.rows({ systems: 'broken' }), [])
  })
  it('admission: an allowed person addressing the agent is explicit; a system event follows its row; nothing else is admitted', () => {
    const o = fakeOrchestrator({
      settings: { bridge: { enabled: true, config: config({ systems: [{ id: 'shop', listen: 'all', addressed: 'assistant.requested' }, { id: 'hr', listen: 'addressed' }] }) } },
      policy: { bridge: { allowed: [{ id: 'shop:u-1' }] } },
      admission: { shop: { unlistedUnaddressed: 'inferred' }, hr: { unlistedUnaddressed: 'inferred' } },
    })
    o.sources.register(createBridgeKind())
    const shop = systemRule(o.sources.instance('bridge').config, 'shop')
    const hr = systemRule(o.sources.instance('bridge').config, 'hr')
    const asked = (system, rule, actor) => bridgeTrigger(system, event(1, { type: 'assistant.requested', payload: { actorUserId: actor } }), rule)
    assert.equal(o.gate(asked('shop', shop, 'u-1')), 'explicit')
    assert.equal(o.gate(asked('shop', shop, 'u-2')), 'ignore', 'not on the list: the addressed cell decides (off here)')
    assert.equal(o.gate(bridgeTrigger('shop', event(2), shop)), 'inferred', 'a system event where every event is received')
    assert.equal(o.gate(bridgeTrigger('hr', event(2), hr)), 'ignore', 'a system event where only addressed events are received')
    assert.equal(o.gate(bridgeTrigger('other', event(3), shop)), 'filtered')
  })
})

describe('environment, find and the Channel rule', () => {
  const kind = createBridgeKind()
  it('gives the Executor the system, the event and the object, never a credential', () => {
    const t = bridgeTrigger('shop', event(9), systemRule(config(), 'shop'))
    const values = kind.environment.values({ deployment: {}, config: config(), trigger: t })
    assert.deepEqual(values, { DSH_SUPERAGENT_BRIDGE_SYSTEM: 'shop', DSH_SUPERAGENT_BRIDGE_EVENT_ID: '9', DSH_SUPERAGENT_BRIDGE_EVENT_TYPE: 'purchase.unanswered', DSH_SUPERAGENT_BRIDGE_SUBJECT: 'purchase_request:pr-9' })
    assert.deepEqual(Object.values(kind.environment.values({ deployment: {}, config: config(), trigger: { source: 'github', meta: {} } })), ['', '', '', ''])
    assert.deepEqual(kind.environment.variables.map((v) => v.key), Object.keys(values))
    assert.ok(kind.environment.variables.every((v) => v.key.startsWith('DSH_SUPERAGENT_BRIDGE_')))
  })
  it('finds a business object by its Thread id', () => {
    assert.deepEqual(kind.find('shop:purchase_request:pr-9'), { threads: ['bridge:shop:purchase_request:pr-9'], terms: [] })
    assert.deepEqual(kind.find('bridge:shop:purchase_request:pr-9').threads, ['bridge:shop:purchase_request:pr-9'])
    assert.deepEqual(kind.find('#12').threads, [])
  })
  it('replies only while replies are on and the system is still listed', () => {
    const address = { system: 'shop', aggregateType: 'purchase_request', aggregateId: 'pr-9' }
    assert.equal(kind.channel.allowed(address, config()), true)
    assert.equal(kind.channel.allowed(address, config({ reply: 'off' })), false)
    assert.equal(kind.channel.allowed({ ...address, system: 'hr' }, config()), false)
    assert.deepEqual(kind.channel.link({ ...address, url: 'http://x/pr' }), { url: 'http://x/pr', label: { zh: 'shop 的 purchase_request pr-9', en: 'purchase_request pr-9 in shop' } })
  })
  it('declares one health entry and fields the superagent form can draw', () => {
    assert.deepEqual(kind.health, ['bridge'])
    assert.deepEqual(kind.fields.map((f) => f.key), ['systems', 'reply', 'replyKind', 'pollSeconds', 'batchSize', 'failuresBeforeError'])
    for (const f of [...kind.fields, ...kind.fields.flatMap((f) => f.columns ?? [])]) assert.ok(f.label.zh && f.label.en, f.key)
  })
})
