// @dsh-bridge/agent-settings — the settings of biz-ai-agent for a Bridge v1 business system (docs/AGENT_SETTINGS.md).
//
//   const agent = createAgentSettings({ dataDir })                 BEFORE createBridgeApp
//   hooks.approvals = agent.approvals(myApprovals)                  the documents' approvals, then the system's own
//   hooks.recipientsFor = agent.recipientsFor(myRecipientsFor)      the knowledge.updated report, then the system's own
//   const bridge = await createBridgeApp({ hooks, ... })
//   await agent.register(bridge, { baseDocuments, buildIndex, webBase })   the knowledge service (by mode), the routes, the screen
//   registerKnowledge(bridge, agent.knowledge)
//
// Settings: models (base / embedding, keys as environment variable names or sealed), knowledge (documents, mode bm25f | rag | graph),
// SNS (approval of documents through the framework's approval cards, reports as the manifest event knowledge.updated).
// Everything here is for PEOPLE (admin roles) — no delegation reaches any of it.
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { GLOSSARY_LIMITS, GlossaryError, bridgePiiScreen, checkGlossary, checkSuite, createKnowledgeService, embeddingTextOf, glossaryFromManifest, runKnowledgeEvals } from '@dsh-bridge/knowledge'
import { fail, strictKeys } from '@dsh-bridge/server-kit'
import { buildKnowledgeGraph } from './graph-build.mjs'
import { createChat, createEmbedder, dshOverlay, testConnection } from './llm.mjs'
import { evalCaseDraft, parseFeedback } from './feedback.mjs'
import { MAX_FILE_BYTES, OfficeError, officeToMarkdown } from './office.mjs'
import {
  GATE_DEFAULTS, REPORTS_KEPT, REPORT_MAX_BYTES, ReportError, VERSIONS_KEPT, changedSections, chatModelsInUse, checkAgentReport, compareKnowledge, gateRequirements, gateVerdict, knowledgeRunSummary, modelId,
} from './gate.mjs'
import { GATEWAY_MAX_BODY_BYTES, GATEWAY_PATH, GATEWAY_TOKEN_ENV, createModelGatewayHandler, gatewayTokenFrom } from './model-gateway.mjs'
import { ALERTS, createModelRouter, routedChat } from './model-router.mjs'
import { checkLimit, createUsageMeter, meteredChat, meteredEmbedder } from './usage.mjs'
import { graphModel } from './gate.mjs'
import { masterKeyFrom, resolveKey } from './secrets.mjs'
import { SettingsError, applySettingsPatch, defaultSettings, loadSettings, publicSettings, writeJson } from './settings.mjs'
import { createDocumentStore, createFileVectorStore } from './stores.mjs'
import { createPgVectorStore, digestOf } from './pgvector.mjs'
import { CSP, asset, langCookie, settingsShell } from './screen.mjs'

export const SUBJECT_TYPE = 'knowledge_document'
export const REPORT_EVENT = 'knowledge.updated'
/** The model alert (model-router.mjs ALERTS): sent only when the system's manifest declares this event and its templates. */
export const MODEL_ALERT_EVENT = 'agent.model_alert'
export const MAX_DOCUMENT_BYTES = 200_000
export const VECTOR_DB_URL_ENV = 'AGENT_VECTOR_DB_URL'
/** The bearer token of the eval runner (e2e/agent-evals.mjs --report-to): it may hand in agent-eval reports, nothing else. */
export const EVALS_TOKEN_ENV = 'AGENT_EVALS_TOKEN'
export const EVALS_PATH = '/agent-evals/v1'
const APPROVAL_TTL_DAYS = 7

export function createAgentSettings({
  dataDir, env = process.env, adminRoles = ['admin'], linkPrefix = '/handbook/', fetch = globalThis.fetch, now = () => new Date(), log = () => {},
  vectorDb = null, vectorTable = 'agent_vectors', modelRouter: routerOptions = {},
} = {}) {
  if (!dataDir) throw new TypeError('createAgentSettings: dataDir is required')
  const masterKey = masterKeyFrom(env)
  const files = { settings: join(dataDir, 'agent-settings.json'), vectors: join(dataDir, 'vectors.json'), graph: join(dataDir, 'knowledge-graph.json'), glossary: join(dataDir, 'glossary.json'), versions: join(dataDir, 'versions.json'), evals: join(dataDir, 'evals.json') }
  const docs = createDocumentStore(join(dataDir, 'documents'))
  const vectors = createFileVectorStore(files.vectors)
  // pgvector: the system's own database (vectorDb: a pg Pool / Client / PGlite …) or AGENT_VECTOR_DB_URL (a pg Pool is made on
  // first use; the URL with its password stays in the environment, never in the settings file)
  const vectorDbSource = vectorDb ? 'injected' : env?.[VECTOR_DB_URL_ENV] ? 'env' : null
  let pgStore = null
  async function pgvector() {
    if (pgStore) return pgStore
    let db = vectorDb
    if (!db) {
      if (!env?.[VECTOR_DB_URL_ENV]) throw Object.assign(new Error('no vector database'), { code: 'no_vector_db' })
      let pg
      try { pg = await import('pg') } catch { throw Object.assign(new Error('pg is not installed'), { code: 'pg_not_installed' }) }
      db = new (pg.default?.Pool ?? pg.Pool)({ connectionString: env[VECTOR_DB_URL_ENV], max: 4 })
    }
    pgStore = createPgVectorStore({ db, table: vectorTable })
    await pgStore.init()
    return pgStore
  }
  let settings = loadSettings(files.settings, defaultSettings({ adminRoles, vectorStore: vectorDbSource ? 'pgvector' : 'file' }))
  let kit = null
  let ctx = null // { baseDocuments, buildIndex, webBase, knowledgeOptions }
  // the glossary (company terms, their meanings and the words employees use instead): the saved file, or — until an administrator
  // saves one — the manifest's own glossary. A file that cannot be read is treated as "nothing saved" (the status says so).
  let glossary = null // { terms, updatedAt, updatedBy } once saved
  let glossaryProblem = null
  if (existsSync(files.glossary)) {
    try {
      const saved = JSON.parse(readFileSync(files.glossary, 'utf8'))
      glossary = { terms: checkGlossary(saved?.terms), updatedAt: saved?.updatedAt ?? null, updatedBy: saved?.updatedBy ?? null }
    } catch (error) {
      glossaryProblem = error?.code ?? 'unreadable'
      log(`[agent-settings] glossary.json cannot be used (${glossaryProblem}): the manifest's glossary is used instead`)
    }
  }
  const glossaryTerms = () => glossary?.terms ?? glossaryFromManifest(kit?.manifest?.glossary)
  const glossaryJson = () => {
    // a pending version that changes the glossary (the change gate is on): the editor shows ITS terms, so a second save stacks
    const pend = versions.list.find((v) => v.status === 'pending')
    const pendingTerms = pend && JSON.stringify(pend.glossary) !== JSON.stringify(glossary ? glossary.terms : null) ? { version: pend.id, terms: pend.glossary ?? glossaryFromManifest(kit?.manifest?.glossary) } : null
    return { terms: glossaryTerms(), source: glossary ? 'saved' : 'manifest', updatedAt: glossary?.updatedAt ?? null, limits: GLOSSARY_LIMITS, ...(pendingTerms ? { pending: pendingTerms } : {}), ...(glossaryProblem ? { problem: glossaryProblem } : {}) }
  }
  let current = null
  let status = { state: 'starting' }
  let chain = Promise.resolve()

  // ── the knowledge service the route uses: swapped as a whole on every rebuild (mode / documents / models changed) ───────────
  const knowledge = {
    search: (...a) => current.search(...a),
    index: () => current.index(),
    setIndex: (i) => current.setIndex(i),
    ready: () => current.ready(),
    mode: () => current.mode(),
  }
  const keyOf = (m) => resolveKey(m, { env, masterKey })
  // ── models: the base model, and the backup when failover is on (model-router.mjs). The knowledge-graph build and the AI plane
  // (through the gateway route) use the same router, so one breaker and one set of numbers describe the provider ──────────────
  const failoverOn = () => Boolean(settings.llm.failover?.enabled && settings.llm.failover?.consent)
  // a model alert → the manifest event agent.model_alert → bridge-notify → the report roles (counts only, never a provider's text)
  async function reportModelAlert(a) {
    log(`[agent-settings] model alert: ${a.kind}`)
    if (!kit || !kit.manifest.events?.[MODEL_ALERT_EVENT] || !settings.sns.reportOn.models) return
    try {
      await kit.tx(async (t) => kit.emitEvent(t, {
        type: MODEL_ALERT_EVENT, aggregateType: 'agent_model', aggregateId: randomUUID(),
        payload: { alertId: randomUUID(), alert: a.kind, ...(a.failures !== undefined ? { failures: a.failures } : {}), ...(a.minutes !== undefined ? { minutes: a.minutes } : {}) },
      }))
    } catch (error) {
      log(`[agent-settings] model alert not recorded: ${error?.message?.slice(0, 120) ?? 'error'}`)
    }
  }
  const modelRouter = createModelRouter({
    fetch, now: () => now().getTime(), log, onAlert: reportModelAlert, ...routerOptions,
    targets: () => ({
      primary: { cfg: settings.llm.base, key: keyOf(settings.llm.base) },
      backup: failoverOn() ? { cfg: settings.llm.backup, key: keyOf(settings.llm.backup) } : null,
    }),
  })
  // the light model's and the embedding model's numbers (usage.mjs) and the limits of every slot (settings.limits)
  const meter = createUsageMeter({ now: () => now().getTime() })
  const limitOf = (slot) => () => settings.limits?.[slot] ?? null
  // the base model's slot: the router's own numbers (the gateway and the graph build), and its limit before each request
  const baseUse = () => { const h = modelRouter.health(); return { requests: h.requests, failed: h.failed, failovers: h.failovers } }
  const limitedChat = (chat) => ({ model: chat.model, json: async (messages) => { checkLimit(modelRouter.health().requests, settings.limits?.base); return chat.json(messages) } })
  const gatewayToken = () => gatewayTokenFrom(env)
  const toKnowledgeDoc = (meta, text) => ({ id: meta.id, title: meta.title, link: `${linkPrefix}${meta.id}`, visibility: { roles: meta.roles }, keywords: meta.keywords ?? [], body: text })
  const publishedDocs = () => docs.list().filter((d) => d.status === 'published').map((d) => toKnowledgeDoc(d, docs.text(d.id) ?? '')).filter((d) => d.body)

  /**
   * Builds a knowledge service for settings s and glossary terms. swap (default): it becomes the one the route uses, the status
   * is updated and the rebuild report goes out. swap = false: a CANDIDATE, built aside for the change gate (nothing is swapped,
   * nothing is reported). Returns { service, status }.
   */
  async function build(reason, { s = settings, terms = glossaryTerms(), swap = true } = {}) {
    const t0 = Date.now()
    const failed = []
    const index = await ctx.buildIndex([...ctx.baseDocuments, ...publishedDocs()], { onPersonalData: 'skip' })
    const mode = s.knowledge.mode
    const options = { webBase: ctx.webBase, ...ctx.knowledgeOptions, glossary: terms }
    let stats = null
    let svc
    if (mode === 'rag') {
      try {
        const embedder = meteredEmbedder(createEmbedder(s.llm.embedding, keyOf(s.llm.embedding), { fetch, onRetry: () => meter.retry('embedding'), ...(routerOptions.sleep ? { sleep: routerOptions.sleep } : {}) }), meter, limitOf('embedding'))
        const store = s.knowledge.vectorStore === 'pgvector' ? await pgvector() : vectors
        const keys = index.chunks.map((c) => `${embedder.id}\u0000${embeddingTextOf(c)}`)
        const cache = await store.cache(keys)
        // pgvector searches in SQL, among the asker's visible chunks only (the service hands over nothing else)
        const vectorSearch = store.kind === 'pgvector'
          ? async (query, visible, limit) => {
            const byDigest = new Map()
            for (const c of visible) {
              const d = digestOf(embeddingTextOf(c))
              byDigest.set(d, [...(byDigest.get(d) ?? []), c.id])
            }
            const hits = await store.search(embedder.id, query, [...byDigest.keys()], limit)
            return hits.flatMap((h) => (byDigest.get(h.digest) ?? []).map((chunkId) => ({ chunkId, sim: h.sim })))
          }
          : null
        const hybrid = createKnowledgeService(index, { ...options, embedder, vectorCache: cache, vectorSearch, onError: (e, x) => failed.push(`${x.stage}:${e?.code ?? e?.message ?? 'error'}`.slice(0, 80)) })
        await hybrid.ready()
        if (failed.length) throw new Error(failed[0])
        stats = { store: store.kind, vectors: await store.save(cache, keys), embedded: cache.added.size }
        svc = hybrid
      } catch (error) {
        if (!failed.length) failed.push(`${error?.code === 'no_vector_db' || error?.code === 'pg_not_installed' ? 'vector_db' : 'embedding'}:${error?.code ?? 'failed'}`.slice(0, 80))
        svc = createKnowledgeService(index, options) // BM25F until the embedder works again
      }
    } else if (mode === 'graph') {
      try {
        // the light model when it is on (its own slot, numbers and limit), else the base model
        const gm = graphModel(s)
        if (!keyOf(gm)) throw Object.assign(new Error('no key'), { code: 'no_key' })
        const sleepOpt = routerOptions.sleep ? { sleep: routerOptions.sleep } : {}
        let chat
        if (gm !== s.llm.base) chat = meteredChat(createChat(gm, keyOf(gm), { fetch, retry: { onRetry: () => meter.retry('light') }, ...sleepOpt }), meter, 'light', limitOf('light'))
        // the router serves the APPLIED base model; a candidate with another base model extracts with that model directly
        else if (modelId(s.llm.base) === modelId(settings.llm.base)) chat = limitedChat(routedChat(modelRouter, { model: s.llm.base.model, ...sleepOpt }))
        else chat = createChat(s.llm.base, keyOf(s.llm.base), { fetch, ...sleepOpt })
        const previous = existsSync(files.graph) ? JSON.parse(readFileSync(files.graph, 'utf8')) : null
        const { kg, stats: g } = await buildKnowledgeGraph(index, { chat, screen: ctx.screen, previous, now })
        writeJson(files.graph, kg)
        if (g.failed) failed.push(`graph:${g.failed}_chunk(s)_failed`)
        stats = { entities: kg.entities.length, relations: kg.relations.length, extracted: g.extracted, cached: g.cached, dropped: g.dropped, reasked: g.reasked }
        svc = createKnowledgeService(index, { ...options, graph: kg })
      } catch (error) {
        failed.push(`graph:${error?.code ?? 'failed'}`)
        svc = createKnowledgeService(index, options)
      }
    } else {
      svc = createKnowledgeService(index, options)
    }
    const st = {
      state: 'ready', reason, mode, service: svc.mode(), at: now().toISOString(), ms: Date.now() - t0,
      documents: index.documents.length, chunks: index.chunks.length, rejected: index.rejected.length, failed, ...(stats ? { stats } : {}),
    }
    if (!swap) return { service: svc, status: st }
    return { service: svc, status: await swapIn(svc, st) }
  }
  /** Makes a built service the one the route uses; the rebuild report goes out (except at start). */
  async function swapIn(svc, st) {
    current = svc
    status = st
    log(`[agent-settings] knowledge rebuilt (${st.reason}): ${st.service}, ${st.documents} document(s), ${st.chunks} chunk(s)${st.failed.length ? `, problems: ${st.failed.join(' ')}` : ''}`)
    const sns = settings.sns
    if (st.reason !== 'start' && ((sns.reportOn.rebuilt) || (sns.reportOn.failures && st.failed.length))) {
      await kit.tx(async (t) => kit.emitEvent(t, {
        type: REPORT_EVENT, aggregateType: SUBJECT_TYPE, aggregateId: randomUUID(),
        payload: { buildId: randomUUID(), documents: st.documents, chunks: st.chunks, rejected: st.rejected, failed: st.failed.length },
      }))
    }
    return st
  }
  /** Rebuild after the current one (serialized). Never throws: the status says what happened. */
  function rebuild(reason = 'manual') {
    chain = chain.then(async () => (await build(reason)).status).catch((error) => {
      status = { ...status, state: 'error', reason, error: error?.code ?? error?.message?.slice(0, 200) ?? 'error', at: now().toISOString() }
      log(`[agent-settings] rebuild failed: ${status.error}`)
      return status
    })
    return chain
  }

  // ── versions, the change gate, the eval records (gate.mjs; docs/AGENT_SETTINGS.md §2.6) ───────────────────────────────────
  // versions.json: every change of the settings or the glossary (the last VERSIONS_KEPT); evals.json: the retrieval-eval runs and
  // the agent-eval reports (the last REPORTS_KEPT of each). Both in the data directory, written atomically like the settings.
  const readJson = (file, fallback) => {
    try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback } catch { return fallback }
  }
  const versions = readJson(files.versions, { next: 1, currentId: null, list: [] })
  const evalRecords = { knowledge: [], agent: [], ...readJson(files.evals, {}) }
  const saveVersions = () => writeJson(files.versions, versions)
  const saveEvals = () => writeJson(files.evals, evalRecords)
  const gateCfg = () => ({ ...GATE_DEFAULTS, ...settings.gate })
  /** What is in effect now: the settings and the glossary (null = the manifest's). */
  const snapshot = () => ({ settings: structuredClone(settings), glossary: glossary ? structuredClone(glossary.terms) : null })
  const versionById = (id) => versions.list.find((v) => v.id === Number(id)) ?? null
  const pendingVersion = () => versions.list.find((v) => v.status === 'pending') ?? null
  let knowledgeSuite = null
  let feedbackKind = null
  /** A feedback proposal as the Evals page shows it: the reason, tools, sources, language and the employee's ROLE (no name). */
  async function feedbackItem(p) {
    let f
    try { f = parseFeedback(p.payload ?? {}) } catch { f = { reason: 'other', tools: [], sources: [], lang: null } }
    const who = p.forUserId ? await kit.hooks.employees.get(p.forUserId) : null
    const item = { id: p.id, status: p.status, createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt, decidedAt: p.decidedAt ? (p.decidedAt instanceof Date ? p.decidedAt.toISOString() : p.decidedAt) : null, role: who?.role ?? null, ...f }
    return p.status === 'accepted' ? { ...item, draft: evalCaseDraft(item, { linkPrefix }) } : item
  }
  async function feedbackItems() {
    const rows = await kit.store.listProposals({ forUserId: null, status: null, kind: feedbackKind, limit: 50 })
    return Promise.all(rows.map(feedbackItem))
  }
  function addVersion(v) {
    const out = { id: versions.next++, at: now().toISOString(), ...v }
    versions.list.push(out)
    while (versions.list.length > VERSIONS_KEPT) {
      const i = versions.list.findIndex((x) => x.id !== versions.currentId && x.status !== 'pending')
      if (i < 0) break
      versions.list.splice(i, 1)
    }
    saveVersions()
    return out
  }
  const keep = (list) => { while (list.length > REPORTS_KEPT) list.shift() }
  function recordKnowledgeRun(run) { evalRecords.knowledge.push(run); keep(evalRecords.knowledge); saveEvals() }
  async function runKnowledgeNow(reason, version = versions.currentId) {
    if (!knowledgeSuite) fail(409, 'no_knowledge_suite')
    const run = knowledgeRunSummary(await runKnowledgeEvals(current, knowledgeSuite), { at: now().toISOString(), reason, version })
    recordKnowledgeRun(run)
    return run
  }
  /** The gate's verdict on a version (computed on every read: a report may have arrived, or grown too old). */
  const verdictOf = (v) => gateVerdict(v, { reports: evalRecords.agent, now: now(), gate: gateCfg(), hasKnowledgeSuite: Boolean(knowledgeSuite) })
  /** A version as the screen sees it: never the settings snapshot (it holds sealed keys), only what changed and why. */
  function versionJson(v, viewer = null) {
    if (!v) return null
    const a = v.approval ? { status: v.approval.status, requestedBy: v.approval.requestedBy, decidedBy: v.approval.decidedBy ?? null, expiresAt: v.approval.expiresAt } : null
    return {
      id: v.id, at: v.at, by: v.by, kind: v.kind, from: v.from ?? null, status: v.status, current: v.id === versions.currentId, changes: v.changes,
      appliedAt: v.appliedAt ?? null, appliedBy: v.appliedBy ?? null, appliedHow: v.appliedHow ?? null, approval: a,
      ...(v.status === 'pending' ? { verdict: verdictOf(v), knowledge: v.evidence?.knowledge ?? null } : {}),
      canDecide: Boolean(viewer && v.status === 'pending' && v.approval?.status === 'pending' && mayDecideVersion(versionApprovalOf(v), viewer)),
      canRollBack: Boolean(v.appliedAt && v.id !== versions.currentId && !['pending'].includes(v.status)),
    }
  }
  const indexedOf = (x) => JSON.stringify([x.settings.knowledge, x.settings.llm.base, x.settings.llm.embedding, x.glossary, x.settings.knowledge.mode === 'graph' ? x.settings.llm.light ?? null : null])
  const rebuildReason = (v) => (v.kind === 'rollback' ? 'rollback' : v.changes.every((c) => c === 'glossary' || !['knowledge.mode', 'knowledge.vectorStore', 'llm.base', 'llm.embedding', 'llm.light'].includes(c)) && v.changes.includes('glossary') ? 'glossary' : 'settings')
  /**
   * Puts a version into effect: the settings and the glossary files, the model router (it reads the settings), and — when the
   * index depends on the change — a rebuild (awaited, or queued when called inside a transaction).
   */
  async function applyVersion(v, actor, how, { deferRebuild = false } = {}) {
    const before = snapshot()
    settings = structuredClone(v.settings)
    writeJson(files.settings, settings)
    if (JSON.stringify(before.glossary) !== JSON.stringify(v.glossary)) {
      if (v.glossary === null) { glossary = null; rmSync(files.glossary, { force: true }) } else {
        glossary = { terms: structuredClone(v.glossary), updatedAt: now().toISOString(), updatedBy: String(actor ?? v.by) }
        writeJson(files.glossary, { version: 1, ...glossary })
      }
      glossaryProblem = null
    }
    v.status = 'applied'
    v.appliedAt = now().toISOString()
    v.appliedBy = actor ? String(actor) : null
    v.appliedHow = how
    versions.currentId = v.id
    saveVersions()
    log(`[agent-settings] version ${v.id} in effect (${how}): ${v.changes.join(', ') || 'no change'}`)
    if (indexedOf(before) === indexedOf(v)) return status
    // (no eval run here: with RAG every run embeds the questions — evals run for a gated change and on request only)
    const after = () => rebuild(rebuildReason(v))
    if (deferRebuild) { setImmediate(after); return status }
    return after()
  }
  /** An approval that is no longer needed (the version was replaced, or its evidence came in): its cards are withdrawn. */
  async function supersedeApproval(v) {
    if (v.approval?.status !== 'pending') return
    v.approval.status = 'superseded'
    saveVersions()
    try { await kit.tx(async (t) => t.revokeApprovalDeliveries({ approvalId: v.approval.id })) } catch { /* the card then answers "already decided" */ }
  }
  async function supersede(v) {
    v.status = 'superseded'
    await supersedeApproval(v)
    saveVersions()
  }
  /** The retrieval evidence of a pending version: its search built aside, the suite run on it and on today's search. */
  function evaluateCandidate(v) {
    v.evidence = { ...v.evidence, knowledge: { state: 'running', startedAt: now().toISOString() } }
    saveVersions()
    chain = chain.then(async () => {
      if (versionById(v.id)?.status !== 'pending') return status
      const terms = v.glossary ?? glossaryFromManifest(kit?.manifest?.glossary)
      const cand = await build('candidate', { s: v.settings, terms, swap: false })
      const at = now().toISOString()
      const baseline = knowledgeRunSummary(await runKnowledgeEvals(current, knowledgeSuite), { at, reason: 'baseline', version: versions.currentId })
      const run = knowledgeRunSummary(await runKnowledgeEvals(cand.service, knowledgeSuite), { at, reason: `candidate v${v.id}`, version: v.id })
      const result = compareKnowledge(baseline, run, { minPassRate: gateCfg().knowledgeMinPassRate })
      // a candidate whose RAG / graph could not be built would be measured as BM25F: that is not the change that was asked for
      if (cand.status.failed.length) { result.pass = false; result.problems = cand.status.failed }
      v.evidence = { ...v.evidence, knowledge: { state: 'done', at, service: cand.status.service, result } }
      recordKnowledgeRun(run)
      saveVersions()
      return status
    }).catch((error) => {
      v.evidence = { ...v.evidence, knowledge: { state: 'error', error: String(error?.code ?? error?.message ?? 'error').slice(0, 120) } }
      saveVersions()
      log(`[agent-settings] the evals of version ${v.id} failed: ${v.evidence.knowledge.error}`)
      return status
    })
    return chain
  }
  /**
   * A change of the settings and / or the glossary. Gate off: a version that takes effect at once. Gate on: a PENDING version (on
   * top of the one already pending, which it replaces); one that needs no evidence at all (a key rotated, report roles) takes
   * effect at once too. Returns { version, applied, unchanged }.
   */
  async function propose({ settings: nextSettings, glossary: nextGlossary }, user) {
    const pend = pendingVersion()
    const base = pend ? { settings: pend.settings, glossary: pend.glossary } : snapshot()
    const to = { settings: structuredClone(nextSettings ?? base.settings), glossary: nextGlossary === undefined ? structuredClone(base.glossary) : nextGlossary }
    if (!changedSections(base, to).length) return { version: pend ?? versionById(versions.currentId), applied: !pend, unchanged: true }
    const cur = snapshot()
    const changes = changedSections(cur, to)
    if (pend) await supersede(pend)
    if (!changes.length) return { version: versionById(versions.currentId), applied: true, unchanged: true } // back to what is in effect
    const requirements = gateRequirements(cur, to)
    const needsNothing = !requirements.knowledge && !requirements.models.length && !requirements.policy.length
    if (!gateCfg().enabled || needsNothing) {
      const v = addVersion({ kind: 'change', status: 'applying', by: String(user.id), changes, requirements, ...to })
      await applyVersion(v, user.id, gateCfg().enabled ? 'no_evidence_needed' : 'gate_off')
      return { version: v, applied: true }
    }
    const v = addVersion({ kind: 'change', status: 'pending', by: String(user.id), changes, requirements, evidence: {}, ...to })
    if (requirements.knowledge && knowledgeSuite) evaluateCandidate(v)
    return { version: v, applied: false }
  }
  async function rollBack(target, user) {
    if (!target || !target.appliedAt || target.id === versions.currentId) fail(409, 'cannot_roll_back')
    const pend = pendingVersion()
    if (pend) await supersede(pend)
    const cur = snapshot()
    // the AI's behaviour comes back (models, search, glossary); the rules about changes stay as they are now (gate, SNS)
    const to = { settings: { ...structuredClone(target.settings), sns: cur.settings.sns, gate: cur.settings.gate }, glossary: structuredClone(target.glossary) }
    const v = addVersion({ kind: 'rollback', from: target.id, status: 'applying', by: String(user.id), changes: changedSections(cur, to), ...to })
    await applyVersion(v, user.id, 'rollback')
    return v
  }

  // ── approval of a pending version by ANOTHER administrator (the framework's approval cards, like documents) ────────────────
  const VERSION_SUBJECT = 'agent_settings_version'
  const versionApprovalOf = (v) => v?.approval && { ...v.approval, subjectType: VERSION_SUBJECT, subjectId: String(v.id), expiresAt: new Date(v.approval.expiresAt) }
  const findVersionByApproval = (id) => versions.list.find((v) => v.approval?.id === String(id)) ?? null
  /** An administrator who is neither the person who made the change nor the one who asked for the approval. */
  function mayDecideVersion(a, user) {
    const v = versionById(a?.subjectId)
    return Boolean(user && user.active !== false && adminRoles.includes(user.role) && v && String(user.id) !== String(v.by) && String(user.id) !== String(a.requestedBy))
  }
  async function requestVersionApproval(v, user) {
    if (v.approval?.status === 'pending') fail(409, 'approval_pending')
    const a = { id: randomUUID(), status: 'pending', requestedBy: String(user.id), requiredRole: adminRoles[0], expiresAt: new Date(now().getTime() + APPROVAL_TTL_DAYS * 86_400_000).toISOString() }
    await kit.tx(async (t) => {
      await kit.emitEvent(t, {
        type: 'approval.requested', aggregateType: 'approval', aggregateId: a.id,
        payload: { approvalId: a.id, subjectType: VERSION_SUBJECT, subjectId: String(v.id), requiredRole: a.requiredRole, expiresAt: a.expiresAt },
      })
      v.approval = a
      saveVersions()
    })
    return v
  }
  async function decideVersion(t, a, { action, actor, channel }) {
    const v = versionById(a.subjectId)
    if (!v || v.status !== 'pending' || v.approval?.status !== 'pending') fail(409, 'already_decided')
    if (new Date(v.approval.expiresAt) <= now()) fail(409, 'approval_expired')
    const decided = action === 'approve' ? 'approved' : 'rejected'
    await kit.emitEvent(t, {
      type: 'approval.decided', aggregateType: 'approval', aggregateId: a.id,
      payload: { approvalId: a.id, subjectType: VERSION_SUBJECT, subjectId: String(v.id), decision: action, status: decided, channel, decidedByUserId: actor.id },
    })
    v.approval = { ...v.approval, status: decided, decidedBy: String(actor.id), channel }
    if (action === 'approve') await applyVersion(v, actor.id, 'approved', { deferRebuild: true })
    else { v.status = 'rejected'; saveVersions() }
    return { id: a.id, status: decided, subjectId: String(v.id) }
  }
  const verdictText = (v) => {
    const d = verdictOf(v)
    return d.items.map((i) => (i.kind === 'knowledge' ? `retrieval ${i.state}` : i.kind === 'model' ? `${i.slot} model ${i.model}: ${i.state}` : `rule: ${i.reason}`)).join('; ') || 'no evals needed'
  }

  // ── agent-eval reports: from the runner (bearer AGENT_EVALS_TOKEN) or uploaded by an administrator ─────────────────────────
  const sameSecret = (a, b) => {
    const x = Buffer.from(String(a))
    const y = Buffer.from(String(b))
    return x.length === y.length && timingSafeEqual(x, y)
  }
  /** Resolves when the queued rebuilds and eval runs are done. */
  const idle = async () => { await new Promise((r) => setImmediate(r)); await chain }
  const evalsToken = () => {
    const v = String(env?.[EVALS_TOKEN_ENV] ?? '')
    return v.length >= 32 ? v : null
  }
  function acceptReport(body, by) {
    let r
    try { r = checkAgentReport(body, { now: now(), by }) } catch (error) {
      if (error instanceof ReportError) fail(400, 'invalid_report', error.message)
      throw error
    }
    evalRecords.agent.push(r)
    keep(evalRecords.agent)
    saveEvals()
    log(`[agent-settings] agent-eval report for ${r.model}: ${r.ok ? 'PASS' : 'FAIL'} ${r.total.passed}/${r.total.cases}`)
    return r
  }

  // ── approvals of documents (the framework's approval cards on SNS; the same rule on the web) ──────────────────────────────
  const approvalOf = (meta) => meta?.approval && { ...meta.approval, subjectType: SUBJECT_TYPE, subjectId: meta.id, expiresAt: new Date(meta.approval.expiresAt) }
  const findByApproval = (id) => docs.list().find((d) => d.approval?.id === String(id)) ?? null
  const mayDecide = (a, user) => Boolean(user && user.active !== false && settings.sns.approverRoles.includes(user.role) && String(user.id) !== String(a.requestedBy))
  async function decide(t, a, { action, actor, channel }) {
    const meta = docs.get(a.subjectId)
    if (!meta || meta.approval.status !== 'pending') fail(409, 'already_decided')
    if (new Date(meta.approval.expiresAt) <= now()) fail(409, 'approval_expired')
    const decided = action === 'approve' ? 'approved' : 'rejected'
    await kit.emitEvent(t, {
      type: 'approval.decided', aggregateType: 'approval', aggregateId: a.id,
      payload: { approvalId: a.id, subjectType: SUBJECT_TYPE, subjectId: meta.id, decision: action, status: decided, channel, decidedByUserId: actor.id },
    })
    meta.approval = { ...meta.approval, status: decided, decidedBy: actor.id, channel }
    meta.status = action === 'approve' ? 'published' : 'rejected'
    docs.save(meta)
    if (action === 'approve') setImmediate(() => rebuild('published'))
    return { id: a.id, status: decided, subjectId: meta.id }
  }
  function approvals(own = null) {
    const mine = (a) => a?.subjectType === SUBJECT_TYPE
    const version = (a) => a?.subjectType === VERSION_SUBJECT
    const versionCard = (a) => {
      const v = versionById(a.subjectId)
      return {
        title: 'AI settings change',
        fields: [{ label: 'Version', value: `v${a.subjectId}` }, { label: 'Changes', value: (v?.changes ?? []).join(', ') || '-' }, { label: 'Evals', value: v ? verdictText(v) : '-' }, { label: 'Decide by', value: a.expiresAt.toISOString().slice(0, 10) }],
        body: 'The change gate has not let this change through (its evals failed or are missing, or it loosens a rule). Approve to put it into effect anyway. Details: settings screen, Evals.',
      }
    }
    return {
      get: async (id, c) => approvalOf(findByApproval(id)) ?? versionApprovalOf(findVersionByApproval(id)) ?? (own ? own.get(id, c) : null),
      approvers: async (a, c) => (mine(a)
        ? (await kit.hooks.employees.list({ roles: settings.sns.approverRoles })).filter((u) => mayDecide(a, u))
        : version(a) ? (await kit.hooks.employees.list({ roles: adminRoles })).filter((u) => mayDecideVersion(a, u))
          : own.approvers(a, c)),
      card: async (a, c) => (mine(a)
        ? {
          title: 'Knowledge document',
          fields: [{ label: 'Document', value: a.subjectId }, { label: 'Decide by', value: a.expiresAt.toISOString().slice(0, 10) }],
          body: 'Approve to publish it to the AI\'s knowledge (each employee still finds only what their role may read). Details on the settings screen.',
        }
        : version(a) ? versionCard(a) : own.card(a, c)),
      mayDecide: async (a, user, c) => (mine(a) ? mayDecide(a, user) : version(a) ? mayDecideVersion(a, user) : own.mayDecide(a, user, c)),
      decide: (a, decision, c) => (mine(a) ? decide(c.t, a, decision) : version(a) ? decideVersion(c.t, a, decision) : own.decide(a, decision, c)),
    }
  }
  /** The knowledge.updated report: the report roles, numbers only. */
  function recipientsFor(own = null) {
    return async (event, c) => {
      if (event.type === MODEL_ALERT_EVENT) {
        const p = event.payload ?? {}
        if (!ALERTS.includes(p.alert)) return null
        return {
          users: await kit.hooks.employees.list({ roles: settings.sns.reportRoles }),
          template: `agent.model_${p.alert}`,
          dedupeKey: `${MODEL_ALERT_EVENT}:${p.alertId}`,
          link: '/agent-settings',
          paramsFor: () => ({ failures: Number(p.failures) || 0, minutes: Number(p.minutes) || 0 }),
        }
      }
      if (event.type !== REPORT_EVENT) return own ? own(event, c) : null
      const users = await kit.hooks.employees.list({ roles: settings.sns.reportRoles })
      const p = event.payload ?? {}
      return {
        users,
        dedupeKey: `${REPORT_EVENT}:${p.buildId}`,
        link: '/agent-settings',
        paramsFor: () => ({ documents: Number(p.documents) || 0, chunks: Number(p.chunks) || 0, rejected: Number(p.rejected) || 0, failed: Number(p.failed) || 0 }),
      }
    }
  }

  // ── documents ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function upload(user, b) {
    strictKeys(b, ['title', 'roles', 'keywords', 'text', 'file'], 'invalid_document')
    if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 120) fail(400, 'invalid_title')
    // a Word / Excel file (base64): its text, as Markdown, takes the place of a pasted text — then the same checks
    let from = null
    if (b.file !== undefined) {
      if (b.text !== undefined) fail(400, 'invalid_document', 'text or file, not both')
      strictKeys(b.file, ['name', 'base64'], 'invalid_document')
      if (typeof b.file.name !== 'string' || typeof b.file.base64 !== 'string' || b.file.base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4) fail(413, 'file_too_large')
      try {
        const out = officeToMarkdown(Buffer.from(b.file.base64, 'base64'), b.file.name)
        b = { ...b, text: out.text }
        from = { kind: out.kind, ...out.stats }
      } catch (error) {
        if (error instanceof OfficeError) fail(error.code === 'file_too_large' ? 413 : 400, error.code, error.message)
        throw error
      }
    }
    if (!Array.isArray(b.roles) || !b.roles.length || b.roles.some((r) => !kit.declaredRoles.includes(r))) fail(400, 'invalid_roles')
    if (b.keywords !== undefined && (!Array.isArray(b.keywords) || b.keywords.length > 30 || b.keywords.some((k) => typeof k !== 'string' || k.length > 60))) fail(400, 'invalid_keywords')
    if (typeof b.text !== 'string' || !b.text.trim()) fail(400, 'text_required')
    if (Buffer.byteLength(b.text, 'utf8') > MAX_DOCUMENT_BYTES) fail(413, 'document_too_large')
    const taken = new Set([...ctx.baseDocuments.map((d) => d.id)])
    const meta = {
      id: docs.newId(b.title, taken), title: b.title.trim(), roles: [...new Set(b.roles)], keywords: b.keywords ?? [], status: 'pending',
      uploadedBy: String(user.id), uploadedAt: now().toISOString(), bytes: Buffer.byteLength(b.text, 'utf8'), ...(from ? { from } : {}),
    }
    // the same checks as the index: visibility, sections, links — and personal data (fail: nothing of the text is kept)
    let check
    try {
      check = await ctx.buildIndex([toKnowledgeDoc(meta, b.text)], { onPersonalData: 'skip' })
    } catch (error) {
      fail(400, 'invalid_document', String(error?.message ?? '').split('\n').slice(1, 4).join(' ').slice(0, 300))
    }
    if (check.rejected.length) {
      docs.save({ ...meta, status: 'personal_data', kinds: [...new Set(check.rejected.flatMap((r) => r.kinds))].sort() })
      return docs.get(meta.id)
    }
    if (!settings.sns.requireApproval) {
      docs.save({ ...meta, status: 'published', approval: null }, b.text)
      setImmediate(() => rebuild('published'))
      return docs.get(meta.id)
    }
    const a = { id: randomUUID(), status: 'pending', requestedBy: String(user.id), requiredRole: settings.sns.approverRoles[0], expiresAt: new Date(now().getTime() + APPROVAL_TTL_DAYS * 86_400_000).toISOString() }
    await kit.tx(async (t) => {
      await kit.emitEvent(t, {
        type: 'approval.requested', aggregateType: 'approval', aggregateId: a.id,
        payload: { approvalId: a.id, subjectType: SUBJECT_TYPE, subjectId: meta.id, requiredRole: a.requiredRole, expiresAt: a.expiresAt },
      })
      docs.save({ ...meta, approval: a }, b.text) // after the event is written (the memory store cannot roll files back)
    })
    return docs.get(meta.id)
  }
  /** A document as the list shows it to one viewer: canDecide = this viewer may approve it now (never the uploader). */
  const docJson = (d, viewer = null) => ({ ...d, link: d.status === 'published' ? `${linkPrefix}${d.id}` : null, canDecide: Boolean(viewer && d.status === 'pending' && d.approval?.status === 'pending' && mayDecide(approvalOf(d), viewer)) })

  // ── register: the knowledge service (first build), the routes, the screen ───────────────────────────────────────────────
  /**
   * signOut: the system's sign-out path (POST, e.g. '/api/auth/logout'): the screens show a Sign out button that calls it and opens /login.
   * gateway: { rpcBase } when the system mounts a DSH gateway (@dsh-bridge/gateway, admins only) — the SNS page then shows the
   * organisation's IM bots with dsh-im's own settings screens (web-kit ImBotsShell); rpcBase default '/dsh/api/dsh-im'.
   * numberCheck: true when the AI plane runs the number check (@dsh-bridge/plugin-grounding's bridge-grounding-guard) — the
   * Models page then sets its mode, and the DSH overlay carries it.
   */
  async function register(bridge, { baseDocuments = [], buildIndex, webBase = '', knowledgeOptions = {}, screen = null, gateway = null, signOut = null, evals = {}, feedback = null, numberCheck = false } = {}) {
    if (!bridge?.kit || !bridge?.router) throw new TypeError('agent-settings: pass the result of createBridgeApp')
    if (typeof buildIndex !== 'function') throw new TypeError('agent-settings: buildIndex(documents, options) is required (the system\'s own roles, routes and screen)')
    kit = bridge.kit
    ctx = { baseDocuments, buildIndex, webBase, knowledgeOptions, screen }
    // feedback.kind: the proposal kind of answer feedback (the manifest tool <ns>_propose_answer_feedback; its proposalKinds entry
    // is feedbackProposalKind({ roles }))
    feedbackKind = feedback?.kind ?? null
    // evals.knowledge: the system's retrieval-eval suite (the same file as `npm run evals`): the change gate runs it on a change
    if (evals.knowledge) { checkSuite(evals.knowledge); knowledgeSuite = evals.knowledge }
    await rebuild('start')
    // the first version is what was in effect before versions existed
    if (!versions.list.length || !versionById(versions.currentId)) {
      const v = addVersion({ kind: 'initial', status: 'applied', by: null, changes: [], ...snapshot(), appliedAt: now().toISOString(), appliedHow: 'start' })
      versions.currentId = v.id
      saveVersions()
    }
    const ADMIN = { allow: ['user'], roles: adminRoles }
    const PEOPLE = { allow: ['user'] }
    const { router } = bridge
    const gatewayUrl = () => `${String(webBase || '').replace(/\/+$/, '') || '<this system\'s URL as DSH reaches it>'}${GATEWAY_PATH}`
    const pub = () => ({ ...publicSettings(settings, { env, masterKey }), vectorDb: { available: Boolean(vectorDbSource), source: vectorDbSource, table: vectorTable }, gateway: { available: Boolean(gatewayToken()), tokenEnv: GATEWAY_TOKEN_ENV, path: GATEWAY_PATH }, numberCheck: { available: Boolean(numberCheck) } })

    const gw = gateway ? { rpcBase: String(gateway.rpcBase ?? '/dsh/api/dsh-im') } : null
    // the screens' headers; a language chosen with ?lang= is remembered (agent_lang), so the next screen keeps it
    const screenHeaders = (lang) => {
      const remember = langCookie(lang)
      return { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'content-security-policy': CSP, ...(remember ? { 'set-cookie': remember } : {}) }
    }
    // any signed-in employee may open it: a non-administrator (e.g. staff right after sign-in) goes on to their own /me/sns page
    // instead of reading a JSON 403; the settings themselves (/api/agent/*) stay admin only
    router.add('GET', '/agent-settings', PEOPLE, async ({ req, res, query, principal }) => {
      if (!adminRoles.includes(principal.user.role)) {
        const lang = query.get('lang')
        res.writeHead(302, { location: `/me/sns${lang && /^[a-z]{2}$/.test(lang) ? `?lang=${lang}` : ''}`, 'cache-control': 'no-store' })
        res.end()
        return null
      }
      res.writeHead(200, screenHeaders(query.get('lang')))
      res.end(settingsShell({ lang: query.get('lang'), acceptLanguage: req.headers['accept-language'], cookie: req.headers.cookie, roles: kit.declaredRoles, system: kit.manifest.system ?? {}, user: principal.user, gateway: gw, signOut }))
      return null
    })
    const serveAsset = async ({ res, params }) => {
      const a = asset(params.sub ? `${params.dir}/${params.file}` : params.file)
      if (!a) fail(404, 'not_found')
      res.writeHead(200, { 'content-type': a.type, 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' })
      res.end(a.body)
      return null
    }
    // the app's code (no data): for every signed-in employee, since /me/sns uses it too
    router.add('GET', '/agent-settings/assets/:file', PEOPLE, serveAsset, { patterns: { file: '[A-Za-z0-9._-]{1,120}' } })
    router.add('GET', '/agent-settings/assets/:dir/:file', PEOPLE, (c) => serveAsset({ ...c, params: { ...c.params, sub: true } }), { patterns: { dir: 'chunks|assets', file: '[A-Za-z0-9._-]{1,120}' } })
    // the employee's own SNS link page (web-kit SnsLinkPage over Bridge v1 /me/*: own links only, link code, unlink, notifications)
    router.add('GET', '/me/sns', PEOPLE, async ({ req, res, query, principal }) => {
      res.writeHead(200, screenHeaders(query.get('lang')))
      // the notification types: the manifest's notified events, with their own label / description / audience roles
      const notifyTypes = Object.entries(kit.manifest.events ?? {}).filter(([, e]) => e?.notify).map(([id, e]) => ({ id, label: String(e.label ?? id), help: e.description ? String(e.description) : undefined, roles: e.audience?.roles }))
      res.end(settingsShell({ mode: 'me', notifyTypes, isAdmin: adminRoles.includes(principal.user.role), lang: query.get('lang'), acceptLanguage: req.headers['accept-language'], cookie: req.headers.cookie, roles: kit.declaredRoles, system: kit.manifest.system ?? {}, user: principal.user, signOut }))
      return null
    })
    router.add('GET', '/api/agent/settings', ADMIN, async () => ({ status: 200, body: { ok: true, settings: pub(), roles: kit.declaredRoles, knowledge: status, pending: versionJson(pendingVersion()) } }))
    // "compare by role" on the settings screen: the same knowledge search, asked as a role (no particular employee, so documents
    // shared with named people only are not included). Admins only — they manage every document here anyway. Not logged as a question.
    router.add('GET', '/api/agent/knowledge/preview', ADMIN, async ({ query }) => {
      const q = String(query.get('q') ?? '').trim().slice(0, 200)
      if (!q) fail(400, 'q_required')
      const role = String(query.get('role') ?? '')
      if (!kit.declaredRoles.includes(role)) fail(400, 'invalid_role')
      const n = Number(query.get('limit') ?? 5)
      const limit = Number.isInteger(n) && n >= 1 && n <= 5 ? n : 5
      const result = await knowledge.search(q, { asker: { id: '\u0000preview', role }, limit })
      const results = Array.isArray(result?.results) ? result.results : []
      const terms = results.length && Array.isArray(result?.terms) ? result.terms : []
      return { status: 200, body: { ok: true, query: q, role, found: results.length > 0, results, ...(terms.length ? { terms } : {}) } }
    })
    // the glossary: the company's terms, what they mean and the words employees use instead. Vocabulary only — every entry passes
    // the personal-data screen, and nothing of a refused glossary is kept. Saving swaps the knowledge service (search synonyms).
    router.add('GET', '/api/agent/glossary', ADMIN, async () => ({ status: 200, body: { ok: true, glossary: glossaryJson() } }))
    router.add('PUT', '/api/agent/glossary', ADMIN, async ({ principal, body }) => {
      const b = body ?? {}
      strictKeys(b, ['terms'], 'invalid_glossary')
      let terms
      try {
        terms = checkGlossary(b.terms)
      } catch (error) {
        if (error instanceof GlossaryError) fail(400, error.code, error.message)
        throw error
      }
      const piiScreen = ctx.screen ?? bridgePiiScreen()
      for (const [i, t] of terms.entries()) {
        const found = await piiScreen([t.term, t.meaning, ...t.synonyms].join('\n'))
        if (found?.kinds?.length) fail(400, 'glossary_personal_data', `glossary[${i}] ("${t.term}"): ${[...found.kinds].sort().join(', ')}`)
      }
      const r = await propose({ glossary: terms }, principal.user)
      return { status: r.applied ? 200 : 202, body: { ok: true, glossary: glossaryJson(), knowledge: status, version: versionJson(r.version), applied: r.applied } }
    })
    router.add('PUT', '/api/agent/settings', ADMIN, async ({ principal, body }) => {
      let next
      try {
        // a change goes on top of the pending version when there is one (the change gate is on), else on what is in effect
        next = applySettingsPatch(pendingVersion()?.settings ?? settings, body ?? {}, { roles: kit.declaredRoles, masterKey, vectorDbAvailable: Boolean(vectorDbSource), gatewayAvailable: Boolean(gatewayToken()) })
      } catch (error) {
        if (error instanceof SettingsError) fail(400, error.code, error.message)
        throw error
      }
      // the backup model and the failover switch change who answers, not the index: no rebuild (and no report) for them
      const r = await propose({ settings: next }, principal.user)
      return { status: r.applied ? 200 : 202, body: { ok: true, settings: pub(), knowledge: status, version: versionJson(r.version), applied: r.applied, pending: versionJson(pendingVersion()) } }
    })
    router.add('POST', '/api/agent/settings/test', ADMIN, async ({ body }) => {
      const b = body ?? {}
      strictKeys(b, ['target'])
      if (!['base', 'backup', 'embedding', 'light'].includes(b.target)) fail(400, 'invalid_target')
      const cfg = settings.llm[b.target]
      return { status: 200, body: { ok: true, result: await testConnection(b.target === 'embedding' ? 'embedding' : 'base', cfg, keyOf(cfg), { fetch }) } }
    })
    router.add('GET', '/api/agent/settings/dsh-overlay', ADMIN, async ({ res }) => {
      res.writeHead(200, { 'content-type': 'text/yaml; charset=utf-8', 'cache-control': 'no-store' })
      res.end(dshOverlay(settings.llm.base, { gateway: failoverOn() && gatewayToken() ? { url: gatewayUrl(), tokenEnv: GATEWAY_TOKEN_ENV } : null, numberCheck: numberCheck ? settings.answers.numberCheck : null }))
      return null
    })
    // the last 24 hours of the models in numbers (requests, success rate, failovers, the breaker): metadata only
    router.add('GET', '/api/agent/models/health', ADMIN, async () => ({ status: 200, body: { ok: true, health: modelRouter.health(), usage: { base: baseUse(), ...meter.summary() }, limits: { base: null, light: null, embedding: null, ...settings.limits }, failover: failoverOn(), gateway: Boolean(gatewayToken()) } }))
    // "re-check now" on the Models page: one one-token request to the base or the backup model; an answer marks its open key
    // alert recovered (model-router.mjs recheck). → the result (a code, never a provider's body) and the health afterwards
    router.add('POST', '/api/agent/models/recheck', ADMIN, async ({ body }) => {
      const b = body ?? {}
      strictKeys(b, ['slot'])
      if (!['base', 'backup'].includes(b.slot)) fail(400, 'invalid_slot')
      const result = await modelRouter.recheck(b.slot === 'base' ? 'primary' : 'backup')
      return { status: 200, body: { ok: true, result, health: modelRouter.health() } }
    })
    // the model gateway for the AI plane (DSH): its own bearer token, checked by the handler — not a person, not a delegation
    router.add('POST', `${GATEWAY_PATH}/chat/completions`, { public: true }, createModelGatewayHandler({ router: modelRouter, token: gatewayToken, allow: () => { try { checkLimit(modelRouter.health().requests, settings.limits?.base); return true } catch { return false } } }), { maxBodyBytes: GATEWAY_MAX_BODY_BYTES })
    router.add('GET', '/api/agent/documents', ADMIN, async ({ principal }) => {
      const viewer = await kit.hooks.employees.get(principal.user.id)
      return { status: 200, body: { ok: true, documents: docs.list().map((d) => docJson(d, viewer)) } }
    })
    router.add('POST', '/api/agent/documents', ADMIN, async ({ principal, body }) => ({ status: 201, body: { ok: true, document: docJson(await upload(principal.user, body ?? {}), principal.user) } }), { maxBodyBytes: Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64 * 1024 })
    router.add('POST', '/api/agent/documents/:docId/decision', PEOPLE, async ({ principal, params, body }) => {
      const b = body ?? {}
      strictKeys(b, ['action'])
      if (!['approve', 'reject'].includes(b.action)) fail(400, 'invalid_action')
      const meta = docs.get(params.docId)
      if (!meta?.approval) fail(404, 'not_found')
      const a = approvalOf(meta)
      const user = await kit.hooks.employees.get(principal.user.id)
      if (!mayDecide(a, user)) fail(403, 'role_not_permitted')
      const out = await kit.tx(async (t) => {
        const r = await decide(t, a, { action: b.action, actor: principal.user, channel: 'web' })
        await t.revokeApprovalDeliveries({ approvalId: a.id })
        return r
      })
      return { status: 200, body: { ok: true, approval: out } }
    }, { patterns: { docId: '[a-z0-9][a-z0-9-]{0,62}' } })
    router.add('DELETE', '/api/agent/documents/:docId', ADMIN, async ({ params }) => {
      const meta = docs.get(params.docId)
      if (!meta) fail(404, 'not_found')
      const was = meta.status
      docs.save({ ...meta, status: 'withdrawn', ...(meta.approval?.status === 'pending' ? { approval: { ...meta.approval, status: 'withdrawn' } } : {}) })
      docs.dropText(meta.id)
      if (was === 'published') await rebuild('withdrawn')
      return { status: 200, body: { ok: true } }
    }, { patterns: { docId: '[a-z0-9][a-z0-9-]{0,62}' } })
    // ── versions and the change gate (admins only; deciding: another admin, never the one who made the change) ────────────────
    const viewerOf = async (principal) => (await kit.hooks.employees.get(principal.user.id)) ?? principal.user
    const pendingOr404 = (id) => {
      const v = versionById(id)
      if (!v) fail(404, 'not_found')
      if (v.status !== 'pending') fail(409, 'not_pending')
      return v
    }
    const VERSION_ID = { patterns: { versionId: '[0-9]{1,9}' } }
    router.add('GET', '/api/agent/versions', ADMIN, async ({ principal }) => {
      const viewer = await viewerOf(principal)
      return { status: 200, body: { ok: true, currentId: versions.currentId, gate: gateCfg(), pending: versionJson(pendingVersion(), viewer), versions: [...versions.list].reverse().map((v) => versionJson(v, viewer)) } }
    })
    // apply a pending version whose evidence is complete (any administrator, the author too: the evals decided)
    router.add('POST', '/api/agent/versions/:versionId/apply', ADMIN, async ({ principal, params }) => {
      const v = pendingOr404(params.versionId)
      const verdict = verdictOf(v)
      if (verdict.state !== 'pass') fail(409, 'gate_not_passed', verdict.state)
      if (v.approval?.status === 'pending') await supersedeApproval(v)
      await applyVersion(v, principal.user.id, 'gate_passed')
      return { status: 200, body: { ok: true, version: versionJson(v), settings: pub(), knowledge: status } }
    }, VERSION_ID)
    // the evidence failed or cannot come: ask another administrator (an approval card on SNS, and the Evals page)
    router.add('POST', '/api/agent/versions/:versionId/request-approval', ADMIN, async ({ principal, params }) => {
      const v = pendingOr404(params.versionId)
      if (verdictOf(v).state === 'pass') fail(409, 'gate_passed')
      await requestVersionApproval(v, principal.user)
      return { status: 200, body: { ok: true, version: versionJson(v, await viewerOf(principal)) } }
    }, VERSION_ID)
    router.add('POST', '/api/agent/versions/:versionId/decision', ADMIN, async ({ principal, params, body }) => {
      const b = body ?? {}
      strictKeys(b, ['action'])
      if (!['approve', 'reject'].includes(b.action)) fail(400, 'invalid_action')
      const v = versionById(params.versionId)
      if (!v?.approval) fail(404, 'not_found')
      const a = versionApprovalOf(v)
      if (!mayDecideVersion(a, await viewerOf(principal))) fail(403, 'role_not_permitted')
      const out = await kit.tx(async (t) => {
        const r = await decideVersion(t, a, { action: b.action, actor: principal.user, channel: 'web' })
        await t.revokeApprovalDeliveries({ approvalId: a.id })
        return r
      })
      await idle()
      return { status: 200, body: { ok: true, approval: out, version: versionJson(v), settings: pub(), knowledge: status } }
    }, VERSION_ID)
    router.add('POST', '/api/agent/versions/:versionId/discard', ADMIN, async ({ params }) => {
      const v = pendingOr404(params.versionId)
      await supersede(v)
      v.status = 'discarded'
      saveVersions()
      return { status: 200, body: { ok: true, version: versionJson(v) } }
    }, VERSION_ID)
    router.add('POST', '/api/agent/versions/:versionId/rollback', ADMIN, async ({ principal, params }) => {
      const v = await rollBack(versionById(params.versionId), principal.user)
      return { status: 200, body: { ok: true, version: versionJson(v), settings: pub(), knowledge: status } }
    }, VERSION_ID)

    // ── evals: the records, a retrieval run on demand, agent-eval reports (uploaded here, or from the runner below) ───────────
    router.add('GET', '/api/agent/evals', ADMIN, async () => ({
      status: 200,
      body: {
        ok: true, knowledge: [...evalRecords.knowledge].reverse(), agent: [...evalRecords.agent].reverse(),
        suite: { knowledge: knowledgeSuite ? { cases: knowledgeSuite.cases.length, languages: [...new Set(knowledgeSuite.cases.map((c) => c.lang ?? '-'))].sort() } : null },
        runner: { tokenAvailable: Boolean(evalsToken()), tokenEnv: EVALS_TOKEN_ENV, path: `${EVALS_PATH}/reports`, url: `${String(webBase || '').replace(/\/+$/, '')}${EVALS_PATH}/reports` },
        inUse: chatModelsInUse(settings),
        feedback: feedbackKind ? { kind: feedbackKind, items: await feedbackItems() } : null,
      },
    }))
    // ── answer feedback (a proposal kind of the system: the AI records it when an employee says an answer was wrong) ──────────
    // Administrators confirm it (→ an eval case draft) or dismiss it, here — whoever reviews the system's other proposals.
    router.add('POST', '/api/agent/feedback/:proposalId/:verb', ADMIN, async ({ principal, params }) => {
      if (!feedbackKind) fail(404, 'not_found')
      const accept = params.verb === 'confirm'
      const out = await kit.store.tx(async (t) => {
        const p = await t.getProposal(params.proposalId)
        if (!p || p.kind !== feedbackKind) fail(404, 'not_found')
        if (p.status !== 'pending_review') fail(409, 'already_decided')
        const updated = await t.decideProposal(p.id, { status: accept ? 'accepted' : 'rejected', decidedBy: principal.user.id, comment: null })
        await t.audit({ actor: principal.user.id, action: `proposal.${accept ? 'accept' : 'reject'}`, target: p.id })
        return updated
      })
      const item = await feedbackItem(out)
      return { status: 200, body: { ok: true, feedback: item } }
    }, { patterns: { proposalId: '[0-9a-fA-F-]{36}', verb: 'confirm|dismiss' } })
    router.add('POST', '/api/agent/evals/knowledge/run', ADMIN, async () => {
      await idle()
      return { status: 200, body: { ok: true, run: await runKnowledgeNow('manual') } }
    })
    router.add('POST', '/api/agent/evals/reports', ADMIN, async ({ principal, body }) => ({ status: 201, body: { ok: true, report: acceptReport(body, String(principal.user.id)) } }), { maxBodyBytes: REPORT_MAX_BYTES })
    // the eval runner (CI, or a developer's machine): its own bearer token, checked here — not a person, not a delegation
    router.add('POST', `${EVALS_PATH}/reports`, { public: true }, async ({ req, body }) => {
      const expected = evalsToken()
      if (!expected) fail(404, 'not_found')
      const given = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? ''
      if (!sameSecret(given, expected)) fail(401, 'invalid_token')
      return { status: 201, body: { ok: true, report: { id: acceptReport(body, 'runner').id } } }
    }, { maxBodyBytes: REPORT_MAX_BYTES })
    router.add('POST', '/api/agent/knowledge/rebuild', ADMIN, async () => ({ status: 200, body: { ok: true, knowledge: await rebuild('manual') } }))
    router.add('GET', '/api/agent/knowledge/status', ADMIN, async () => ({ status: 200, body: { ok: true, knowledge: status } }))
    // a pending version whose evals were running when the system stopped: run them again
    const stalled = pendingVersion()
    if (stalled?.evidence?.knowledge?.state === 'running' && knowledgeSuite) evaluateCandidate(stalled)
    return { routes: ['/agent-settings', '/me/sns', '/api/agent/*', `${GATEWAY_PATH}/chat/completions`, `${EVALS_PATH}/reports`] }
  }

  return {
    knowledge, approvals, recipientsFor, register, rebuild,
    /** The model router (base model, backup on failure): health() for scripts and tests. */
    models: modelRouter,
    /** Resolves when the queued rebuilds are done (tests, scripts). */
    idle,
    /** The versions ({ currentId, list } — the list holds the settings snapshots) and the eval records, for scripts and tests. */
    versions: () => structuredClone(versions),
    evals: () => structuredClone(evalRecords),
    settings: () => structuredClone(settings),
    status: () => status,
    documents: () => docs.list(),
    /** The glossary in use: { terms, source: 'saved' | 'manifest', updatedAt, limits }. */
    glossary: () => structuredClone(glossaryJson()),
  }
}

export { buildKnowledgeGraph, checkExtraction, cleanExtraction, EXTRACTION_PROMPT } from './graph-build.mjs'
export { askJson, createChat, createEmbedder, dshOverlay, testConnection, endpointOf, isRetryable, LlmError, parseJsonAnswer, DSH_RETRY_POLICY, RETRY_DEFAULTS, withRetries } from './llm.mjs'
export { FEEDBACK_REASONS, evalCaseDraft, feedbackProposalKind, parseFeedback } from './feedback.mjs'
export { ALERTS, createModelRouter, routedChat, classifyStatus, retryAfterMs, FAILOVER_STATUS } from './model-router.mjs'
export { createModelGatewayHandler, gatewayTokenFrom, GATEWAY_TOKEN_ENV, GATEWAY_PATH } from './model-gateway.mjs'
export { MASTER_KEY_ENV, masterKeyFrom, seal, unseal, resolveKey, keyStatus } from './secrets.mjs'
export { MODES, KINDS, SettingsError, applySettingsPatch, defaultSettings, publicSettings } from './settings.mjs'
export { GATE_DEFAULTS, ReportError, changedSections, chatModelsInUse, checkAgentReport, compareKnowledge, gateRequirements, gateVerdict, knowledgeRunSummary, modelId, reportFor } from './gate.mjs'
export { createFileVectorStore, createDocumentStore } from './stores.mjs'
export { signInPage, safeNext, redirectToSignIn } from './sign-in.mjs'
export { LANG_COOKIE, langCookie, langFromCookie, pickLang } from './screen.mjs'
export { ASK_LIMIT, ASK_MAX, KNOWLEDGE_SEARCH_PATH, PREVIEW_PATH, askUrl, hitRows, previewUrl } from './ask.mjs'
export { ERROR_CODES, errorMessage, problemMessage } from './errors.mjs'
export { createPgVectorStore, digestOf } from './pgvector.mjs'
