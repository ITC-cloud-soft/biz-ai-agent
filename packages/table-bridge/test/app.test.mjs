// table-bridge's own behaviour on a SQLite file and on the Bitable source (fake Feishu API): the baseline, events without the
// row's text, the approval written back, the row rules on the AI's reads, proposals, a withdrawn approval, config errors.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { listen } from '@dsh-bridge/server-kit'
import { ConfigError, fieldValue, loadConfig } from '../src/index.mjs'
import { BFF_SECRET, bitableApp, EXAMPLE, exampleApp, SERVICE_TOKEN } from './helpers.mjs'
// the consistency check of @dsh-bridge/testing, by path (table-bridge does not depend on the testing package)
import { checkAggregateCounts } from '../../testing/src/aggregates.mjs'

const ENV = { TABLE_BRIDGE_SERVICE_TOKEN: SERVICE_TOKEN, TABLE_BRIDGE_BFF_SECRET: BFF_SECRET }

async function client(base) {
  const call = async (method, path, { headers = {}, body } = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers }
  }
  const login = async (loginId, password) => {
    const r = await call('POST', '/api/auth/login', { body: { loginId, password } })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return { cookie: r.headers.get('set-cookie').split(';')[0] }
  }
  const service = { 'x-service-token': SERVICE_TOKEN }
  return { call, login, service }
}

for (const kind of ['sqlite', 'bitable']) {
  describe(`table-bridge on ${kind}`, () => {
    let ctx
    let http
    let api
    const pw = 'password-0000'
    const people = {}
    before(async () => {
      ctx = kind === 'bitable' ? await bitableApp() : await exampleApp('sqlite', 'app')
      http = await listen(ctx.app.handler, { port: 0, host: '127.0.0.1' })
      api = await client(http.base)
      for (const [login, role] of [['admin1', 'admin'], ['mgr1', 'manager'], ['mgr2', 'manager'], ['amy', 'staff'], ['ben', 'staff']]) {
        people[login] = await ctx.app.createUser({ loginId: login, password: pw, role, displayName: `Person ${login}`, ref: kind === 'bitable' ? `ou_${login}` : login })
      }
    })
    after(async () => { await http?.stop(); await ctx?.cleanup() })
    const ref = (login) => people[login].ref
    const events = async (after = 0) => (await api.call('GET', `/bridge/v1/events?after=${after}&limit=500`, { headers: api.service })).body.events

    test('rows that exist at the first pass are the baseline; a later status change is one event with ids and status values only', async () => {
      const old = await ctx.table.insert({ title: 'Laptop for Amy Example', status: 'open', assignee: ref('amy') })
      assert.deepEqual(await ctx.app.poll(), [], 'the baseline emits nothing')
      const cursor = await ctx.app.store.latestEventId()
      await ctx.table.setStatus(old, 'done')
      const created = await ctx.app.poll()
      assert.deepEqual(created.map((c) => c.type), ['request.done'])
      const [e] = await events(cursor)
      assert.equal(e.type, 'request.done')
      assert.deepEqual(e.payload, { recordId: String(old), status: 'done', previousStatus: 'open', assigneeUserId: people.amy.id })
      assert.ok(!JSON.stringify(e).includes('Laptop') && !JSON.stringify(e).includes('Amy'), 'never the row\'s text')
      assert.deepEqual(await ctx.app.poll(), [], 'nothing changed: nothing new')
    })

    test('a new row in a notified status: the assignee is told (typed params, a link), nobody else', async () => {
      const id = await ctx.table.insert({ title: 'Check the printer', status: 'open', assignee: ref('ben') })
      const [hit] = await ctx.app.poll()
      assert.equal(hit.type, 'request.open')
      // ben links a chat account, then the DSH asks whom to tell
      const ben = await api.login('ben', pw)
      const code = await api.call('POST', '/bridge/v1/me/link-codes', { headers: ben, body: {} })
      const source = { platform: 'slack', teamId: 'T1', userId: `U-${kind}-ben` }
      assert.equal((await api.call('POST', '/bridge/v1/identities/link', { headers: api.service, body: { code: code.body.code, source } })).status, 200)
      const r = await api.call('GET', `/bridge/v1/notifications/for-event/${hit.eventId}?platforms=slack`, { headers: api.service })
      assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.deepEqual(r.body.recipients.map((x) => x.userId), [people.ben.id])
      const rec = r.body.recipients[0]
      if (kind === 'sqlite') assert.deepEqual(rec.params, { recordNumber: Number(id) })
      assert.equal(rec.link, kind === 'sqlite' ? `/requests/${id}` : `/api/records/${id}`)
    })

    test('the AI reads with the asker\'s rights: staff see their own rows, only the configured columns; another person\'s row is not found', async () => {
      const mine = await ctx.table.insert({ title: 'Amy\'s row', status: 'open', assignee: ref('amy') })
      const theirs = await ctx.table.insert({ title: 'Ben\'s row', status: 'open', assignee: ref('ben') })
      await ctx.app.poll()
      const amy = await api.login('amy', pw)
      const list = await api.call('GET', '/api/records?status=open', { headers: amy })
      assert.equal(list.status, 200)
      const ids = list.body.records.map((r) => String(r[ctx.config.table.primaryKey]))
      assert.ok(ids.includes(String(mine)) && !ids.includes(String(theirs)))
      assert.deepEqual(Object.keys(list.body.records[0]).sort(), [...ctx.config.read.columns].sort())
      assert.equal((await api.call('GET', `/api/records/${theirs}`, { headers: amy })).status, 404)
      assert.equal((await api.call('GET', `/api/records/${mine}`, { headers: amy })).status, 200)
      const mgr = await api.login('mgr1', pw)
      assert.equal((await api.call('GET', `/api/records/${theirs}`, { headers: mgr })).status, 200, 'a manager sees every row')
    })

    test('the count tool: per asker, on the web and through the AI delegation, it counts exactly the rows that the asker list shows', async () => {
      await ctx.table.insert({ title: 'Count A', status: 'open', assignee: ref('amy') })
      await ctx.table.insert({ title: 'Count B', status: 'done', assignee: ref('amy') })
      await ctx.table.insert({ title: 'Count C', status: 'open', assignee: ref('ben') })
      await ctx.app.poll()
      const amy = await api.login('amy', pw)
      const ben = await api.login('ben', pw)
      const mgr = await api.login('mgr1', pw)
      const code = await api.call('POST', '/bridge/v1/me/link-codes', { headers: ben, body: {} })
      const source = { platform: 'slack', teamId: 'T1', userId: `U-${kind}-ben-stats` }
      await api.call('POST', '/bridge/v1/identities/link', { headers: api.service, body: { code: code.body.code, source } })
      const d = (await api.call('POST', '/bridge/v1/delegations', { headers: api.service, body: { source } })).body
      const name = `${ctx.config.table.entity.replace(/_/g, '-')}-stats`
      const problems = await checkAggregateCounts({
        call: api.call,
        askers: { amy, ben, mgr1: mgr, 'ben (AI)': { ...api.service, 'x-delegation-token': d.token } },
        aggregate: `/bridge/v1/aggregates/${name}`,
        list: '/api/records?limit=200',
        items: (b) => b.records,
        cases: [{}, { status: 'open' }, { status: 'done' }],
        groupBy: 'status', groupField: ctx.config.table.status,
      })
      assert.deepEqual(problems, [])
      const manifest = (await api.call('GET', '/bridge/v1/manifest', { headers: api.service })).body
      const tool = manifest.tools.find((t) => t.name === `${ctx.config.table.entity}_stats`)
      assert.equal(tool.http, `GET /bridge/v1/aggregates/${name}`)
      assert.ok(tool.returns.value && tool.roles.includes('staff'))
      const r = await api.call('GET', `/bridge/v1/aggregates/${name}?measure=count&groupBy=title`, { headers: mgr })
      assert.equal(r.status, 400, 'only the declared cuts')
      assert.equal((await api.call('GET', `/bridge/v1/aggregates/${name}?measure=count`)).status, 401)
    })

    test('waiting for approval: a card for the approvers (never the requester); the decision is written back and becomes its own event', async () => {
      const id = await ctx.table.insert({ title: 'New monitor', status: 'pending_approval', requester: ref('mgr2') })
      const created = await ctx.app.poll()
      const opened = created.find((c) => c.type === 'approval.requested')
      assert.ok(opened, JSON.stringify(created))
      const mgr1 = await api.login('mgr1', pw)
      const mgr2 = await api.login('mgr2', pw)
      const list2 = await api.call('GET', '/api/approvals', { headers: mgr2 })
      assert.ok(!list2.body.approvals.some((x) => x.id === opened.approvalId), 'the requester cannot decide their own')
      assert.equal((await api.call('POST', `/api/approvals/${opened.approvalId}/decision`, { headers: mgr2, body: { action: 'approve' } })).status, 403)
      const amy = await api.login('amy', pw)
      assert.equal((await api.call('POST', `/api/approvals/${opened.approvalId}/decision`, { headers: amy, body: { action: 'approve' } })).status, 403, 'staff never decide')
      const cursor = await ctx.app.store.latestEventId()
      const ok = await api.call('POST', `/api/approvals/${opened.approvalId}/decision`, { headers: mgr1, body: { action: 'approve' } })
      assert.equal(ok.status, 200, JSON.stringify(ok.body))
      assert.equal(ok.body.approval.status, 'approved')
      const row = await ctx.table.get(id)
      assert.equal(kind === 'bitable' ? row.fields.状态 : row.status, 'approved', 'written back to the row')
      await ctx.app.poll()
      assert.deepEqual((await events(cursor)).map((e) => e.type), ['approval.decided', 'request.approved'])
      assert.equal((await api.call('POST', `/api/approvals/${opened.approvalId}/decision`, { headers: mgr1, body: { action: 'reject' } })).status, 409, 'once')
    })

    test('a row that leaves the waiting status without a decision withdraws its approval', async () => {
      const id = await ctx.table.insert({ title: 'Chair', status: 'pending_approval', requester: ref('amy') })
      const opened = (await ctx.app.poll()).find((c) => c.type === 'approval.requested')
      await ctx.table.setStatus(id, 'open')
      await ctx.app.poll()
      const mgr1 = await api.login('mgr1', pw)
      assert.ok(!(await api.call('GET', '/api/approvals', { headers: mgr1 })).body.approvals.some((x) => x.id === opened.approvalId))
      const r = await api.call('POST', `/api/approvals/${opened.approvalId}/decision`, { headers: mgr1, body: { action: 'approve' } })
      assert.equal(r.status, 409)
      const row = await ctx.table.get(id)
      assert.equal(kind === 'bitable' ? row.fields.状态 : row.status, 'open', 'nothing written')
    })

    test('the AI proposes, a person accepts: a configured status only, never an approval decision; staff only on their own rows', async () => {
      const id = await ctx.table.insert({ title: 'Desk', status: 'open', assignee: ref('amy') })
      const other = await ctx.table.insert({ title: 'Lamp', status: 'open', assignee: ref('ben') })
      await ctx.app.poll()
      const amy = await api.login('amy', pw)
      const code = await api.call('POST', '/bridge/v1/me/link-codes', { headers: amy, body: {} })
      const source = { platform: 'slack', teamId: 'T1', userId: `U-${kind}-amy` }
      await api.call('POST', '/bridge/v1/identities/link', { headers: api.service, body: { code: code.body.code, source } })
      const d = (await api.call('POST', '/bridge/v1/delegations', { headers: api.service, body: { source } })).body
      const as = { ...api.service, 'x-delegation-token': d.token }
      const key = (v) => (kind === 'sqlite' ? Number(v) : v)
      assert.equal((await api.call('POST', '/bridge/v1/proposals', { headers: as, body: { kind: 'request_status', payload: { recordId: key(id), status: 'approved' } } })).status, 400, 'never an approval decision')
      assert.equal((await api.call('POST', '/bridge/v1/proposals', { headers: as, body: { kind: 'request_status', payload: { recordId: key(other), status: 'done' } } })).status, 422, 'not her row')
      const p = await api.call('POST', '/bridge/v1/proposals', { headers: as, body: { kind: 'request_status', payload: { recordId: key(id), status: 'done' } } })
      assert.equal(p.status, 201, JSON.stringify(p.body))
      let row = await ctx.table.get(id)
      assert.equal(kind === 'bitable' ? row.fields.状态 : row.status, 'open', 'a proposal changes nothing')
      const mgr = await api.login('mgr1', pw)
      assert.equal((await api.call('POST', `/bridge/v1/proposals/${p.body.proposal.id}/accept`, { headers: mgr, body: {} })).status, 200)
      row = await ctx.table.get(id)
      assert.equal(kind === 'bitable' ? row.fields.状态 : row.status, 'done', 'the person\'s acceptance writes it')
    })

    test('the report counts rows per status, among the rows the reader may see', async () => {
      const r = await ctx.app.kit.reports.compute({ id: people.amy.id, role: 'staff', sections: ctx.config.statuses })
      const all = await ctx.app.kit.reports.compute({ id: people.admin1.id, role: 'admin', sections: ctx.config.statuses })
      const total = (x) => Object.values(x.sections).reduce((n, s) => n + s.count, 0)
      assert.ok(total(r) > 0 && total(r) < total(all), `${total(r)} < ${total(all)}`)
    })
  })
}

test('a key of 10+ digits looks like a phone number to the event guard: that row gets no events, the others still do', async () => {
  const logs = []
  const ctx = await exampleApp('sqlite', 'unsafe', { log: (m) => logs.push(m) })
  try {
    await ctx.app.poll()
    const ok = await ctx.table.insert({ title: 'y', status: 'open' })
    await ctx.app.sql('insert into requests (id, title, status, updated_at) values ($1, $2, $3, $4)', [12345678901234, 'x', 'open', 'now'])
    const created = await ctx.app.poll()
    assert.deepEqual(created.map((c) => c.recordId), [String(ok)])
    assert.equal(logs.length, 1)
    assert.ok(!logs[0].includes('12345678901234'), 'the value is never logged')
  } finally { await ctx.cleanup() }
})

test('the Bitable source: an expired tenant token is fetched again once; field values become plain values', async () => {
  const ctx = await bitableApp()
  try {
    await ctx.table.insert({ title: 'x', status: 'open', assignee: 'ou_x' })
    await ctx.app.poll()
    ctx.feishu.revokeTokens()
    await ctx.table.insert({ title: 'y', status: 'open' })
    assert.equal((await ctx.app.poll()).length, 1)
    assert.equal(ctx.feishu.calls.filter((c) => c.endsWith('tenant_access_token/internal')).length, 2)
  } finally { await ctx.cleanup() }
  assert.equal(fieldValue([{ text: 'a', type: 'text' }, { text: 'b', type: 'text' }]), 'ab')
  assert.equal(fieldValue([{ id: 'ou_1', name: 'P' }]), 'ou_1')
  assert.equal(fieldValue({ text: 'site', link: 'https://example.com' }), 'site')
  assert.equal(fieldValue(['a', 'b']), 'a,b')
  assert.equal(fieldValue({ type: 1, value: [{ text: 'v', type: 'text' }] }), 'v')
})

test('the configuration fails fast with every problem at once (and never a silent empty secret)', () => {
  const base = loadConfig({ file: EXAMPLE }, { env: ENV })
  assert.equal(base.table.entity, 'request')
  const bad = {
    database: { kind: 'sqlite', file: ':memory:' },
    table: { name: 'requests; drop table x', statuses: ['open', 'Done!'] },
    events: [{ when: { status: 'missing' } }],
    approval: { when: { status: 'open' }, approve: { status: 'open' }, reject: { status: 'x' }, roles: ['staff'] },
    proposals: { statuses: ['open'] },
    server: { serviceToken: '${NOT_SET_ANYWHERE}' },
  }
  assert.throws(() => loadConfig({ config: bad }, { env: {} }), (e) => {
    assert.ok(e instanceof ConfigError)
    const text = e.problems.join('\n')
    for (const needle of ['table.name', '"Done!"', 'events[0].when.status', 'approval', 'NOT_SET_ANYWHERE']) assert.ok(text.includes(needle), `${needle} in\n${text}`)
    return true
  })
  assert.throws(() => loadConfig({ config: { ...rawExample(), proposals: { statuses: ['approved'] } } }, { env: ENV }), /only the approvers decide it/)
})

function rawExample() {
  return {
    database: { kind: 'sqlite', file: ':memory:' },
    table: { name: 'requests', statuses: ['open', 'pending_approval', 'approved', 'rejected'], columns: { requester: 'requester' } },
    approval: { when: { status: 'pending_approval' }, approve: { status: 'approved' }, reject: { status: 'rejected' } },
  }
}
