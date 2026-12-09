// The model slots on the running pilot, over HTTP: the light-task model builds the knowledge graph instead of the base model;
// the usage numbers per slot; the limits (the graph build stops sending, the gateway answers 429). Mock models, no real key.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startWithPeople } from './helpers.mjs'

const GATEWAY_TOKEN = 'gateway-token-for-tests-0123456789abcdef'
const KEYS = { TEST_BASE_KEY: 'base-key-not-real', TEST_LIGHT_KEY: 'light-key-not-real' }

function mockModel(name) {
  const m = { name, chats: 0, url: '' }
  m.server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => {
      m.chats += 1
      const body = JSON.parse(raw || '{}')
      const user = String(body.messages?.at(-1)?.content ?? '')
      const content = /connection test/.test(user) ? '{"ok": true}' : /Document:/.test(user) ? JSON.stringify({ entities: [{ name: 'annual leave', type: 'rule' }, { name: 'manager', type: 'role' }], relations: [{ from: 'manager', to: 'annual leave', type: 'approves' }] }) : `answer from ${name}`
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: 'assistant', content } }] }))
    })
  })
  return m
}
const base = mockModel('base')
const light = mockModel('light')
let env
let dir
const admin = () => env.people.admin.web
const put = (body, headers = admin()) => env.call('PUT', '/api/agent/settings', { headers, body })
const health = async () => (await env.call('GET', '/api/agent/models/health', { headers: admin() })).body
const gateway = () => fetch(`${env.srv.base}/agent-gateway/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${GATEWAY_TOKEN}` }, body: JSON.stringify({ model: 'any', messages: [{ role: 'user', content: 'hello' }] }) })

before(async () => {
  for (const m of [base, light]) {
    await new Promise((r) => m.server.listen(0, '127.0.0.1', r))
    m.url = `http://127.0.0.1:${m.server.address().port}/v1`
  }
  dir = mkdtempSync(join(tmpdir(), 'leave-slots-test-'))
  env = await startWithPeople({ dataDir: dir, webBase: 'https://leave.example', agentEnv: { ...KEYS, AGENT_MODEL_GATEWAY_TOKEN: GATEWAY_TOKEN } })
  assert.equal((await put({ llm: { base: { kind: 'openai', baseUrl: base.url, model: 'base-model', apiKeyEnv: 'TEST_BASE_KEY' } } })).status, 200)
})
after(async () => {
  await env?.srv.stop()
  base.server.close()
  light.server.close()
  rmSync(dir, { recursive: true, force: true })
})

test('the light model builds the knowledge graph; the base model is not asked; the numbers per slot say so', async () => {
  let r = await put({ llm: { light: { kind: 'openai', baseUrl: light.url, model: 'small-model', apiKeyEnv: 'TEST_LIGHT_KEY', enabled: true } } })
  assert.equal(r.status, 200)
  assert.equal(r.body.settings.llm.light.enabled, true)
  assert.deepEqual(r.body.settings.llm.light.key, { set: true, source: 'env', hint: null })
  const before = base.chats
  r = await put({ knowledge: { mode: 'graph' } })
  assert.equal(r.status, 200)
  assert.equal(r.body.knowledge.service, 'lexical+graph')
  assert.deepEqual(r.body.knowledge.failed, [])
  assert.ok(light.chats > 0)
  assert.equal(base.chats, before, 'the base model extracted nothing')
  const h = await health()
  assert.equal(h.usage.light.requests, light.chats)
  assert.deepEqual([h.usage.light.failed, h.usage.base.requests], [0, 0])
  assert.deepEqual(h.limits, { base: null, light: null, embedding: null })
  // the connection test of the slot
  const t = await env.call('POST', '/api/agent/settings/test', { headers: admin(), body: { target: 'light' } })
  assert.equal(t.body.result.ok, true)
})

test('limits: the graph build stops at the light model\'s limit; the gateway answers 429 at the base model\'s', async () => {
  const used = (await health()).usage.light.requests
  const sent = light.chats
  assert.equal((await put({ limits: { light: used + 1 } })).status, 200)
  const r = await env.call('POST', '/api/agent/knowledge/rebuild', { headers: admin() })
  // the cache holds every chunk already: nothing to send. A change of the light model empties it → a real build
  assert.equal(r.status, 200)
  assert.equal((await put({ llm: { light: { model: 'small-model-2' } } })).status, 200)
  const h = await health()
  assert.equal(h.usage.light.requests, used + 1, 'one more request, then the limit: nothing else was sent')
  assert.equal(light.chats, sent + 1)
  const st = (await env.call('GET', '/api/agent/settings', { headers: admin() })).body.knowledge
  assert.ok(st.failed.some((f) => /^graph:\d+_chunk/.test(f)), 'the chunks over the limit count as failed')

  assert.equal((await put({ llm: { failover: { enabled: false } } })).status, 200)
  assert.equal((await put({ limits: { base: 2 } })).status, 200)
  assert.equal((await gateway()).status, 200)
  assert.equal((await gateway()).status, 200)
  const over = await gateway()
  assert.equal(over.status, 429)
  assert.equal((await over.json()).error.code, 'daily_limit')
  assert.equal(over.headers.get('retry-after'), '3600')
  assert.equal((await health()).usage.base.requests, 2, 'the refused request was not sent')
  // only administrators set limits
  for (const headers of [env.people.manager.web, env.people.staff1.web, await env.delegated(env.people.manager)]) {
    assert.ok([401, 403].includes((await put({ limits: { base: null } }, headers)).status))
  }
})
