// generateProposals: propose tools generated from the manifest (access: propose, POST /bridge/v1/proposals, flat arguments).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manifestProposeTools, proposalKindOf } from '../src/index.js'
import { equipmentApi, exec, identityFor, linked, load, registryFor, why } from './env.mjs'

test('proposal kind: proposalKinds first, else <ns>_propose_<x> → <ns>_<x>; nothing for other names', () => {
  assert.equal(proposalKindOf('request_propose_status', 'request'), 'request_status')
  assert.equal(proposalKindOf('leave_propose_new_dates', 'leave'), 'leave_new_dates')
  assert.equal(proposalKindOf('facility_propose_reschedule', 'facility', { facility_propose_reschedule: 'inspection_reschedule' }), 'inspection_reschedule')
  assert.equal(proposalKindOf('facility_reschedule', 'facility'), null, 'not the naming rule')
  assert.equal(proposalKindOf('facility_propose_', 'facility'), null)
  assert.equal(proposalKindOf('x_propose_y', 'x', { x_propose_y: 'Bad Kind' }), null, 'an invalid configured kind is not used')
})

test('off by default: no propose tool from the manifest without a hand-written module', async () => {
  const api = await equipmentApi()
  try {
    const { tools } = await load({ registry: registryFor(api), identity: identityFor({ s1: linked('U100') }) })
    assert.equal(tools.has('facility_propose_repair'), false)
  } finally {
    await api.close()
  }
})

test('generateProposals: the manifest\'s propose tool is generated; the hand-written one wins; arguments checked before the API', async () => {
  const api = await equipmentApi()
  try {
    const { tools, service } = await load({
      registry: registryFor(api), identity: identityFor({ s1: linked('U100') }),
      config: { generateProposals: true, proposalKinds: { facility_propose_repair: 'repair_request' } },
    })
    const repair = tools.get('facility_propose_repair')
    assert.ok(repair, 'generated')
    assert.equal(service.list().find((t) => t.name === 'facility_propose_repair').access, 'propose')
    assert.match(repair.description, /^Propose-only \(non-binding\): 修理依頼の起票の提案.*generated from the business manifest/)
    assert.deepEqual(repair.parameters.required, ['equipmentId'])
    assert.equal(repair.parameters.additionalProperties, false)
    await assert.rejects(repair.execute({}, exec('s1')), why(/"equipmentId" is required/))
    await assert.rejects(repair.execute({ equipmentId: 'eq-1', cost: 100 }, exec('s1')), why(/unknown argument\(s\): cost/))
    await assert.rejects(repair.execute({ equipmentId: 12 }, exec('s1')), why(/"equipmentId" must be a string/))
    assert.equal(api.callsTo('/bridge/v1/proposals').length, 0)
    const out = await repair.execute({ equipmentId: ' eq-1 ' }, exec('s1'))
    assert.deepEqual(api.callsTo('/bridge/v1/proposals')[0].body, { kind: 'repair_request', payload: { equipmentId: 'eq-1' } })
    assert.equal(out.proposal.kind, 'repair_request')
    // the example module's facility_propose_reschedule is registered first: the manifest's entry of the same name is skipped
    assert.equal(service.list().find((t) => t.name === 'facility_propose_reschedule').generated, false)
    assert.equal(service.list().find((t) => t.name === 'facility_propose_repair').generated, true)
  } finally {
    await api.close()
  }
})

test('manifestProposeTools: types, enum, date, limits; unsupported shapes and other paths are skipped with a reason', async () => {
  const sent = []
  const app = {
    namespace: 'request', name: 'Requests',
    manifest: () => ({
      tools: [
        { name: 'request_propose_status', description: 'Proposes a new status.', http: 'POST /bridge/v1/proposals', access: 'propose',
          input: { type: 'object', required: ['recordId', 'status'], properties: { recordId: { type: 'integer', minimum: 1 }, status: { enum: ['open', 'done'] }, dueOn: { type: 'string', format: 'date' }, note: { type: 'string', maxLength: 10 }, urgent: { type: 'boolean' } } } },
        { name: 'request_propose_bulk', http: 'POST /bridge/v1/proposals', access: 'propose', input: { type: 'object', properties: { ids: { type: 'array' } } } },
        { name: 'request_propose_other', http: 'POST /api/other', access: 'propose', input: { type: 'object', properties: {} } },
        { name: 'request_make_it', http: 'POST /bridge/v1/proposals', access: 'propose', input: { type: 'object', properties: {} } },
        { name: 'other_propose_x', http: 'POST /bridge/v1/proposals', access: 'propose' },
        { name: 'request_list', http: 'GET /api/records', access: 'read' },
      ],
    }),
  }
  const { tools, skipped } = manifestProposeTools(app, { requestJson: async (name, path, q, o) => { sent.push(o.body); return { proposal: { id: 'p1', kind: o.body.kind, status: 'pending' } } } })
  assert.deepEqual(tools.map((t) => t.name), ['request_propose_status'])
  const reasons = Object.fromEntries(skipped.map((s) => [s.name, s.reason]))
  assert.match(reasons.request_propose_bulk, /unsupported argument\(s\) ids .*write a tool module/)
  assert.match(reasons.request_propose_other, /only POST \/bridge\/v1\/proposals/)
  assert.match(reasons.request_make_it, /no proposal kind/)
  assert.match(reasons.other_propose_x, /outside namespace/)
  const t = tools[0]
  const bad = async (input, re) => assert.rejects(t.execute(input), re)
  await bad({ recordId: 1.5, status: 'open' }, /"recordId" must be an integer/)
  await bad({ recordId: 0, status: 'open' }, /at least 1/)
  await bad({ recordId: 1, status: 'approved' }, /"status" must be one of "open", "done"/)
  await bad({ recordId: 1, status: 'open', dueOn: '2026-02-30' }, /real date/)
  await bad({ recordId: 1, status: 'open', note: 'x'.repeat(11) }, /at most 10 characters/)
  await bad({ recordId: 1, status: 'open', urgent: 'yes' }, /true or false/)
  assert.equal(sent.length, 0)
  await t.execute({ recordId: 7, status: 'done', dueOn: '2026-12-24', urgent: false })
  assert.deepEqual(sent, [{ kind: 'request_status', payload: { recordId: 7, status: 'done', dueOn: '2026-12-24', urgent: false } }])
})
