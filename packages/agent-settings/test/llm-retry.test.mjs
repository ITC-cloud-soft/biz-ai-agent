// The business side's model calls: bounded retries (what is retried, what is not, Retry-After, the limits), the structured-output
// helper (a wrong answer is asked again once, with the problems; then a clear error), and the knowledge-graph build using both.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askJson, buildKnowledgeGraph, checkExtraction, createChat, createEmbedder, isRetryable, LlmError, testConnection, withRetries } from '../src/index.mjs'

const CFG = { kind: 'openai', baseUrl: 'https://model.example/v1', model: 'json-model' }
const answer = (content) => Response.json({ choices: [{ message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } }] })

/** script(n, body) → Response | throws; records the bodies sent. */
function net(script) {
  const sent = []
  const fetch = async (url, init) => {
    sent.push(JSON.parse(init.body))
    return script(sent.length - 1, sent.at(-1))
  }
  return { fetch, sent }
}

test('what is retried: no answer, wait-and-retry, provider errors — never a refusal', () => {
  for (const c of ['timeout', 'unreachable', 'http_408', 'http_429', 'http_500', 'http_502', 'http_503', 'http_529']) assert.equal(isRetryable(c), true, c)
  for (const c of ['http_400', 'http_401', 'http_403', 'http_404', 'http_413', 'http_422', 'bad_answer', 'no_key']) assert.equal(isRetryable(c), false, c)
})

test('withRetries: exponential backoff, the longer Retry-After wins, a limit on tries and on waiting', async () => {
  const slept = []
  const sleep = async (ms) => { slept.push(ms) }
  let n = 0
  const v = await withRetries(async () => { n += 1; if (n < 3) throw new LlmError('http_503'); return 'ok' }, { sleep })
  assert.equal(v, 'ok')
  assert.deepEqual(slept, [500, 1000])

  slept.length = 0
  n = 0
  await assert.rejects(withRetries(async () => { n += 1; throw new LlmError('timeout') }, { sleep, retries: 2 }), { code: 'timeout' })
  assert.equal(n, 3, 'one try and two retries, no more')

  slept.length = 0
  n = 0
  await withRetries(async () => { n += 1; if (n === 1) throw Object.assign(new LlmError('http_429'), { wait: 3000 }); return 'ok' }, { sleep })
  assert.deepEqual(slept, [3000], 'the provider asked for 3 s: waited 3 s, not 0.5 s')

  slept.length = 0
  n = 0
  await assert.rejects(withRetries(async () => { n += 1; throw Object.assign(new LlmError('http_429'), { wait: 60_000 }) }, { sleep }), { code: 'http_429' })
  assert.equal(n, 1, 'a provider that asks for a minute is not waited for')
  assert.deepEqual(slept, [])

  n = 0
  await assert.rejects(withRetries(async () => { n += 1; throw new LlmError('http_400') }, { sleep }), { code: 'http_400' })
  assert.equal(n, 1, 'a refused request is never sent again')
})

test('createChat: retries 503 and 429 (Retry-After), not 401; the connection test sends exactly one request', async () => {
  const slept = []
  const sleep = async (ms) => { slept.push(ms) }
  let n = net((i) => (i === 0 ? new Response('busy', { status: 503 }) : i === 1 ? new Response('', { status: 429, headers: { 'retry-after': '2' } }) : answer({ ok: 1 })))
  assert.deepEqual(await createChat(CFG, 'k', { fetch: n.fetch, sleep }).json([{ role: 'user', content: 'x' }]), { ok: 1 })
  assert.equal(n.sent.length, 3)
  assert.deepEqual(slept, [500, 2000])

  n = net(() => new Response('no', { status: 401 }))
  await assert.rejects(createChat(CFG, 'k', { fetch: n.fetch, sleep }).json([]), { code: 'http_401' })
  assert.equal(n.sent.length, 1)

  n = net(() => new Response('busy', { status: 503 }))
  const r = await testConnection('chat', CFG, 'k', { fetch: n.fetch })
  assert.deepEqual([r.ok, r.error, n.sent.length], [false, 'http_503', 1])
})

test('createEmbedder: build calls are retried, a question is not (BM25F answers it instead)', async () => {
  const slept = []
  const sleep = async (ms) => { slept.push(ms) }
  const emb = { kind: 'openai', baseUrl: 'https://model.example/v1', model: 'emb' }
  let calls = 0
  const fetch = async (url, init) => {
    calls += 1
    if (calls === 1) return new Response('', { status: 500 })
    const { input } = JSON.parse(init.body)
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) })
  }
  const e = createEmbedder(emb, 'k', { fetch, sleep })
  assert.equal((await e.embed(['a', 'b'])).length, 2)
  assert.equal(calls, 2)
  assert.deepEqual(slept, [500])

  calls = 0
  await assert.rejects(e.embed(['question'], { retries: 0 }), /answered 500/)
  assert.equal(calls, 1)

  let refused = 0
  const e2 = createEmbedder(emb, 'k', { fetch: async () => { refused += 1; return new Response('', { status: 400 }) }, sleep })
  await assert.rejects(e2.embed(['a']), /answered 400/)
  assert.equal(refused, 1)
})

test('askJson: a usable answer is taken; a wrong one is asked again with the problems; then a clear error', async () => {
  const check = (v) => (typeof v.n === 'number' ? [] : ['"n" must be a number'])
  let n = net(() => answer({ n: 1 }))
  assert.deepEqual(await askJson(createChat(CFG, 'k', { fetch: n.fetch }), [{ role: 'user', content: 'q' }], { check }), { value: { n: 1 }, tries: 1 })

  n = net((i) => (i === 0 ? answer({ n: 'one' }) : answer({ n: 1 })))
  const out = await askJson(createChat(CFG, 'k', { fetch: n.fetch }), [{ role: 'system', content: 'S' }, { role: 'user', content: 'q' }], { check })
  assert.deepEqual(out, { value: { n: 1 }, tries: 2 })
  const second = n.sent[1].messages
  assert.deepEqual(second.slice(0, 2).map((m) => m.content), ['S', 'q'], 'the original question again')
  assert.equal(second[2].role, 'assistant')
  assert.match(second[3].content, /"n" must be a number/)
  assert.match(second[3].content, /ONLY the JSON object/)

  n = net((i) => (i === 0 ? answer('sorry, here you go: n = 1') : answer({ n: 2 })))
  assert.deepEqual(await askJson(createChat(CFG, 'k', { fetch: n.fetch }), [{ role: 'user', content: 'q' }], { check }), { value: { n: 2 }, tries: 2 })
  assert.equal(n.sent[1].messages.length, 2, 'no assistant turn when the answer was not JSON')
  assert.match(n.sent[1].messages[1].content, /not one JSON object/)

  n = net(() => answer({ n: 'never' }))
  await assert.rejects(askJson(createChat(CFG, 'k', { fetch: n.fetch }), [{ role: 'user', content: 'q' }], { check, tries: 2 }), (e) => e.code === 'bad_answer' && e.problems[0] === '"n" must be a number')
  assert.equal(n.sent.length, 2, 'at most `tries` requests')

  n = net(() => new Response('', { status: 403 }))
  await assert.rejects(askJson(createChat(CFG, 'k', { fetch: n.fetch }), [], { check }), { code: 'http_403' })
  assert.equal(n.sent.length, 1, 'a transport error is not re-asked')
})

test('checkExtraction: only an unusable shape is asked again (unknown entities and long lists are cut, not re-asked)', () => {
  assert.deepEqual(checkExtraction({ entities: [{ name: 'Annual leave', type: 'thing' }], relations: [] }), [])
  assert.deepEqual(checkExtraction({ entities: [{ name: 'A', type: 'x' }], relations: [{ from: 'A', to: 'Unknown', type: 'r' }] }), [])
  assert.deepEqual(checkExtraction({ entities: Array.from({ length: 50 }, (_, i) => ({ name: `E${i}`, type: 't' })) }), [])
  assert.deepEqual(checkExtraction({ nodes: [] }), ['"entities" must be an array'])
  assert.deepEqual(checkExtraction({ entities: [{ name: 'A' }, { title: 'B', type: 't' }] }), ['2 entities have no string "name" and "type"'])
  assert.deepEqual(checkExtraction({ entities: [], relations: [{ from: 'A', to: 3 }] }), ['1 relation(s) have no string "from", "to" and "type"'])
})

test('the graph build: a chunk with a wrong answer is asked once more; the numbers say so', async () => {
  const index = { chunks: [{ id: 'c1', title: 'Handbook', heading: 'Leave', text: 'Managers approve annual leave.' }, { id: 'c2', title: 'Handbook', heading: 'Sick', text: 'Sick leave needs a note.' }] }
  const good = { entities: [{ name: 'Manager', type: 'role' }, { name: 'Annual leave', type: 'thing' }], relations: [{ from: 'Manager', to: 'Annual leave', type: 'approves' }] }
  let i = 0
  const n = net(() => { i += 1; return i === 1 ? answer({ nodes: ['Manager'] }) : answer(good) })
  const { kg, stats } = await buildKnowledgeGraph(index, { chat: createChat(CFG, 'k', { fetch: n.fetch }) })
  assert.equal(n.sent.length, 3, 'c1 twice (re-asked), c2 once')
  assert.deepEqual([stats.extracted, stats.failed, stats.reasked], [2, 0, 1])
  assert.equal(kg.relations.length, 1)

  const bad = net(() => answer({ nodes: [] }))
  const out = await buildKnowledgeGraph(index, { chat: createChat(CFG, 'k', { fetch: bad.fetch }), tries: 2 })
  assert.deepEqual([out.stats.extracted, out.stats.failed, bad.sent.length], [0, 2, 4], 'still wrong after one re-ask: the chunk counts as failed')
})
