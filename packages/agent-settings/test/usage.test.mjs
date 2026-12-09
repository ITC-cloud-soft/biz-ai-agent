// The model slots: the light-task model (settings, the gate), the usage numbers per slot and the limits (usage.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applySettingsPatch, defaultSettings } from '../src/index.mjs'
import { changedSections, gateRequirements, graphModel } from '../src/gate.mjs'
import { createUsageMeter, meteredChat, meteredEmbedder } from '../src/usage.mjs'
import { LlmError } from '../src/llm.mjs'

const ROLES = ['admin', 'manager', 'staff']
const LIGHT = { kind: 'openai', baseUrl: 'https://light.example/v1', model: 'small-model', apiKeyEnv: 'LIGHT_KEY' }

test('the light model: off by default; only a complete one can be turned on; it builds the graph when on', () => {
  const d = defaultSettings()
  assert.deepEqual([d.llm.light.enabled, d.limits], [false, { base: null, light: null, embedding: null }])
  assert.throws(() => applySettingsPatch(d, { llm: { light: { enabled: true } } }, { roles: ROLES }), (e) => e.code === 'light_model_required')
  const on = applySettingsPatch(d, { llm: { light: { ...LIGHT, enabled: true } } }, { roles: ROLES })
  assert.equal(graphModel(on).model, 'small-model')
  assert.equal(graphModel(d), d.llm.base)
  // the graph can be chosen with the light model alone (no base model yet)
  assert.equal(applySettingsPatch(on, { knowledge: { mode: 'graph' } }, { roles: ROLES }).knowledge.mode, 'graph')
  assert.throws(() => applySettingsPatch(d, { knowledge: { mode: 'graph' } }, { roles: ROLES }), (e) => e.code === 'base_model_required')
  assert.throws(() => applySettingsPatch(d, { llm: { light: { dimensions: 3 } } }, { roles: ROLES }), /unknown key/)
})

test('the gate: a new light model with the knowledge graph needs the retrieval evals; without the graph it does not', () => {
  const s = (light, mode) => { const x = defaultSettings(); x.llm.base = { ...LIGHT, baseUrl: 'https://base.example/v1', model: 'big' }; x.llm.light = light; x.knowledge.mode = mode; x.gate.enabled = true; return { settings: x, glossary: null } }
  const off = { enabled: false, ...LIGHT }
  const on = { enabled: true, ...LIGHT }
  assert.deepEqual(changedSections(s(off, 'graph'), s(on, 'graph')), ['llm.light'])
  assert.equal(gateRequirements(s(off, 'graph'), s(on, 'graph')).knowledge, true)
  assert.equal(gateRequirements(s(off, 'bm25f'), s(on, 'bm25f')).knowledge, false)
  assert.deepEqual(gateRequirements(s(off, 'graph'), s(on, 'graph')).models, [], 'the light model never answers employees: no agent-eval report needed')
})

test('limits: null or a whole number from 1, per slot; a change is named', () => {
  const d = defaultSettings()
  const l = applySettingsPatch(d, { limits: { base: 500, embedding: null } }, { roles: ROLES })
  assert.deepEqual(l.limits, { base: 500, light: null, embedding: null })
  for (const bad of [0, -1, 1.5, '10', 10_000_001]) assert.throws(() => applySettingsPatch(d, { limits: { light: bad } }, { roles: ROLES }), /limits\.light/)
  assert.throws(() => applySettingsPatch(d, { limits: { backup: 1 } }, { roles: ROLES }), /unknown key/)
  assert.deepEqual(changedSections({ settings: d, glossary: null }, { settings: l, glossary: null }), ['limits'])
})

test('the meter: requests, failures and retries per slot over 24 hours; over the limit nothing is sent', async () => {
  let t = 1_700_000_000_000
  const meter = createUsageMeter({ now: () => t })
  let sent = 0
  let fail = false
  const chat = meteredChat({ model: 'm', json: async () => { sent += 1; if (fail) throw new LlmError('http_500'); return { ok: 1 } } }, meter, 'light', () => 3)
  await chat.json([])
  fail = true
  await assert.rejects(chat.json([]), { code: 'http_500' })
  fail = false
  meter.retry('light')
  await chat.json([])
  assert.deepEqual(meter.of('light'), { requests: 3, failed: 1, retries: 1 })
  await assert.rejects(chat.json([]), { code: 'daily_limit' })
  assert.equal(sent, 3, 'the fourth request was never sent')
  t += 25 * 3_600_000
  assert.deepEqual(meter.of('light'), { requests: 0, failed: 0, retries: 0 }, 'the window moves on')
  await chat.json([])
  assert.equal(sent, 4)

  const emb = meteredEmbedder({ id: 'e', embed: async (texts) => texts.map(() => [1, 0]) }, meter, () => null)
  for (let i = 0; i < 5; i += 1) await emb.embed(['a', 'b'])
  assert.deepEqual(meter.summary(), { light: { requests: 1, failed: 0, retries: 0 }, embedding: { requests: 5, failed: 0, retries: 0 } })
  assert.equal(emb.id, 'e', 'the embedder keeps its id (the vector cache key)')
})
