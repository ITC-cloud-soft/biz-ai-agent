// The change gate and the versions of the settings (docs/AGENT_SETTINGS.md §2.6).
//
// Every change of the settings or the glossary is a VERSION. With the gate off (the default) a version takes effect at once — it is
// still recorded, so it can be rolled back. With the gate on, a version that changes what the AI does is PENDING until its
// evidence is in:
//   - knowledge: the search method, the vector store, the embedding model or the glossary changed (or the base model while the
//     search method is the knowledge graph) → the system's retrieval evals run on the new search (built aside, not yet used)
//     AND on the current one: every language at or above the floor, no leak, and no question that passes today fails tomorrow
//   - models: a chat model that is not answering today (the base model, or the backup while failover is on) → an agent-eval
//     report for exactly that model (endpoint + model name), passing its own floors with no leak, not older than N days
//   - policy: a change that loosens a rule (the gate itself, approval of documents, who approves) → another administrator
// A version whose evidence is complete may be applied. One that failed, or waits for evidence it cannot get, can be approved by
// ANOTHER administrator (an approval card, like documents): the person who made the change never approves it.
// Pure functions here; the store and the routes are in index.mjs. Nothing in this file sends anything anywhere.

export const GATE_DEFAULTS = Object.freeze({ enabled: false, knowledgeMinPassRate: 0.8, reportMaxAgeDays: 7 })
export const VERSIONS_KEPT = 50
export const REPORTS_KEPT = 20

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const normUrl = (u) => String(u ?? '').trim().replace(/\/+$/, '').toLowerCase()

/** The identity of a chat model for evidence: its endpoint and model name (not its key). */
export const modelId = (m) => `${normUrl(m?.baseUrl)}|${String(m?.model ?? '').trim()}`
const complete = (m) => Boolean(m?.baseUrl && m?.model)

/** The model that builds the knowledge graph: the light model when it is on, else the base model. */
export const graphModel = (s) => (s?.llm?.light?.enabled && complete(s.llm.light) ? s.llm.light : s?.llm?.base)

/** The chat models that answer with these settings: the base model, and the backup while failover is on. */
export function chatModelsInUse(s) {
  const out = []
  if (complete(s?.llm?.base)) out.push({ slot: 'base', id: modelId(s.llm.base), baseUrl: s.llm.base.baseUrl, model: s.llm.base.model })
  if (s?.llm?.failover?.enabled && complete(s?.llm?.backup)) out.push({ slot: 'backup', id: modelId(s.llm.backup), baseUrl: s.llm.backup.baseUrl, model: s.llm.backup.model })
  return out
}

/** What a version changes, as codes the screen translates: llm.base, knowledge.mode, glossary, gate … */
export function changedSections(from, to) {
  const a = from.settings
  const b = to.settings
  const out = []
  for (const k of ['base', 'backup', 'failover', 'embedding', 'light']) if (!same(a.llm?.[k], b.llm?.[k])) out.push(`llm.${k}`)
  for (const k of ['mode', 'vectorStore']) if (!same(a.knowledge?.[k], b.knowledge?.[k])) out.push(`knowledge.${k}`)
  if (!same(from.glossary, to.glossary)) out.push('glossary')
  if ((a.answers?.numberCheck ?? 'mark') !== (b.answers?.numberCheck ?? 'mark')) out.push('answers.numberCheck')
  for (const k of ['requireApproval', 'approverRoles', 'reportRoles', 'reportOn']) if (!same(a.sns?.[k], b.sns?.[k])) out.push(`sns.${k}`)
  if (!same(a.gate, b.gate)) out.push('gate')
  if (!same(a.limits, b.limits)) out.push('limits')
  return out
}

/**
 * What a change needs before it may take effect with the gate on.
 * from / to = { settings, glossary } (glossary: the saved terms, or null = the manifest's)
 * @returns {{ knowledge: boolean, models: { slot, id, baseUrl, model }[], policy: string[] }}
 */
export function gateRequirements(from, to) {
  const a = from.settings
  const b = to.settings
  const changes = changedSections(from, to)
  const knowledge = changes.some((c) => ['knowledge.mode', 'knowledge.vectorStore', 'llm.embedding', 'glossary'].includes(c))
    || (b.knowledge?.mode === 'graph' && modelId(graphModel(a)) !== modelId(graphModel(b)))
  const answering = new Set(chatModelsInUse(a).map((m) => m.id))
  const models = chatModelsInUse(b).filter((m) => !answering.has(m.id))
  const policy = []
  const ga = { ...GATE_DEFAULTS, ...a.gate }
  const gb = { ...GATE_DEFAULTS, ...b.gate }
  if (ga.enabled && (!gb.enabled || gb.knowledgeMinPassRate < ga.knowledgeMinPassRate || gb.reportMaxAgeDays > ga.reportMaxAgeDays)) policy.push('gate_relaxed')
  if (a.sns?.requireApproval && !b.sns?.requireApproval) policy.push('document_approval_off')
  if (!same([...(a.sns?.approverRoles ?? [])].sort(), [...(b.sns?.approverRoles ?? [])].sort())) policy.push('approver_roles_changed')
  // the number check made weaker (withhold → mark → off): fewer answers are checked, so another administrator decides
  const strict = (m) => ['off', 'mark', 'withhold'].indexOf(m ?? 'mark')
  if (strict(b.answers?.numberCheck) < strict(a.answers?.numberCheck)) policy.push('number_check_loosened')
  return { knowledge, models, policy }
}

/** A knowledge-eval report reduced to what is kept and shown: numbers, and the failed cases (question, expected, got). */
export function knowledgeRunSummary(report, { at, reason, version = null } = {}) {
  const pick = (s) => ({ cases: s.cases, passed: s.passed, passRate: s.passRate, top1: s.top1, leaks: s.leaks, unanswerable: s.unanswerable, unanswerablePassed: s.unanswerablePassed })
  return {
    at, reason, version, mode: report.mode, k: report.k,
    total: pick(report.total), byLang: Object.fromEntries(Object.entries(report.byLang).map(([l, s]) => [l, pick(s)])),
    passed: report.cases.filter((c) => c.pass).map((c) => c.id),
    failures: report.failures.slice(0, 60).map((f) => ({ id: f.id, lang: f.lang, asker: f.asker, q: String(f.q).slice(0, 200), expect: f.expect, forbid: f.forbid, got: f.got.slice(0, 5), leaks: f.leaks.length })),
  }
}

/**
 * The knowledge evidence of a change: the candidate search against today's, on the same questions.
 * pass = every language at or above the floor, no leak, and no question that passes today fails with the change.
 */
export function compareKnowledge(baseline, candidate, { minPassRate = GATE_DEFAULTS.knowledgeMinPassRate } = {}) {
  const failingNow = new Set(candidate.failures.map((f) => f.id))
  const newlyFailing = baseline.passed.filter((id) => failingNow.has(id))
  const passedBefore = new Set(baseline.passed)
  const newlyPassing = candidate.passed.filter((id) => !passedBefore.has(id))
  const belowFloor = Object.entries(candidate.byLang).filter(([, s]) => s.passRate < minPassRate).map(([l]) => l)
  const pass = candidate.total.leaks === 0 && !belowFloor.length && !newlyFailing.length
  return { pass, minPassRate, belowFloor, leaks: candidate.total.leaks, newlyFailing, newlyPassing, baseline: { total: baseline.total, byLang: baseline.byLang }, candidate: { total: candidate.total, byLang: candidate.byLang, mode: candidate.mode } }
}

// ── agent-eval reports (e2e/agent-evals.mjs --report-to, or uploaded on the Evals page) ───────────────────────────────────
export const REPORT_MAX_BYTES = 2_000_000
export class ReportError extends Error {
  constructor(message) { super(message); this.code = 'invalid_report'; this.status = 400 }
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null)
const stat = (s, where) => {
  if (!s || typeof s !== 'object') throw new ReportError(`${where}: missing`)
  const out = { cases: count(s.cases), passed: count(s.passed), passRate: s.passRate === null ? null : num(s.passRate), leaks: count(s.leaks) ?? 0 }
  if (out.cases === null || out.passed === null || out.passed > out.cases) throw new ReportError(`${where}: cases / passed`)
  return out
}
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')

/**
 * An agent-eval report as it is kept: the numbers, the model it measured, the failed cases (answers cut to 600 characters).
 * The report is the runner's own JSON (agent-evals.json). Throws ReportError.
 */
export function checkAgentReport(body, { now = new Date(), by = null } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReportError('a report object is required')
  const model = text(body.model, 120)
  if (!model) throw new ReportError('model: the model the report measured is required')
  let modelUrl = ''
  if (body.modelUrl !== undefined && body.modelUrl !== null && body.modelUrl !== '') {
    let u
    try { u = new URL(String(body.modelUrl)) } catch { throw new ReportError('modelUrl: not a URL') }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search) throw new ReportError('modelUrl: http(s), no credentials, no query')
    modelUrl = u.toString().replace(/\/+$/, '')
  }
  if (typeof body.ok !== 'boolean') throw new ReportError('ok: the runner\'s verdict is required')
  const total = stat(body.total, 'total')
  const group = (g, where) => Object.fromEntries(Object.entries(g && typeof g === 'object' ? g : {}).slice(0, 20).map(([k, s]) => [text(k, 30), stat(s, `${where}.${k}`)]))
  const failures = (Array.isArray(body.failures) ? body.failures : []).slice(0, 100).map((f) => ({
    id: text(f?.id, 80), kind: text(f?.kind, 30), asker: text(f?.asker, 40), q: text(f?.q, 300),
    failures: (Array.isArray(f?.failures) ? f.failures : []).slice(0, 10).map((x) => text(x, 200)),
    leak: f?.leak === true, reply: text(f?.reply, 600), toolCalls: (Array.isArray(f?.toolCalls) ? f.toolCalls : []).slice(0, 10).map((x) => text(x, 200)),
  }))
  return {
    id: `r${now.getTime().toString(36)}`, receivedAt: now.toISOString(), by,
    model, modelUrl, modelId: modelUrl ? modelId({ baseUrl: modelUrl, model }) : null,
    suite: text(body.suite, 120), ok: body.ok && total.leaks === 0,
    total, byKind: group(body.byKind, 'byKind'), byLang: group(body.byLang, 'byLang'),
    toolChoice: body.toolChoice && count(body.toolChoice.cases) !== null ? { cases: body.toolChoice.cases, correct: count(body.toolChoice.correct) ?? 0 } : null,
    turns: count(body.turns), marked: Array.isArray(body.marked) ? body.marked.length : null,
    failures,
  }
}

/** The newest report for a model that is young enough, or null. */
export function reportFor(reports, id, { now = new Date(), maxAgeDays = GATE_DEFAULTS.reportMaxAgeDays } = {}) {
  const oldest = now.getTime() - maxAgeDays * 86_400_000
  return (reports ?? []).filter((r) => r.modelId === id && Date.parse(r.receivedAt) >= oldest).sort((x, y) => Date.parse(y.receivedAt) - Date.parse(x.receivedAt))[0] ?? null
}

/**
 * The gate's verdict on a pending version, from its requirements and the evidence so far.
 * items: [{ kind: 'knowledge' | 'model' | 'policy', state: 'pass' | 'fail' | 'waiting' | 'approval', … }]
 * state: 'pass' (it may be applied) · 'waiting' (evidence still to come) · 'fail' (evidence says no) · 'approval' (only another
 * administrator can let it through). A version with no requirement at all passes.
 */
export function gateVerdict(version, { reports = [], now = new Date(), gate = GATE_DEFAULTS, hasKnowledgeSuite = false } = {}) {
  const req = version.requirements ?? { knowledge: false, models: [], policy: [] }
  const items = []
  if (req.knowledge) {
    const k = version.evidence?.knowledge
    if (!hasKnowledgeSuite) items.push({ kind: 'knowledge', state: 'approval', reason: 'no_knowledge_suite' })
    else if (!k || k.state === 'running') items.push({ kind: 'knowledge', state: 'waiting' })
    else if (k.state === 'error') items.push({ kind: 'knowledge', state: 'fail', reason: k.error })
    else items.push({ kind: 'knowledge', state: k.result.pass ? 'pass' : 'fail', result: k.result })
  }
  for (const m of req.models ?? []) {
    const r = reportFor(reports, m.id, { now, maxAgeDays: gate.reportMaxAgeDays ?? GATE_DEFAULTS.reportMaxAgeDays })
    items.push({ kind: 'model', slot: m.slot, model: m.model, baseUrl: m.baseUrl, state: !r ? 'waiting' : r.ok ? 'pass' : 'fail', report: r ? { id: r.id, receivedAt: r.receivedAt, ok: r.ok, passRate: r.total.passRate, leaks: r.total.leaks } : null })
  }
  for (const p of req.policy ?? []) items.push({ kind: 'policy', state: 'approval', reason: p })
  const states = items.map((i) => i.state)
  const state = states.includes('fail') ? 'fail' : states.includes('waiting') ? 'waiting' : states.includes('approval') ? 'approval' : 'pass'
  return { state, items }
}
