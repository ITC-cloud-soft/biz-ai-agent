// The change gate's rules (gate.mjs): what a change needs, how the evidence is judged. Pure functions, no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GATE_DEFAULTS, ReportError, changedSections, chatModelsInUse, checkAgentReport, compareKnowledge, gateRequirements, gateVerdict, modelId, reportFor,
} from '../src/gate.mjs'
import { defaultSettings } from '../src/settings.mjs'

const model = (baseUrl, name, extra = {}) => ({ kind: 'openai', baseUrl, model: name, apiKeyEnv: 'K', apiKey: null, ...extra })
function state(edit = (s) => s, glossary = null) {
  const s = defaultSettings()
  s.llm.base = model('https://a.example/v1', 'model-a')
  return { settings: edit(s), glossary }
}
const on = (s) => { s.gate = { ...s.gate, enabled: true }; return s }

test('changedSections: model slots, search, glossary, SNS rules and the gate, by name', () => {
  const a = state()
  assert.deepEqual(changedSections(a, state()), [])
  const b = state((s) => { s.llm.base.model = 'model-b'; s.knowledge.mode = 'rag'; s.sns.requireApproval = false; return on(s) }, [{ term: 'PTO', meaning: 'm', synonyms: [] }])
  assert.deepEqual(changedSections(a, b), ['llm.base', 'knowledge.mode', 'glossary', 'sns.requireApproval', 'gate'])
})

test('gateRequirements: retrieval evals for the search and the glossary; a report for a model that is not answering yet; another admin for a looser rule', () => {
  const cur = state(on)
  // the glossary, the search method, the embedding model → the retrieval evals
  assert.equal(gateRequirements(cur, state(on, [])).knowledge, true)
  assert.equal(gateRequirements(cur, state((s) => { s.knowledge.mode = 'rag'; return on(s) })).knowledge, true)
  assert.equal(gateRequirements(cur, state((s) => { s.llm.embedding.model = 'emb-2'; return on(s) })).knowledge, true)
  // the base model: a report for it; the retrieval evals only when the knowledge graph is built by it
  const newBase = gateRequirements(cur, state((s) => { s.llm.base = model('https://b.example/v1/', 'model-b'); return on(s) }))
  assert.equal(newBase.knowledge, false)
  assert.deepEqual(newBase.models.map((m) => [m.slot, m.id]), [['base', 'https://b.example/v1|model-b']])
  const graph = state((s) => { s.knowledge.mode = 'graph'; return on(s) })
  assert.equal(gateRequirements(graph, state((s) => { s.knowledge.mode = 'graph'; s.llm.base = model('https://b.example/v1', 'model-b'); return on(s) })).knowledge, true)
  // a new key for the same model is not a new model
  assert.deepEqual(gateRequirements(cur, state((s) => { s.llm.base.apiKeyEnv = 'OTHER_KEY'; return on(s) })), { knowledge: false, models: [], policy: [] })
  // the backup: only once failover is on (then it answers too)
  const withBackup = (failover) => state((s) => { s.llm.backup = model('https://c.example/v1', 'model-c'); s.llm.failover = { enabled: failover, consent: failover }; return on(s) })
  assert.deepEqual(gateRequirements(cur, withBackup(false)).models, [])
  assert.deepEqual(gateRequirements(cur, withBackup(true)).models.map((m) => m.slot), ['backup'])
  // swapping base and backup: both models answer already — nothing new to prove
  const swapped = state((s) => { s.llm.base = model('https://c.example/v1', 'model-c'); s.llm.backup = model('https://a.example/v1', 'model-a'); s.llm.failover = { enabled: true, consent: true }; return on(s) })
  assert.deepEqual(gateRequirements(withBackup(true), swapped).models, [])
  // looser rules → another administrator; stricter ones need nothing
  assert.deepEqual(gateRequirements(cur, state((s) => s)).policy, ['gate_relaxed'], 'gate off')
  assert.deepEqual(gateRequirements(cur, state((s) => { on(s); s.gate.knowledgeMinPassRate = 0.6; return s })).policy, ['gate_relaxed'])
  assert.deepEqual(gateRequirements(cur, state((s) => { on(s); s.gate.reportMaxAgeDays = 30; return s })).policy, ['gate_relaxed'])
  assert.deepEqual(gateRequirements(cur, state((s) => { on(s); s.gate.knowledgeMinPassRate = 0.9; return s })).policy, [])
  assert.deepEqual(gateRequirements(cur, state((s) => { on(s); s.sns.requireApproval = false; return s })).policy, ['document_approval_off'])
  assert.deepEqual(gateRequirements(cur, state((s) => { on(s); s.sns.approverRoles = ['admin', 'manager']; return s })).policy, ['approver_roles_changed'])
  assert.deepEqual(gateRequirements(cur, state((s) => { on(s); s.sns.reportRoles = ['manager']; return s })), { knowledge: false, models: [], policy: [] })
})

const run = (passed, failures, byLang = { en: { cases: 4, passed: passed.length, passRate: passed.length / 4 } }, leaks = 0) => ({ passed, failures: failures.map((id) => ({ id })), byLang, total: { cases: 4, passed: passed.length, leaks }, mode: 'lexical' })

test('compareKnowledge: the floor per language, no leak, and nothing that passes today may fail with the change', () => {
  const today = run(['a', 'b', 'c'], ['d'])
  assert.equal(compareKnowledge(today, run(['a', 'b', 'c', 'd'], [])).pass, true)
  const worse = compareKnowledge(today, run(['a', 'b', 'd'], ['c']))
  assert.equal(worse.pass, false)
  assert.deepEqual([worse.newlyFailing, worse.newlyPassing], [['c'], ['d']], 'one case fixed does not pay for one broken')
  const low = compareKnowledge(run(['a', 'b'], ['c', 'd']), run(['a', 'b'], ['c', 'd']), { minPassRate: 0.8 })
  assert.deepEqual([low.pass, low.belowFloor], [false, ['en']], 'below the floor even when nothing got worse')
  assert.equal(compareKnowledge(today, run(['a', 'b', 'c', 'd'], [], undefined, 1)).pass, false, 'a leak always fails')
})

const report = (extra = {}) => ({
  model: 'model-b', modelUrl: 'https://b.example/v1/', ok: true, suite: 'evals/agent.evals.json',
  total: { cases: 17, passed: 16, passRate: 16 / 17, leaks: 0 }, byKind: { tools: { cases: 7, passed: 7, passRate: 1, leaks: 0 } }, byLang: { en: { cases: 17, passed: 16, passRate: 16 / 17, leaks: 0 } },
  failures: [{ id: 'a-en-01', kind: 'answers', asker: 'staff', q: 'q', failures: ['missing:x'], leak: false, reply: 'r'.repeat(5000), toolCalls: [] }], turns: 17, marked: [],
  ...extra,
})

test('checkAgentReport: the runner\'s JSON kept as numbers and short failures; a report must name its model; a leak is never ok', () => {
  const r = checkAgentReport(report(), { now: new Date('2026-12-09T00:00:00Z'), by: 'runner' })
  assert.equal(r.modelId, 'https://b.example/v1|model-b')
  assert.equal(r.failures[0].reply.length, 600)
  assert.deepEqual([r.ok, r.total.passed, r.marked, r.by], [true, 16, 0, 'runner'])
  assert.equal(checkAgentReport(report({ total: { cases: 17, passed: 16, passRate: 0.9, leaks: 1 } })).ok, false, 'leaks: not ok whatever the runner said')
  for (const bad of [null, [], report({ model: '' }), report({ ok: 'yes' }), report({ total: { cases: 3, passed: 4 } }), report({ modelUrl: 'https://user:pw@b.example/v1' }), report({ modelUrl: 'https://b.example/v1?key=x' }), report({ modelUrl: 'ftp://b.example' })]) {
    assert.throws(() => checkAgentReport(bad), ReportError)
  }
  assert.equal(checkAgentReport(report({ modelUrl: undefined })).modelId, null, 'without its endpoint a report proves no particular model')
})

test('reportFor and gateVerdict: the newest young report for exactly that model decides; waiting, fail, approval, pass', () => {
  const now = new Date('2026-12-09T12:00:00Z')
  const at = (days) => new Date(now.getTime() - days * 86_400_000)
  const id = modelId({ baseUrl: 'https://b.example/v1', model: 'model-b' })
  const old = checkAgentReport(report(), { now: at(10) })
  const failed = checkAgentReport(report({ ok: false }), { now: at(2) })
  const passed = checkAgentReport(report(), { now: at(1) })
  const other = checkAgentReport(report({ model: 'model-x' }), { now: at(0) })
  assert.equal(reportFor([old], id, { now }), null, 'older than 7 days')
  assert.equal(reportFor([old], id, { now, maxAgeDays: 30 }), old)
  assert.equal(reportFor([old, failed, passed, other], id, { now }), passed, 'the newest for that model')

  const v = { requirements: { knowledge: true, models: [{ slot: 'base', id, baseUrl: 'https://b.example/v1', model: 'model-b' }], policy: [] }, evidence: {} }
  const verdict = (x, reports, extra = {}) => gateVerdict(x, { reports, now, hasKnowledgeSuite: true, ...extra })
  assert.equal(verdict(v, []).state, 'waiting')
  v.evidence.knowledge = { state: 'done', result: { pass: true } }
  assert.equal(verdict(v, [failed]).state, 'fail')
  assert.equal(verdict(v, [failed, passed]).state, 'pass')
  v.evidence.knowledge = { state: 'done', result: { pass: false } }
  assert.equal(verdict(v, [passed]).state, 'fail')
  assert.equal(verdict({ requirements: { knowledge: true, models: [], policy: [] } }, [], { hasKnowledgeSuite: false }).state, 'approval', 'no suite: only a person can let it through')
  assert.equal(verdict({ requirements: { knowledge: false, models: [], policy: ['gate_relaxed'] } }, []).state, 'approval')
  assert.equal(verdict({ requirements: { knowledge: false, models: [], policy: [] } }, []).state, 'pass')
  assert.equal(GATE_DEFAULTS.enabled, false, 'off by default: existing systems keep working as before')
  assert.deepEqual(chatModelsInUse(defaultSettings()), [], 'an empty base model answers nothing')
})

test('the number check: a change is named; making it weaker (withhold → mark → off) needs another administrator, stricter does not', () => {
  const nc = (m) => (s) => { s.answers = { numberCheck: m }; return on(s) }
  const mark = state(on)
  assert.deepEqual(changedSections(mark, state(nc('withhold'))), ['answers.numberCheck'])
  assert.deepEqual(gateRequirements(mark, state(nc('withhold'))), { knowledge: false, models: [], policy: [] })
  assert.deepEqual(gateRequirements(mark, state(nc('off'))).policy, ['number_check_loosened'])
  assert.deepEqual(gateRequirements(state(nc('withhold')), state(nc('mark'))).policy, ['number_check_loosened'])
  assert.deepEqual(gateRequirements(state(nc('off')), state(nc('mark'))).policy, [])
  // a settings file from before the setting existed counts as "mark"
  const old = state(on)
  delete old.settings.answers
  assert.deepEqual(changedSections(old, state(nc('mark'))), [])
})
