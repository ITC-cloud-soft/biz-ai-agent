// Failover on the running pilot, over HTTP: the base model and a backup model (two mock OpenAI-compatible servers), the settings'
// rules, the model gateway the AI plane (DSH) calls, the health numbers, and the knowledge-graph build when the base model is down.
// No real model, no real key.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { S, startWithPeople } from './helpers.mjs'

const GATEWAY_TOKEN = 'gateway-token-for-tests-0123456789abcdef'
const KEYS = { TEST_BASE_KEY: 'base-key-not-real', TEST_BACKUP_KEY: 'backup-key-not-real' }
const QUESTION = 'PRIVATE QUESTION 8841'

function mockModel(name) {
  const m = { name, down: false, refuse: 0, chats: 0, auth: new Set(), url: '' }
  m.server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => {
      m.auth.add(req.headers.authorization ?? '')
      if (m.down) { res.writeHead(503); return res.end(`down, echo: ${raw}`) }
      if (m.refuse) { res.writeHead(m.refuse, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } })) }
      m.chats += 1
      const body = JSON.parse(raw || '{}')
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `stream from ${name}` } }] })}\n\n`)
        return res.end('data: [DONE]\n\n')
      }
      const user = String(body.messages?.at(-1)?.content ?? '')
      const content = /connection test/.test(user) ? '{"ok": true}' : /Document:/.test(user) ? JSON.stringify({ entities: [{ name: 'annual leave', type: 'rule' }, { name: 'manager', type: 'role' }], relations: [{ from: 'manager', to: 'annual leave', type: 'approves' }] }) : `answer from ${name}`
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: 'assistant', content } }] }))
    })
  })
  return m
}
const base = mockModel('base')
const backup = mockModel('backup')
let env
let dir
const admin = () => env.people.admin.web
const put = (body, headers = admin()) => env.call('PUT', '/api/agent/settings', { headers, body })
const gateway = (body, headers = { authorization: `Bearer ${GATEWAY_TOKEN}` }) => fetch(`${env.srv.base}/agent-gateway/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const chat = (extra = {}) => ({ model: 'any', messages: [{ role: 'user', content: QUESTION }], ...extra })
const health = async () => (await env.call('GET', '/api/agent/models/health', { headers: admin() })).body

before(async () => {
  for (const m of [base, backup]) {
    await new Promise((r) => m.server.listen(0, '127.0.0.1', r))
    m.url = `http://127.0.0.1:${m.server.address().port}/v1`
  }
  dir = mkdtempSync(join(tmpdir(), 'leave-failover-test-'))
  env = await startWithPeople({ dataDir: dir, webBase: 'https://leave.example', agentEnv: { ...KEYS, AGENT_MODEL_GATEWAY_TOKEN: GATEWAY_TOKEN }, modelRouter: { cooldownMs: 300 } })
})
after(async () => {
  await env?.srv.stop()
  base.server.close()
  backup.server.close()
  rmSync(dir, { recursive: true, force: true })
})

test('failover is off by default; turning it on needs the backup model and the administrator\'s consent to its destination', async () => {
  const s = (await env.call('GET', '/api/agent/settings', { headers: admin() })).body.settings
  assert.deepEqual(s.llm.failover, { enabled: false, consent: false })
  assert.deepEqual(s.gateway, { available: true, tokenEnv: 'AGENT_MODEL_GATEWAY_TOKEN', path: '/agent-gateway/v1' })
  assert.equal((await put({ llm: { base: { kind: 'openai', baseUrl: base.url, model: 'base-model', apiKeyEnv: 'TEST_BASE_KEY' } } })).status, 200)
  let r = await put({ llm: { failover: { enabled: true, consent: true } } })
  assert.deepEqual([r.status, r.body.error], [400, 'backup_model_required'])
  r = await put({ llm: { backup: { kind: 'openai', baseUrl: backup.url, model: 'backup-model', apiKeyEnv: 'TEST_BACKUP_KEY' } } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.settings.llm.backup.key, { set: true, source: 'env', hint: null })
  r = await put({ llm: { failover: { enabled: true } } })
  assert.deepEqual([r.status, r.body.error], [400, 'failover_consent_required'])
  // people only, administrators only: a manager, a staff member and the AI plane's service token cannot change it
  for (const headers of [env.people.manager.web, env.people.staff1.web, S, await env.delegated(env.people.manager)]) {
    assert.ok([401, 403].includes((await put({ llm: { failover: { enabled: true, consent: true } } }, headers)).status))
  }
  r = await put({ llm: { failover: { enabled: true, consent: true } } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.settings.llm.failover, { enabled: true, consent: true })
  assert.doesNotMatch(JSON.stringify(r.body), /key-not-real/)
  const test = await env.call('POST', '/api/agent/settings/test', { headers: admin(), body: { target: 'backup' } })
  assert.equal(test.body.result.ok, true)
})

test('the gateway: only its own token opens it — no session, no service token, no delegation, no provider key', async () => {
  const before = base.chats + backup.chats
  for (const headers of [{}, env.people.admin.web, S, await env.delegated(env.people.admin), { authorization: `Bearer ${KEYS.TEST_BASE_KEY}` }, { authorization: 'Bearer wrong-token-wrong-token-wrong-token-0000' }]) {
    assert.equal((await gateway(chat(), headers)).status, 401)
  }
  assert.equal(base.chats + backup.chats, before, 'nothing reached a model')
})

test('the base model answers; when it is down the backup answers; when it is back the base model answers again', async () => {
  let r = await gateway(chat())
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('x-agent-model'), 'primary')
  let body = await r.json()
  assert.equal(body.choices[0].message.content, 'answer from base')
  assert.equal(body.model, 'base-model') // the configured model, not the caller's "any"
  assert.ok(base.auth.has(`Bearer ${KEYS.TEST_BASE_KEY}`) && !base.auth.has(`Bearer ${GATEWAY_TOKEN}`), 'the provider sees its own key, never the gateway token')
  base.down = true
  r = await gateway(chat())
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('x-agent-model'), 'backup')
  body = await r.json()
  assert.equal(body.choices[0].message.content, 'answer from backup')
  assert.equal(body.model, 'backup-model')
  const s = await gateway(chat({ stream: true }))
  assert.equal(s.headers.get('x-agent-model'), 'backup')
  assert.match(await s.text(), /stream from backup[\s\S]*\[DONE\]/)
  base.down = false
  r = await gateway(chat())
  assert.equal(r.headers.get('x-agent-model'), 'primary')
  const h = await health()
  assert.equal(h.failover, true)
  assert.deepEqual([h.health.requests, h.health.ok, h.health.failed, h.health.failovers, h.health.successRate], [4, 4, 0, 2, 1])
  assert.equal(h.health.primaryErrors.http_503, 2)
  assert.equal(h.health.breaker.state, 'closed')
  assert.equal(h.health.recent[0].code, 'http_503')
  // numbers and codes only: no question, no key, no provider body
  assert.doesNotMatch(JSON.stringify(h), /PRIVATE QUESTION|key-not-real|echo/)
  // the health numbers are for administrators (people) only
  for (const headers of [env.people.staff1.web, env.people.manager.web, S, await env.delegated(env.people.manager)]) {
    assert.ok([401, 403].includes((await env.call('GET', '/api/agent/models/health', { headers })).status))
  }
})

test('the DSH overlay points the AI plane at the gateway (its token variable), not at the provider', async () => {
  const y = await (await fetch(`${env.srv.base}/api/agent/settings/dsh-overlay`, { headers: admin() })).text()
  assert.match(y, /baseURL: https:\/\/leave\.example\/agent-gateway\/v1/)
  assert.match(y, /apiKeyEnv: AGENT_MODEL_GATEWAY_TOKEN/)
  assert.match(y, /maxRetries: 3/)
  assert.doesNotMatch(y, /TEST_BASE_KEY|127\.0\.0\.1/)
})

test('the knowledge-graph build uses the same router: with the base model down the backup extracts, and nothing is reported as failed', async () => {
  base.down = true
  try {
    const before = backup.chats
    const r = await put({ knowledge: { mode: 'graph' } })
    assert.equal(r.status, 200)
    assert.equal(r.body.knowledge.service, 'lexical+graph')
    assert.deepEqual(r.body.knowledge.failed, [])
    assert.ok(r.body.knowledge.stats.entities > 0)
    assert.ok(backup.chats > before)
  } finally {
    base.down = false
    await put({ knowledge: { mode: 'bm25f' } })
  }
})

test('failover turned off: the gateway still serves the base model, and its failure is the caller\'s to retry (the backup is not asked)', async () => {
  assert.equal((await put({ llm: { failover: { enabled: false } } })).status, 200)
  // enough quiet time is not needed: a closed breaker and no backup → the base model only
  const before = backup.chats
  base.down = true
  try {
    const r = await gateway(chat())
    assert.equal(r.status, 503)
    const body = await r.json()
    assert.equal(body.error.code, 'upstream_http_503')
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE QUESTION|echo/)
    assert.equal(backup.chats, before)
  } finally {
    base.down = false
  }
  const y = await (await fetch(`${env.srv.base}/api/agent/settings/dsh-overlay`, { headers: admin() })).text()
  assert.match(y, /apiKeyEnv: TEST_BASE_KEY/) // direct again
})

test('the administrators get an SNS report when the base model fails and when it is back — once each, counts only', async () => {
  assert.equal((await put({ llm: { failover: { enabled: true, consent: true } } })).status, 200)
  const alerts = async () => (await env.call('GET', '/bridge/v1/events?after=0', { headers: S })).body.events.filter((e) => e.type === 'agent.model_alert')
  // the tests above left the base model failing (one alert per incident): it answers once, which closes that incident
  await new Promise((r) => setTimeout(r, 350))
  assert.equal((await gateway(chat())).headers.get('x-agent-model'), 'primary')
  assert.deepEqual((await alerts()).map((e) => e.payload.alert), ['failover', 'back'], 'the graph build above opened the breaker once')
  const before = (await alerts()).length
  base.down = true
  try {
    for (let i = 0; i < 4; i += 1) assert.equal((await gateway(chat())).status, 200, 'the backup answers every time')
  } finally {
    base.down = false
  }
  let list = (await alerts()).slice(before)
  assert.deepEqual(list.map((e) => [e.payload.alert, e.payload.failures]), [['failover', 3]])
  const to = await env.srv.app.kit.hooks.recipientsFor({ type: 'agent.model_alert', payload: list[0].payload })
  assert.equal(to.template, 'agent.model_failover')
  assert.deepEqual(to.users.map((u) => u.role), ['admin'], 'the report roles (admin by default), nobody else')
  assert.deepEqual(to.paramsFor(to.users[0]), { failures: 3, minutes: 0 })
  assert.doesNotMatch(JSON.stringify(list), /PRIVATE QUESTION|key-not-real|echo/)

  await new Promise((r) => setTimeout(r, 350)) // the cool-down is over: the next request probes the base model
  assert.equal((await gateway(chat())).headers.get('x-agent-model'), 'primary')
  list = (await alerts()).slice(before)
  assert.deepEqual(list.map((e) => e.payload.alert), ['failover', 'back'])
  assert.equal((await env.srv.app.kit.hooks.recipientsFor({ type: 'agent.model_alert', payload: list[1].payload })).template, 'agent.model_back')

  // turned off on the SNS page: nothing is written
  assert.equal((await put({ sns: { reportOn: { models: false } } })).status, 200)
  base.down = true
  try {
    for (let i = 0; i < 3; i += 1) await gateway(chat())
  } finally {
    base.down = false
  }
  assert.equal((await alerts()).length - before, 2)
  assert.equal((await put({ sns: { reportOn: { models: true } } })).status, 200)
})

test('a key that answers again (DSH #15965): "re-check now" marks the 402 recovered, one report each way, the history keeps it', async () => {
  const alerts = async () => (await env.call('GET', '/bridge/v1/events?after=0', { headers: S })).body.events.filter((e) => e.type === 'agent.model_alert')
  const recheck = (slot, headers = admin()) => env.call('POST', '/api/agent/models/recheck', { headers, body: { slot } })
  // the test above left the breaker open (its reports were off): the cool-down ends, one answer closes it
  await new Promise((r) => setTimeout(r, 350))
  assert.equal((await gateway(chat())).headers.get('x-agent-model'), 'primary')
  const before = (await alerts()).length
  base.refuse = 402 // no balance
  try {
    const r = await gateway(chat())
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('x-agent-model'), 'backup')
    let h = (await health()).health
    assert.ok(h.alerts.primaryAuthAt)
    assert.deepEqual(h.keyHistory.map((e) => [e.slot, e.code, e.recoveredAt]), [['primary', 'http_402', null]])
    // still no balance: the re-check says so and changes nothing else
    const still = await recheck('base')
    assert.deepEqual([still.status, still.body.result.ok, still.body.result.code], [200, false, 'http_402'])
    assert.doesNotMatch(JSON.stringify(still.body), /Insufficient Balance/)
  } finally {
    base.refuse = 0
  }
  await new Promise((r) => setTimeout(r, 5_100)) // a re-check of the same model is refused for 5 s (each one is billed)
  const ok = await recheck('base')
  assert.equal(ok.status, 200)
  assert.equal(ok.body.result.ok, true)
  const h = ok.body.health
  assert.equal(h.alerts.primaryAuthAt, null)
  assert.ok(h.alerts.primaryRecoveredAt)
  assert.deepEqual(h.keyHistory.map((e) => [e.slot, e.code, e.recoveredAt]), [['primary', 'http_402', h.alerts.primaryRecoveredAt]])
  assert.deepEqual((await health()).health.keyHistory, h.keyHistory)
  const list = (await alerts()).slice(before)
  assert.deepEqual(list.map((e) => e.payload.alert), ['key_base', 'key_base_recovered'])
  const to = await env.srv.app.kit.hooks.recipientsFor({ type: 'agent.model_alert', payload: list[1].payload })
  assert.equal(to.template, 'agent.model_key_base_recovered')
  // answering again changes nothing more
  assert.equal((await gateway(chat())).headers.get('x-agent-model'), 'primary')
  assert.equal((await alerts()).length - before, 2)
  // administrators only, the two router slots only
  assert.deepEqual([(await recheck('embedding')).status, (await recheck('embedding')).body.error], [400, 'invalid_slot'])
  for (const headers of [env.people.manager.web, S]) assert.ok([401, 403].includes((await recheck('base', headers)).status))
})
