// The model router and the model gateway: base model first, the backup when the provider is failing, the circuit breaker, what
// never fails over, streams, the records (metadata only), the settings' rules for turning failover on, the gateway's own token.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  applySettingsPatch, classifyStatus, createModelGatewayHandler, createModelRouter, defaultSettings, dshOverlay, gatewayTokenFrom, publicSettings,
  retryAfterMs, routedChat,
} from '../src/index.mjs'

const PRIMARY = { cfg: { kind: 'openai', baseUrl: 'https://primary.example/v1', model: 'big-model' }, key: 'primary-key-not-real' }
const BACKUP = { cfg: { kind: 'azure-openai', baseUrl: 'https://backup.example', model: 'backup-deployment' }, key: 'backup-key-not-real' }
const OK = (text = 'hello') => Response.json({ choices: [{ message: { role: 'assistant', content: text } }] })
const body = (extra = {}) => ({ model: 'whatever-the-caller-says', messages: [{ role: 'user', content: 'SECRET QUESTION 4711' }], ...extra })

/** A fake network: script[host] = (n, init) => Response | throws; records every call (never asserts on real hosts). */
function net(script) {
  const calls = []
  const fetch = async (url, init) => {
    const host = new URL(url).host
    const n = calls.filter((c) => c.host === host).length
    calls.push({ host, url, headers: init.headers, body: JSON.parse(init.body) })
    const r = script[host]
    if (!r) throw new TypeError('fetch failed')
    return r(n, init)
  }
  return { fetch, calls, to: (host) => calls.filter((c) => c.host === host) }
}
const P = 'primary.example'
const B = 'backup.example'
function make(script, { backup = BACKUP, ...o } = {}) {
  const n = net(script)
  let t = 1_700_000_000_000
  const slept = []
  const logs = []
  const router = createModelRouter({ fetch: n.fetch, now: () => t, sleep: async (ms) => { slept.push(ms) }, log: (l) => logs.push(l), targets: () => ({ primary: PRIMARY, backup }), ...o })
  return { router, ...n, slept, logs, tick: (ms) => { t += ms } }
}

test('classification: what fails over, what waits, what goes back to the caller', () => {
  for (const s of [200, 201]) assert.equal(classifyStatus(s), 'ok')
  for (const s of [401, 402, 403, 408, 500, 502, 503, 504, 529, 599]) assert.equal(classifyStatus(s), 'failover', String(s))
  assert.equal(classifyStatus(429), 'rate')
  for (const s of [400, 404, 413, 422]) assert.equal(classifyStatus(s), 'pass', String(s))
  assert.equal(retryAfterMs('2'), 2000)
  assert.equal(retryAfterMs(null), null)
  assert.equal(retryAfterMs('soon'), null)
  assert.equal(retryAfterMs(new Date(5000).toUTCString(), 2000), 3000)
})

test('the base model answers: the backup is never called, each provider gets its own key and model name', async () => {
  const x = make({ [P]: () => OK('from primary'), [B]: () => OK('from backup') })
  const out = await x.router.request(body())
  assert.equal(out.status, 200)
  assert.equal(out.target, 'primary')
  assert.equal(JSON.parse(out.text).choices[0].message.content, 'from primary')
  assert.equal(x.to(B).length, 0)
  assert.equal(x.to(P)[0].headers.authorization, 'Bearer primary-key-not-real')
  assert.equal(x.to(P)[0].body.model, 'big-model') // the caller's model name is replaced by the configured one
  const h = x.router.health()
  assert.deepEqual([h.requests, h.ok, h.failed, h.failovers, h.successRate], [1, 1, 0, 0, 1])
})

test('the provider is failing (5xx / unreachable / timeout / broken key / empty answer): the backup answers', async () => {
  const cases = {
    http_503: () => new Response('upstream detail that echoes SECRET QUESTION 4711', { status: 503 }),
    http_500: () => new Response('', { status: 500 }),
    unreachable: () => { throw new TypeError('fetch failed') },
    http_401: () => new Response('{"error":"bad key primary-key-not-real"}', { status: 401 }),
    empty_response: () => Response.json({ choices: [] }),
  }
  for (const [code, primary] of Object.entries(cases)) {
    const x = make({ [P]: primary, [B]: () => OK('from backup') })
    const out = await x.router.request(body())
    assert.equal(out.target, 'backup', code)
    assert.equal(out.status, 200, code)
    assert.deepEqual(out.attempts, [{ slot: 'primary', code }, { slot: 'backup', code: 'ok' }])
    // the backup: its own key (Azure header), its deployment in the URL, no model field
    assert.equal(x.to(B)[0].headers['api-key'], 'backup-key-not-real')
    assert.equal(x.to(B)[0].headers.authorization, undefined)
    assert.match(x.to(B)[0].url, /\/openai\/deployments\/backup-deployment\/chat\/completions/)
    assert.equal(x.to(B)[0].body.model, undefined)
    const h = x.router.health()
    assert.deepEqual([h.ok, h.failed, h.failovers, h.primaryErrors[code]], [1, 0, 1, 1], code)
    assert.equal(h.recent[0].outcome, 'failover')
    assert.equal(h.recent[0].code, code)
    if (code === 'http_401') assert.ok(h.alerts.primaryAuthAt, 'a broken key is an alert: it does not heal by itself')
    // the records are metadata: no question, no key, no provider body
    assert.doesNotMatch(JSON.stringify(h), /SECRET QUESTION|key-not-real|upstream detail/)
  }
})

test('no first byte in time: the request moves on; the caller closing is not a provider failure', async () => {
  const hang = (_n, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
  const x = make({ [P]: hang, [B]: () => OK('from backup') }, { firstByteTimeoutMs: 20 })
  const out = await x.router.request(body())
  assert.equal(out.target, 'backup')
  assert.equal(out.attempts[0].code, 'timeout')
  const y = make({ [P]: hang, [B]: () => OK() }, { firstByteTimeoutMs: 5000 })
  const ac = new AbortController()
  const pending = y.router.request(body(), { signal: ac.signal })
  setTimeout(() => ac.abort(new Error('client closed')), 10)
  const gone = await pending
  assert.equal(gone.aborted, true)
  assert.equal(y.to(B).length, 0)
  assert.equal(y.router.health().breaker.failures, 0)
})

test('the request itself is refused (400 …, a content-policy refusal): NO failover, the answer goes back unchanged', async () => {
  const refusal = JSON.stringify({ error: { code: 'content_filter', message: 'The response was filtered.' } })
  for (const status of [400, 404, 413, 422]) {
    const x = make({ [P]: () => new Response(refusal, { status, headers: { 'content-type': 'application/json' } }), [B]: () => OK('from backup') })
    const out = await x.router.request(body())
    assert.equal(out.status, status)
    assert.equal(out.target, 'primary')
    assert.equal(out.text, refusal)
    assert.equal(x.to(B).length, 0, 'the backup is not a way around the base model\'s refusal')
    const h = x.router.health()
    assert.deepEqual([h.rejected, h.failed, h.failovers, h.breaker.failures], [1, 0, 0, 0])
  }
})

test('429: a short wait is waited once on the same model; a long one moves to the backup', async () => {
  const short = make({ [P]: (n) => (n === 0 ? new Response('', { status: 429, headers: { 'retry-after': '1' } }) : OK('second try')), [B]: () => OK('from backup') })
  const a = await short.router.request(body())
  assert.equal(a.target, 'primary')
  assert.deepEqual(short.slept, [1000])
  assert.equal(short.to(B).length, 0)
  const long = make({ [P]: () => new Response('', { status: 429, headers: { 'retry-after': '30' } }), [B]: () => OK('from backup') })
  const b = await long.router.request(body())
  assert.equal(b.target, 'backup')
  assert.deepEqual(long.slept, [])
  assert.equal(b.attempts[0].code, 'http_429')
})

test('without a backup: the caller sees the provider\'s own status (its retry rules can read it), never its body', async () => {
  const x = make({ [P]: () => new Response('detail with SECRET QUESTION 4711', { status: 503 }) }, { backup: null })
  const out = await x.router.request(body())
  assert.equal(out.status, 503)
  assert.equal(out.target, null)
  assert.equal(JSON.parse(out.text).error.code, 'upstream_http_503')
  assert.doesNotMatch(out.text, /SECRET/)
  const y = make({ [P]: () => new Response('', { status: 429, headers: { 'retry-after': '30' } }) }, { backup: null })
  const limited = await y.router.request(body())
  assert.deepEqual([limited.status, limited.retryAfter], [429, 30])
  const z = make({}, { backup: null })
  assert.equal((await z.router.request(body())).status, 502)
})

test('both models fail: 503 model_unavailable, counted as a failure', async () => {
  const x = make({ [P]: () => new Response('', { status: 502 }), [B]: () => new Response('', { status: 401 }) })
  const out = await x.router.request(body())
  assert.equal(out.status, 503)
  assert.equal(JSON.parse(out.text).error.code, 'model_unavailable')
  const h = x.router.health()
  assert.deepEqual([h.ok, h.failed, h.successRate], [0, 1, 0])
  assert.ok(h.alerts.backupAuthAt)
  assert.equal(h.recent[0].code, 'primary:http_502 backup:http_401')
})

test('circuit breaker: after 3 failures the backup is asked first; after the cool-down one request probes the base model', async () => {
  let primaryUp = false
  const x = make({ [P]: () => (primaryUp ? OK('from primary') : new Response('', { status: 503 })), [B]: () => OK('from backup') }, { threshold: 3, cooldownMs: 60_000 })
  for (let i = 0; i < 3; i += 1) assert.equal((await x.router.request(body())).target, 'backup')
  assert.equal(x.to(P).length, 3)
  assert.equal(x.router.health().breaker.state, 'open')
  assert.equal(x.logs.length, 1)
  // open: the base model is not asked at all (no waiting for it to fail first)
  for (let i = 0; i < 5; i += 1) assert.equal((await x.router.request(body())).target, 'backup')
  assert.equal(x.to(P).length, 3)
  assert.equal(x.router.health().recent[0].code, 'breaker_open')
  // cool-down over, still down: one probe, then open again
  x.tick(60_001)
  assert.equal(x.router.health().breaker.state, 'probing')
  assert.equal((await x.router.request(body())).target, 'backup')
  assert.equal(x.to(P).length, 4)
  assert.equal(x.router.health().breaker.state, 'open')
  assert.equal((await x.router.request(body())).target, 'backup')
  assert.equal(x.to(P).length, 4)
  // the provider is back: the probe succeeds and everything returns to the base model
  x.tick(60_001)
  primaryUp = true
  assert.equal((await x.router.request(body())).target, 'primary')
  assert.equal(x.router.health().breaker.state, 'closed')
  assert.equal((await x.router.request(body())).target, 'primary')
  assert.match(x.logs.at(-1), /answering again/)
})

const sse = (chunks, { breakAfter = null } = {}) => new Response(new ReadableStream({
  async pull(c) {
    const i = this.i ?? 0
    this.i = i + 1
    if (breakAfter !== null && i === breakAfter) { c.error(new Error('socket hang up')); return }
    if (i >= chunks.length) { c.close(); return }
    c.enqueue(new TextEncoder().encode(chunks[i]))
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } })
async function drain(stream) {
  let text = ''
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text
    text += new TextDecoder().decode(value)
  }
}

test('streams: passed through; no first byte → the backup; broken half-way → the caller sees it break and the breaker counts it', async () => {
  const x = make({ [P]: () => sse(['data: {"a":1}\n\n', 'data: [DONE]\n\n']), [B]: () => OK() })
  const out = await x.router.request(body({ stream: true }))
  assert.equal(out.target, 'primary')
  assert.equal(out.contentType, 'text/event-stream')
  assert.equal(await drain(out.stream), 'data: {"a":1}\n\ndata: [DONE]\n\n')
  // a 200 that never sends a byte is a failed provider, not an answer
  const y = make({ [P]: () => sse([]), [B]: () => sse(['data: {"b":1}\n\n']) })
  const moved = await y.router.request(body({ stream: true }))
  assert.equal(moved.target, 'backup')
  assert.equal(moved.attempts[0].code, 'empty_response')
  assert.equal(await drain(moved.stream), 'data: {"b":1}\n\n')
  // broken after the first bytes: another model cannot continue it
  const z = make({ [P]: () => sse(['data: {"a":1}\n\n', 'never'], { breakAfter: 1 }), [B]: () => OK() })
  const broken = await z.router.request(body({ stream: true }))
  assert.equal(broken.target, 'primary')
  await assert.rejects(drain(broken.stream))
  assert.equal(z.to(B).length, 0)
  assert.equal(z.router.health().breaker.failures, 1)
  assert.equal(z.router.health().recent[0].code, 'stream_broken')
})

test('routedChat (the knowledge-graph build): one JSON object; when no model answers it tries again with backoff, then gives a code', async () => {
  const x = make({ [P]: (n) => (n < 2 ? new Response('', { status: 503 }) : OK('```json\n{"entities":[]}\n```')) }, { backup: null })
  const slept = []
  const chat = routedChat(x.router, { model: 'big-model', sleep: async (ms) => { slept.push(ms) } })
  assert.equal(chat.model, 'big-model')
  assert.deepEqual(await chat.json([{ role: 'user', content: 'x' }]), { entities: [] })
  assert.deepEqual(slept, [500, 1000])
  assert.deepEqual(x.to(P)[0].body.response_format, { type: 'json_object' })
  const down = make({ [P]: () => new Response('', { status: 503 }), [B]: () => new Response('', { status: 500 }) })
  await assert.rejects(routedChat(down.router, { model: 'm', sleep: async () => {} }).json([]), (e) => e.code === 'http_500')
  const refused = make({ [P]: () => new Response('{}', { status: 400 }) }, { backup: null })
  await assert.rejects(routedChat(refused.router, { model: 'm', sleep: async () => {} }).json([]), (e) => e.code === 'http_400')
  assert.equal(refused.to(P).length, 1, 'a refused request is not retried')
})

test('settings: failover needs a complete backup model, the consent to its destination and the gateway token; the consent is per destination', () => {
  const ROLES = ['admin', 'manager', 'staff']
  const o = { roles: ROLES, gatewayAvailable: true }
  let s = defaultSettings()
  assert.deepEqual(s.llm.failover, { enabled: false, consent: false })
  const code = (patch, opts = o) => { try { applySettingsPatch(s, patch, opts); return null } catch (e) { return e.code } }
  assert.equal(code({ llm: { failover: { enabled: true, consent: true } } }), 'backup_model_required')
  s = applySettingsPatch(s, { llm: { backup: { kind: 'openai', baseUrl: 'https://backup.example/v1', model: 'small', apiKeyEnv: 'BACKUP_KEY' } } }, o)
  assert.equal(code({ llm: { failover: { enabled: true } } }), 'failover_consent_required')
  assert.equal(code({ llm: { failover: { enabled: true, consent: true } } }, { roles: ROLES, gatewayAvailable: false }), 'gateway_token_required')
  assert.equal(code({ llm: { failover: { enabled: 'yes' } } }), 'invalid_settings')
  assert.equal(code({ llm: { failover: { enabled: true, consent: true, other: 1 } } }), 'invalid_settings')
  s = applySettingsPatch(s, { llm: { failover: { enabled: true, consent: true } } }, o)
  assert.deepEqual(s.llm.failover, { enabled: true, consent: true })
  // another model at the same endpoint keeps the consent; another endpoint needs it again — and failover is off until then
  const sameHost = applySettingsPatch(s, { llm: { backup: { model: 'smaller' } } }, o)
  assert.deepEqual(sameHost.llm.failover, { enabled: true, consent: true })
  const moved = applySettingsPatch(s, { llm: { backup: { baseUrl: 'https://elsewhere.example/v1' } } }, o)
  assert.deepEqual(moved.llm.failover, { enabled: false, consent: false })
  const movedWithConsent = applySettingsPatch(s, { llm: { backup: { baseUrl: 'https://elsewhere.example/v1' }, failover: { enabled: true, consent: true } } }, o)
  assert.deepEqual(movedWithConsent.llm.failover, { enabled: true, consent: true })
  // withdrawing the consent turns failover off; an incomplete backup cannot stay on
  assert.deepEqual(applySettingsPatch(s, { llm: { failover: { consent: false } } }, o).llm.failover, { enabled: false, consent: false })
  assert.equal(code({ llm: { backup: { model: '' } } }), 'backup_model_required')
  // the public view: the backup's key status, never a key
  const pub = publicSettings(s, { env: { BACKUP_KEY: 'backup-key-not-real' } })
  assert.deepEqual(pub.llm.backup.key, { set: true, source: 'env', hint: null })
  assert.doesNotMatch(JSON.stringify(pub), /backup-key-not-real/)
  // a settings file written before failover existed loads with failover off
  assert.equal(gatewayTokenFrom({ AGENT_MODEL_GATEWAY_TOKEN: 'short' }), null)
  assert.equal(gatewayTokenFrom({ AGENT_MODEL_GATEWAY_TOKEN: 'g'.repeat(32) }), 'g'.repeat(32))
})

test('the DSH overlay: the provider directly, or this system\'s gateway when failover is on; bounded retries either way', () => {
  const base = { kind: 'openai', baseUrl: 'https://primary.example/v1', model: 'big-model', apiKeyEnv: 'ACME_LLM_KEY' }
  const direct = dshOverlay(base)
  assert.match(direct, /baseURL: https:\/\/primary\.example\/v1/)
  assert.match(direct, /apiKeyEnv: ACME_LLM_KEY/)
  assert.match(direct, /retryPolicy:\n {10}mode: normal\n {10}maxRetries: 3/)
  const viaGateway = dshOverlay(base, { gateway: { url: 'https://app.example/agent-gateway/v1', tokenEnv: 'AGENT_MODEL_GATEWAY_TOKEN' } })
  assert.match(viaGateway, /baseURL: https:\/\/app\.example\/agent-gateway\/v1/)
  assert.match(viaGateway, /apiKeyEnv: AGENT_MODEL_GATEWAY_TOKEN/)
  assert.doesNotMatch(viaGateway, /ACME_LLM_KEY|primary\.example/) // DSH no longer knows the provider or its key variable
  assert.match(viaGateway, /model: big-model/)
})

test('the gateway endpoint: its own bearer token (404 without one configured, 401 for a wrong one), JSON and streams pass through', async (t) => {
  const TOKEN = 't'.repeat(40)
  let token = null
  const x = make({ [P]: (n, init) => (JSON.parse(init.body).stream ? sse(['data: {"a":1}\n\n', 'data: [DONE]\n\n']) : new Response('', { status: 503 })), [B]: () => OK('from backup') })
  const handle = createModelGatewayHandler({ router: x.router, token: () => token })
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => { handle({ req, res, body: raw ? JSON.parse(raw) : null }).catch(() => res.destroy()) })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/agent-gateway/v1/chat/completions`
  const post = (b, auth) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(b) })
  assert.equal((await post(body(), TOKEN)).status, 404) // no token in the environment: the endpoint does not exist
  token = TOKEN
  assert.equal((await post(body())).status, 401)
  assert.equal((await post(body(), 'x'.repeat(40))).status, 401)
  assert.equal((await post(body(), PRIMARY.key)).status, 401) // a provider key is not the gateway token
  assert.equal(x.calls.length, 0, 'nothing reaches a model without the token')
  assert.equal((await post({ nope: true }, TOKEN)).status, 400)
  const json = await post(body(), TOKEN)
  assert.equal(json.status, 200)
  assert.equal(json.headers.get('x-agent-model'), 'backup')
  assert.equal((await json.json()).choices[0].message.content, 'from backup')
  const stream = await post(body({ stream: true }), TOKEN)
  assert.equal(stream.headers.get('content-type'), 'text/event-stream')
  assert.equal(stream.headers.get('x-agent-model'), 'primary')
  assert.equal(await stream.text(), 'data: {"a":1}\n\ndata: [DONE]\n\n')
})

test('alerts: one per change of state — failover, back, a refused key, neither model answering (not more than every 30 min)', async () => {
  const alerts = []
  let primaryDown = true
  let backupDown = false
  const m = make({
    [P]: () => (primaryDown ? new Response('down', { status: 503 }) : OK('p')),
    [B]: () => (backupDown ? new Response('down', { status: 502 }) : OK('b')),
  }, { onAlert: (a) => alerts.push(a) })
  for (let i = 0; i < 5; i += 1) await m.router.request(body())
  assert.deepEqual(alerts.map((a) => [a.kind, a.failures]), [['failover', 3]], 'the breaker opened once: one alert, not one per request')
  m.tick(61_000)
  primaryDown = false
  await m.router.request(body())
  assert.deepEqual(alerts.map((a) => a.kind), ['failover', 'back'])
  assert.equal(alerts[1].minutes, 1)
  await m.router.request(body())
  assert.equal(alerts.length, 2, 'all quiet again: nothing more')

  // both down: "unavailable" at most every 30 minutes
  primaryDown = true
  backupDown = true
  for (let i = 0; i < 4; i += 1) await m.router.request(body())
  assert.deepEqual(alerts.slice(2).map((a) => a.kind), ['unavailable', 'failover'])
  m.tick(31 * 60_000)
  await m.router.request(body())
  assert.equal(alerts.filter((a) => a.kind === 'unavailable').length, 2)
  assert.doesNotMatch(JSON.stringify(alerts), /SECRET QUESTION|key-not-real|down/)
})

test('alerts: a refused key is reported once per model; without a backup the breaker reports "failing"', async () => {
  const alerts = []
  const m = make({ [P]: () => new Response('no', { status: 401 }), [B]: () => new Response('no', { status: 403 }) }, { onAlert: (a) => alerts.push(a) })
  for (let i = 0; i < 3; i += 1) await m.router.request(body())
  assert.deepEqual(alerts.map((a) => a.kind), ['key_base', 'key_backup', 'unavailable', 'failover'])

  const solo = []
  const n = make({ [P]: () => new Response('busy', { status: 500 }) }, { backup: null, onAlert: (a) => solo.push(a) })
  for (let i = 0; i < 4; i += 1) await n.router.request(body())
  assert.deepEqual(solo.map((a) => [a.kind, a.failures]), [['failing', 3]], 'no backup: "failing", and no separate "unavailable"')
  const thrower = make({ [P]: () => new Response('busy', { status: 500 }) }, { backup: null, onAlert: () => { throw new Error('report broke') } })
  for (let i = 0; i < 3; i += 1) assert.equal((await thrower.router.request(body())).status, 500, 'a broken report never breaks a request')
})

test('402 (no balance, or the project\'s spending limit): the backup answers, reported once as a key alert without the provider\'s text', async () => {
  const alerts = []
  const limit = () => Response.json({ message: 'Project p-1 has reached its monthly spending limit', code: 'ACCOUNT_QUOTA' }, { status: 402 })
  const m = make({ [P]: limit, [B]: () => OK('from backup') }, { onAlert: (a) => alerts.push(a) })
  const out = await m.router.request(body())
  assert.equal(out.status, 200)
  assert.equal(out.target, 'backup')
  await m.router.request(body())
  assert.deepEqual(alerts.map((a) => a.kind), ['key_base'], 'once, not once per request')
  assert.doesNotMatch(JSON.stringify(alerts), /spending limit|ACCOUNT_QUOTA|p-1/)

  // without a backup the caller still gets the provider's own 402 (its message says what to fix)
  const n = make({ [P]: limit }, { backup: null })
  const solo = await n.router.request(body())
  assert.equal(solo.status, 402)
  assert.match(solo.text, /monthly spending limit/)
})

test('a key that answers again (DSH #15965): the failure is marked recovered once, one report, the history keeps it', async () => {
  const alerts = []
  let broke = true
  const limit = () => Response.json({ message: 'insufficient balance' }, { status: 402 })
  const m = make({ [P]: () => (broke ? limit() : OK('from primary')), [B]: () => OK('from backup') }, { onAlert: (a) => alerts.push(a) })
  for (let i = 0; i < 4; i += 1) assert.equal((await m.router.request(body())).target, 'backup')
  assert.deepEqual(alerts.map((a) => a.kind), ['key_base', 'failover'])
  const failedAt = m.router.health().alerts.primaryAuthAt
  assert.deepEqual(m.router.health().keyHistory, [{ slot: 'primary', code: 'http_402', at: failedAt, recoveredAt: null }])

  // the balance is topped up: after the cool-down the probe reaches the base model, which answers
  broke = false
  m.tick(10 * 60_000)
  assert.equal((await m.router.request(body())).target, 'primary')
  await m.router.request(body())
  await m.router.request(body())
  assert.deepEqual(alerts.map((a) => a.kind), ['key_base', 'failover', 'key_base_recovered'], 'one report for the answer: no extra "back", nothing twice')
  assert.equal(alerts[2].minutes, 10)
  const h = m.router.health()
  assert.equal(h.alerts.primaryAuthAt, null)
  assert.ok(h.alerts.primaryRecoveredAt)
  assert.equal(h.breaker.state, 'closed')
  // (b) the failure is kept, with the time it recovered — never deleted
  assert.deepEqual(h.keyHistory, [{ slot: 'primary', code: 'http_402', at: failedAt, recoveredAt: h.alerts.primaryRecoveredAt }])
  assert.equal(h.recent[0].outcome, 'recovered')
  assert.doesNotMatch(JSON.stringify(h) + JSON.stringify(alerts), /insufficient balance/)

  // it breaks again: a new alert and a second history entry; the first one stays recovered
  broke = true
  await m.router.request(body())
  assert.equal(alerts.at(-1).kind, 'key_base')
  assert.equal(m.router.health().alerts.primaryRecoveredAt, null, 'an open alert again')
  assert.deepEqual(m.router.health().keyHistory.map((e) => Boolean(e.recoveredAt)), [false, true])
})

test('a refused request (400) is not proof that the key works: the key alert stays open', async () => {
  const alerts = []
  let answer = () => new Response('no', { status: 401 })
  const m = make({ [P]: (n) => answer(n), [B]: () => OK('from backup') }, { onAlert: (a) => alerts.push(a) })
  await m.router.request(body())
  answer = () => new Response('{"error":"bad request"}', { status: 400 })
  assert.equal((await m.router.request(body())).status, 400)
  assert.ok(m.router.health().alerts.primaryAuthAt)
  assert.deepEqual(alerts.map((a) => a.kind), ['key_base'])
})

test('the backup model\'s key recovers too: key_backup_recovered once', async () => {
  const alerts = []
  let backupBroke = true
  const m = make({ [P]: () => new Response('', { status: 503 }), [B]: () => (backupBroke ? new Response('no', { status: 403 }) : OK('from backup')) }, { onAlert: (a) => alerts.push(a) })
  await m.router.request(body())
  backupBroke = false
  m.tick(31 * 60_000)
  await m.router.request(body())
  await m.router.request(body())
  assert.deepEqual(alerts.map((a) => a.kind).filter((k) => k.startsWith('key_')), ['key_backup', 'key_backup_recovered'])
  assert.equal(alerts.find((a) => a.kind === 'key_backup_recovered').minutes, 31)
  assert.deepEqual(m.router.health().keyHistory.map((e) => [e.slot, e.code, Boolean(e.recoveredAt)]), [['backup', 'http_403', true]])
})

test('re-check now: one one-token request to one model; an answer marks it recovered, a refused key opens the alert', async () => {
  const alerts = []
  let broke = true
  const m = make({ [P]: () => (broke ? Response.json({ m: 'quota' }, { status: 402 }) : OK('.')), [B]: () => OK('from backup') }, { onAlert: (a) => alerts.push(a) })
  // (c) the re-check itself finds the broken key
  const first = await m.router.recheck('primary')
  assert.deepEqual([first.ok, first.slot, first.code], [false, 'primary', 'http_402'])
  assert.ok(m.router.health().alerts.primaryAuthAt)
  assert.equal(m.to(P).at(-1).body.max_tokens, 1)
  assert.equal(m.to(P).at(-1).body.stream, undefined)
  assert.equal(m.to(P).at(-1).body.model, 'big-model')
  assert.equal(m.router.health().requests, 0, 'not counted in the 24-hour numbers')
  assert.equal(m.router.health().breaker.failures, 0, 'nor in the breaker')

  broke = false
  assert.equal((await m.router.recheck('primary')).code, 'too_soon', 'every re-check is billed: not twice within seconds')
  m.tick(5_000)
  const again = await m.router.recheck('primary')
  assert.equal(again.ok, true)
  const h = m.router.health()
  assert.equal(h.alerts.primaryAuthAt, null)
  assert.ok(h.alerts.primaryRecoveredAt)
  assert.equal(h.keyHistory[0].recoveredAt, h.alerts.primaryRecoveredAt)
  assert.deepEqual(alerts.map((a) => a.kind), ['key_base', 'key_base_recovered'])
  m.tick(5_000)
  assert.equal((await m.router.recheck('primary')).ok, true)
  assert.equal(alerts.length, 2, 'a healthy model re-checked again: no report')

  const solo = make({ [P]: () => OK('.') }, { backup: null })
  assert.deepEqual(await solo.router.recheck('backup'), { ok: false, slot: 'backup', ms: 0, code: 'not_configured' })
  await assert.rejects(() => solo.router.recheck('nope'), TypeError)
})
