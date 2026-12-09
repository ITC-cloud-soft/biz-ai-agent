// The declared statistics (GET /bridge/v1/aggregates/leave-requests, the AI tool leave_request_stats) on the running pilot:
// the same numbers as the list screen for every person, on the web and through their AI delegation; nothing undeclared.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { aggregateInputSchema, defineAggregate } from '@dsh-bridge/server-kit'
import { loadManifest } from '@dsh-bridge/server-kit'
import { LEAVE_STATS, MANIFEST_FILE, leaveDays } from '../src/app.mjs'
import { S, startWithPeople } from './helpers.mjs'

let env
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const stats = (headers, q) => env.call('GET', `/bridge/v1/aggregates/leave-requests?${q}`, { headers })
/** What the list screen shows this person (the reference the statistics must agree with). */
const screen = async (headers) => (await env.call('GET', '/api/leave-requests', { headers })).body.leaveRequests

before(async () => {
  env = await startWithPeople()
  // fictional requests: staff1 2 (3 days + 2 days), staff2 1 (5 days), manager 1 (1 day)
  for (const [who, from, to] of [['staff1', 10, 12], ['staff1', 40, 41], ['staff2', 20, 24], ['manager', 30, 30]]) {
    const r = await env.call('POST', '/api/leave-requests', { headers: env.people[who].web, body: { startsOn: day(from), endsOn: day(to) } })
    assert.equal(r.status, 201, JSON.stringify(r.body))
  }
})
after(() => env?.srv.stop())

test('the manifest tool declares exactly the arguments the system accepts', () => {
  const { manifest } = loadManifest({ file: MANIFEST_FILE })
  const tool = manifest.tools.find((t) => t.http === 'GET /bridge/v1/aggregates/leave-requests')
  assert.equal(tool.name, 'leave_request_stats')
  assert.deepEqual(tool.input, aggregateInputSchema(defineAggregate(LEAVE_STATS(() => [], () => () => true))))
})

test('every person, on the web and through the AI, gets the numbers of exactly the requests the list screen shows them', async () => {
  for (const who of ['staff1', 'staff2', 'manager', 'admin']) {
    const web = env.people[who].web
    const rows = await screen(web)
    const days = rows.reduce((a, l) => a + leaveDays(l), 0)
    const ai = await env.delegated(env.people[who])
    for (const headers of [web, ai]) {
      assert.equal((await stats(headers, 'measure=count')).body.value, rows.length, `${who} count`)
      assert.equal((await stats(headers, 'measure=days')).body.value, days, `${who} days`)
      const byStatus = (await stats(headers, 'measure=count&groupBy=status')).body.groups
      assert.equal(byStatus.reduce((a, g) => a + g.value, 0), rows.length)
    }
  }
  assert.equal((await stats(env.people.staff1.web, 'measure=days')).body.value, 5, 'staff1: 3 + 2 days, never anyone else\'s')
  assert.equal((await stats(env.people.manager.web, 'measure=days')).body.value, 11, 'managers see every request: 3 + 2 + 5 + 1')
})

test('a new request of someone else does not change a staff member\'s numbers', async () => {
  const before1 = (await stats(env.people.staff1.web, 'measure=count')).body.value
  assert.equal((await env.call('POST', '/api/leave-requests', { headers: env.people.staff2.web, body: { startsOn: day(50), endsOn: day(52) } })).status, 201)
  assert.equal((await stats(env.people.staff1.web, 'measure=count')).body.value, before1)
  assert.equal((await stats(env.people.staff2.web, 'measure=days&status=pending')).body.value, 8)
})

test('only declared measures, cuts and filters; the answer has numbers and group keys, never rows', async () => {
  const web = env.people.manager.web
  for (const [q, code] of [['measure=salary', 'invalid_measure'], ['measure=count&groupBy=requesterUserId', 'invalid_group_by'], ['measure=count&status=lost', 'invalid_status'], ['measure=count&select=*', 'unknown_parameter'], ['measure=count&from=tomorrow', 'invalid_from']]) {
    const r = await stats(web, q)
    assert.deepEqual([r.status, r.body.error], [400, code], q)
  }
  const r = (await stats(web, `measure=days&groupBy=month&from=${day(0)}`)).body
  assert.deepEqual(Object.keys(r).sort(), ['aggregate', 'asOf', 'filters', 'groupBy', 'groups', 'kind', 'measure', 'ok', 'rows', 'unit'])
  assert.ok(r.groups.every((g) => /^\d{4}-\d{2}$/.test(g.key) && Object.keys(g).sort().join() === 'key,rows,value'))
  assert.ok(!JSON.stringify(r).includes(env.people.staff1.id), 'no employee ID anywhere')
})

test('who may ask: people and their AI; not the service alone, not without credentials', async () => {
  assert.equal((await stats({}, 'measure=count')).status, 401)
  assert.equal((await stats(S, 'measure=count')).status, 403)
})

test('framework checks: the counts agree with each person\'s list (testing checkAggregateCounts); the model gets the field meanings; no advice on the tools', async () => {
  const { checkAggregateCounts } = await import('@dsh-bridge/testing/aggregates')
  const { manifestToolText } = await import('@dsh-bridge/dsh-core')
  const { validateManifest } = await import('@dsh-bridge/protocol')
  const askers = {}
  for (const who of ['admin', 'manager', 'staff1', 'staff2']) {
    askers[who] = env.people[who].web
    askers[`${who} (AI)`] = await env.delegated(env.people[who])
  }
  const problems = await checkAggregateCounts({
    call: (method, path, o) => env.call(method, path, o),
    askers, aggregate: '/bridge/v1/aggregates/leave-requests', list: '/api/leave-requests', items: (b) => b.leaveRequests,
    cases: [{}, { status: 'pending' }], groupBy: 'status',
  })
  assert.deepEqual(problems, [])
  const manifest = loadManifest({ file: MANIFEST_FILE }).manifest
  assert.deepEqual(validateManifest(manifest).advice, [], 'every tool says what it returns and when to use it')
  const stats = manifest.tools.find((t) => t.name === 'leave_request_stats')
  assert.match(manifestToolText(stats), /Returns: value — the number asked for .*calendar days/)
})
