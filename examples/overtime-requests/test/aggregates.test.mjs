// The declared statistics (GET /bridge/v1/aggregates/overtime-requests, the AI tool overtime_request_stats) on the running
// system: the same numbers as the list screen for every person, on the web and through their AI delegation; nothing undeclared.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { aggregateInputSchema, defineAggregate } from '@dsh-bridge/aggregates'
import { addDays, loadManifest, todayIn } from '@dsh-bridge/server-kit'
import { MANIFEST_FILE, OVERTIME_STATS } from '../src/app.mjs'
import { S, startWithPeople } from './helpers.mjs'

let env
const day = (n) => addDays(todayIn('UTC'), n)
const stats = (headers, q) => env.call('GET', `/bridge/v1/aggregates/overtime-requests?${q}`, { headers })
/** What the list screen shows this person (the reference the statistics must agree with). */
const screen = async (headers) => (await env.call('GET', '/api/overtime-requests', { headers })).body.overtimeRequests
const request = (who, workDate, hours, category = 'deadline') => env.call('POST', '/api/overtime-requests', { headers: env.people[who].web, body: { workDate, hours, category } })

before(async () => {
  env = await startWithPeople()
  // fictional requests: staff1 2 (2.5 h + 3 h), staff2 1 (4 h, later rejected), manager 1 (1.5 h)
  for (const [who, d, h] of [['staff1', 5, 2.5], ['staff1', 6, 3], ['staff2', 7, 4], ['manager', 8, 1.5]]) {
    const r = await request(who, day(d), h)
    assert.equal(r.status, 201, JSON.stringify(r.body))
    if (who === 'staff2') assert.equal((await env.call('POST', `/api/approvals/${r.body.approval.id}/decision`, { headers: env.people.manager.web, body: { action: 'reject' } })).status, 200)
  }
})
after(() => env?.srv.stop())

test('the manifest tool declares exactly the arguments the system accepts', () => {
  const { manifest } = loadManifest({ file: MANIFEST_FILE })
  const tool = manifest.tools.find((t) => t.http === 'GET /bridge/v1/aggregates/overtime-requests')
  assert.equal(tool.name, 'overtime_request_stats')
  assert.deepEqual(tool.input, aggregateInputSchema(defineAggregate(OVERTIME_STATS(() => [], () => () => true))))
})

test('every person, on the web and through the AI, gets the numbers of exactly the requests the list screen shows them', async () => {
  for (const who of ['staff1', 'staff2', 'manager', 'admin']) {
    const web = env.people[who].web
    const rows = await screen(web)
    const hours = rows.reduce((a, o) => a + o.hours, 0)
    const ai = await env.delegated(env.people[who])
    for (const headers of [web, ai]) {
      assert.equal((await stats(headers, 'measure=count')).body.value, rows.length, `${who} count`)
      assert.equal((await stats(headers, 'measure=hours')).body.value, hours, `${who} hours`)
      const byStatus = (await stats(headers, 'measure=count&groupBy=status')).body.groups
      assert.equal(byStatus.reduce((a, g) => a + g.value, 0), rows.length)
      const byMonth = (await stats(headers, 'measure=hours&groupBy=month')).body.groups
      assert.equal(byMonth.reduce((a, g) => a + g.value, 0), hours)
    }
  }
  assert.equal((await stats(env.people.staff1.web, 'measure=hours')).body.value, 5.5, 'staff1: 2.5 + 3 hours, never anyone else\'s')
  assert.equal((await stats(env.people.manager.web, 'measure=hours')).body.value, 11, 'managers see every request: 2.5 + 3 + 4 + 1.5')
  const perStatus = Object.fromEntries((await stats(env.people.manager.web, 'measure=hours&groupBy=status')).body.groups.map((g) => [g.key, g.value]))
  assert.deepEqual(perStatus, { pending: 7, rejected: 4 })
  assert.equal((await stats(env.people.staff2.web, 'measure=hours&status=pending')).body.value, 0, 'staff2: their one request was rejected')
  assert.equal((await stats(env.people.staff1.web, 'measure=average_hours')).body.value, 2.75)
})

test('a new request of someone else does not change a staff member\'s numbers', async () => {
  const before1 = (await stats(env.people.staff1.web, 'measure=count')).body.value
  assert.equal((await request('staff2', day(9), 2)).status, 201)
  assert.equal((await stats(env.people.staff1.web, 'measure=count')).body.value, before1)
  assert.equal((await stats(env.people.staff2.web, 'measure=hours&status=pending')).body.value, 2)
})

test('only declared measures, cuts and filters; the answer has numbers and group keys, never rows', async () => {
  const web = env.people.manager.web
  for (const [q, code] of [['measure=salary', 'invalid_measure'], ['measure=count&groupBy=requesterUserId', 'invalid_group_by'], ['measure=count&groupBy=category', 'invalid_group_by'], ['measure=count&status=lost', 'invalid_status'], ['measure=count&select=*', 'unknown_parameter'], ['measure=count&from=tomorrow', 'invalid_from']]) {
    const r = await stats(web, q)
    assert.deepEqual([r.status, r.body.error], [400, code], q)
  }
  const r = (await stats(web, `measure=hours&groupBy=month&from=${day(0)}`)).body
  assert.deepEqual(Object.keys(r).sort(), ['aggregate', 'asOf', 'filters', 'groupBy', 'groups', 'kind', 'measure', 'ok', 'rows', 'unit'])
  assert.equal(r.unit, 'hours')
  assert.ok(r.groups.every((g) => /^\d{4}-\d{2}$/.test(g.key) && Object.keys(g).sort().join() === 'key,rows,value'))
  assert.ok(!JSON.stringify(r).includes(env.people.staff1.id), 'no employee ID anywhere')
})

test('who may ask: people and their AI; not the service alone, not without credentials', async () => {
  assert.equal((await stats({}, 'measure=count')).status, 401)
  assert.equal((await stats(S, 'measure=count')).status, 403)
})
