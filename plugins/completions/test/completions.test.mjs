// bridge-completions: claim model calls from the business system, answer each with DSH's default model (the fallback model when the
// default fails), post the text or an error code. The business API and DSH llm are mocked. Data is fictional.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CompletionError, cleanCompletion, createCompletionService } from '../src/service.js'
import { createGenerate, inject } from '../src/index.js'

const ID = '11111111-2222-4333-8444-555555555555'
const ID2 = '11111111-2222-4333-8444-666666666666'
const CALL = { id: ID, purpose: 'shift.day', system: 'JSON だけで答える', prompt: '{"date":"2026-12-16","visits":[{"v":"V0001"}]}', maxTokens: 16000, fallback: null }
const DEF = { provider: 'deepseek-official', model: 'DeepSeek-V4.1-Flash' }

function fakeApp({ completions = [CALL], claimError = null, answerError = null } = {}) {
  const calls = []
  const app = {
    id: 'care-billing',
    paths: { llmCompletions: '/api/ai/llm-completions', llmCompletionResult: '/api/ai/llm-completions/{id}/result' },
    api: {
      async get(path, opts) { calls.push(['GET', path, opts?.query]); if (claimError) throw claimError; const out = { ok: true, completions }; completions = []; return out },
      async post(path, body) { calls.push(['POST', path, body]); if (answerError) throw answerError; return { ok: true } },
    },
  }
  return { app, calls, registry: { list: () => [app] } }
}
const quiet = { warn() {} }

test('inject declares every service the plugin reads', () => {
  assert.deepEqual([...inject].sort(), ['connection', 'llm', 'typertGateway'])
})

test('cleanCompletion: id, prompt, sizes, maxTokens, fallback shape', () => {
  assert.deepEqual(cleanCompletion(CALL), { ...CALL })
  assert.equal(cleanCompletion({ ...CALL, maxTokens: 0 }).maxTokens, 4000)
  assert.deepEqual(cleanCompletion({ ...CALL, fallback: { provider: 'p', model: 'm', x: 1 } }).fallback, { provider: 'p', model: 'm' })
  assert.equal(cleanCompletion({ ...CALL, fallback: { provider: '', model: 'm' } }).fallback, null)
  for (const bad of [{ ...CALL, id: 'x' }, { ...CALL, prompt: '' }, { ...CALL, prompt: 'x'.repeat(400_001) }, { ...CALL, system: 5 }]) assert.equal(cleanCompletion(bad), null)
})

test('tick: claims, answers with the default model (text, provider/model, usedFallback false)', async () => {
  const { calls, registry } = fakeApp()
  const seen = []
  const service = createCompletionService({ registry, defaultModel: async () => DEF, generate: async (c, r) => { seen.push([c.prompt, r.model]); return '{"assign":[]}' }, logger: quiet })
  await service.tick()
  assert.deepEqual(calls[0], ['GET', '/api/ai/llm-completions', { limit: 2 }])
  assert.deepEqual(calls[1], ['POST', `/api/ai/llm-completions/${ID}/result`, { text: '{"assign":[]}', model: 'deepseek-official/DeepSeek-V4.1-Flash', usedFallback: false }])
  assert.deepEqual(seen, [[CALL.prompt, 'DeepSeek-V4.1-Flash']])
})

test('failover: the default fails (or answers empty) -> the fallback model answers (usedFallback true); no fallback -> { error }', async () => {
  const fb = { provider: 'azure', model: 'gpt-x' }
  const { calls, registry } = fakeApp({ completions: [{ ...CALL, fallback: fb }, { ...CALL, id: ID2, fallback: fb }] })
  let n = 0
  const service = createCompletionService({ registry, defaultModel: async () => DEF, logger: quiet,
    generate: async (c, r) => { n++; if (r.model === DEF.model) { if (c.id === ID) throw new Error('503'); return '  ' } return 'ok' } })
  await service.tick()
  const posts = calls.filter((c) => c[0] === 'POST').map((c) => c[2])
  assert.deepEqual(posts, [{ text: 'ok', model: 'azure/gpt-x', usedFallback: true }, { text: 'ok', model: 'azure/gpt-x', usedFallback: true }])
  assert.equal(service.stats().fallback, 2)
  const none = createCompletionService({ registry: fakeApp().registry, defaultModel: async () => DEF, generate: async () => { throw new CompletionError('timeout') }, logger: quiet })
  assert.deepEqual(await none.run(cleanCompletion(CALL)), { error: 'timeout', model: 'deepseek-official/DeepSeek-V4.1-Flash' })
  // a refused request is not retried on the fallback
  let tried = 0
  const refused = createCompletionService({ registry: fakeApp().registry, defaultModel: async () => DEF, generate: async () => { tried++; throw new CompletionError('refused') }, logger: quiet })
  assert.equal((await refused.run(cleanCompletion({ ...CALL, fallback: fb }))).error, 'refused')
  assert.equal(tried, 1)
})

test('no model configured -> { error: no_model }; 404 -> the app is skipped for a while; 409 answer is quiet', async () => {
  const s = createCompletionService({ registry: fakeApp().registry, defaultModel: async () => null, generate: async () => 'x', logger: quiet })
  assert.deepEqual(await s.run(cleanCompletion(CALL)), { error: 'no_model' })
  const { calls, registry } = fakeApp({ claimError: Object.assign(new Error('nf'), { status: 404 }) })
  const t = createCompletionService({ registry, defaultModel: async () => DEF, generate: async () => 'x', logger: quiet })
  await t.tick(); await t.tick()
  assert.equal(calls.length, 1)
  const warnings = []
  const q = createCompletionService({ registry: fakeApp({ answerError: Object.assign(new Error('c'), { status: 409 }) }).registry, defaultModel: async () => DEF, generate: async () => 'x', logger: { warn: (...a) => warnings.push(a.join(' ')) } })
  await q.tick()
  assert.equal(warnings.length, 0)
})

test('createGenerate: streams the text deltas with temperature 0 and the call\'s maxTokens; errors map to codes', async () => {
  let req
  const gen = createGenerate({ async *stream(o) { req = o; yield { type: 'text-delta', text: '{"a"' }; yield { type: 'other' }; yield { type: 'text-delta', text: ':1}' } } })
  assert.equal(await gen(cleanCompletion(CALL), DEF), '{"a":1}')
  assert.deepEqual({ p: req.provider, m: req.model, t: 'temperature' in req, mt: req.maxTokens, s: req.system }, { p: DEF.provider, m: DEF.model, t: false, mt: 16000, s: CALL.system })
  const logs = []
  const tooLong = createGenerate({ async *stream() { throw Object.assign(new Error('maximum context length exceeded'), { code: 'INVALID_REQUEST', status: 400 }) } }, { warn: (...a) => logs.push(a.join(' ')) })
  await assert.rejects(() => tooLong(cleanCompletion(CALL), DEF), (e) => e.code === 'too_long')
  assert.match(logs[0], /INVALID_REQUEST 400 maximum context/)
  assert.doesNotMatch(logs[0], /V0001/)
})

test('claimLimit / concurrency: claims up to the limit and runs that many at once', async () => {
  const many = Array.from({ length: 4 }, (_, i) => ({ ...CALL, id: `11111111-2222-4333-8444-55555555555${i}` }))
  const { calls, registry } = fakeApp({ completions: many })
  let live = 0, peak = 0
  const service = createCompletionService({ registry, defaultModel: async () => DEF, logger: quiet, limits: { claimLimit: 4, concurrency: 4 },
    generate: async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 20)); live--; return 'ok' } })
  await service.tick()
  assert.deepEqual(calls[0][2], { limit: 4 })
  assert.equal(peak, 4)
  assert.equal(calls.filter((c) => c[0] === 'POST').length, 4)
})
