// The settings document (agent-settings.json in the data directory): defaults, strict validation of a change, the public view.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { GATE_DEFAULTS } from './gate.mjs'
import { keyStatus, seal } from './secrets.mjs'

export const MODES = Object.freeze(['bm25f', 'rag', 'graph'])
export const KINDS = Object.freeze(['openai', 'azure-openai'])
export const VECTOR_STORES = Object.freeze(['file', 'pgvector'])
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const ENV_RE = /^[A-Z][A-Z0-9_]{1,63}$/

export class SettingsError extends Error {
  constructor(code, message = code) { super(message); this.code = code; this.status = 400 }
}

/** The model slots that can have a limit (requests in the last 24 hours). */
export const LIMIT_SLOTS = Object.freeze(['base', 'light', 'embedding'])
/** The number check's modes, strictest first (bridge-grounding-guard MODES). */
export const NUMBER_CHECK_MODES = Object.freeze(['withhold', 'mark', 'off'])

export function defaultSettings({ adminRoles = ['admin'], vectorStore = 'file' } = {}) {
  const model = () => ({ kind: 'openai', baseUrl: '', model: '', apiKeyEnv: '', apiKey: null })
  return {
    version: 1,
    // backup: the model that answers when the base model's provider is failing; failover.consent = an administrator confirmed that
    // conversations and documents may then go to the backup's endpoint (asked again whenever that endpoint changes)
    // light: the model for the system's own light tasks (knowledge-graph extraction); off = the base model does them
    llm: { base: model(), backup: model(), failover: { enabled: false, consent: false }, embedding: { enabled: false, ...model(), dimensions: null }, light: { enabled: false, ...model() } },
    // requests per model slot in the last 24 hours at most (null = no limit; the default): base = the conversation through the
    // gateway (and the graph build when there is no light model), light, embedding
    limits: { base: null, light: null, embedding: null },
    knowledge: { mode: 'bm25f', vectorStore },
    sns: { requireApproval: true, approverRoles: [...adminRoles], reportRoles: [...adminRoles], reportOn: { rebuilt: true, failures: true, models: true } },
    // the number check of the AI plane's answers (bridge-grounding-guard): mark = the answer plus a note (default), withhold = a
    // fixed sentence instead of an answer with an unchecked figure, off. It reaches DSH through the overlay (dshOverlay)
    answers: { numberCheck: 'mark' },
    // the change gate (gate.mjs): off by default — every change then takes effect at once and is only recorded as a version
    gate: { ...GATE_DEFAULTS },
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
function keys(o, allowed, where) {
  if (!isObj(o)) throw new SettingsError('invalid_settings', `${where}: an object is required`)
  const bad = Object.keys(o).filter((k) => !allowed.includes(k))
  if (bad.length) throw new SettingsError('invalid_settings', `${where}: unknown key(s) ${bad.join(', ')}`)
}
function url(v, where) {
  if (v === '') return ''
  let u
  try { u = new URL(String(v)) } catch { throw new SettingsError('invalid_url', `${where}: not a URL`) }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new SettingsError('invalid_url', `${where}: http(s) only, no credentials in the URL`)
  return u.toString().replace(/\/+$/, '')
}
function roleList(v, roles, where) {
  if (!Array.isArray(v) || !v.length || v.some((r) => !roles.includes(r))) throw new SettingsError('invalid_roles', `${where}: one or more declared roles`)
  return [...new Set(v)]
}

function applyModel(cur, patch, where, { masterKey, embedding = false, toggle = false }) {
  keys(patch, ['kind', 'baseUrl', 'model', 'apiKeyEnv', 'apiKey', ...(embedding ? ['enabled', 'dimensions'] : toggle ? ['enabled'] : [])], where)
  const out = { ...cur }
  if (patch.kind !== undefined) { if (!KINDS.includes(patch.kind)) throw new SettingsError('invalid_kind', `${where}.kind`); out.kind = patch.kind }
  if (patch.baseUrl !== undefined) out.baseUrl = url(patch.baseUrl, `${where}.baseUrl`)
  if (patch.model !== undefined) { if (patch.model !== '' && !MODEL_RE.test(String(patch.model))) throw new SettingsError('invalid_model', `${where}.model`); out.model = String(patch.model) }
  if (patch.apiKeyEnv !== undefined) { if (patch.apiKeyEnv !== '' && !ENV_RE.test(String(patch.apiKeyEnv))) throw new SettingsError('invalid_env_name', `${where}.apiKeyEnv: an environment variable NAME like AZURE_OPENAI_KEY`); out.apiKeyEnv = String(patch.apiKeyEnv) }
  if (patch.apiKey !== undefined) {
    if (patch.apiKey === '' || patch.apiKey === null) out.apiKey = null
    else {
      if (typeof patch.apiKey !== 'string' || patch.apiKey.length > 400 || /\s/.test(patch.apiKey)) throw new SettingsError('invalid_key', `${where}.apiKey`)
      if (!masterKey) throw new SettingsError('key_storage_disabled', `${where}.apiKey: set AGENT_SETTINGS_KEY to store keys, or give an environment variable name`)
      out.apiKey = seal(masterKey, patch.apiKey)
    }
  }
  if (embedding || toggle) {
    if (patch.enabled !== undefined) { if (typeof patch.enabled !== 'boolean') throw new SettingsError('invalid_settings', `${where}.enabled`); out.enabled = patch.enabled }
    if (patch.dimensions !== undefined) {
      if (patch.dimensions !== null && (!Number.isInteger(patch.dimensions) || patch.dimensions < 1 || patch.dimensions > 8192)) throw new SettingsError('invalid_settings', `${where}.dimensions`)
      out.dimensions = patch.dimensions
    }
  }
  return out
}

/** current + a change (PUT body) → the new settings. Throws SettingsError (400). */
export function applySettingsPatch(current, patch, { roles, masterKey = null, vectorDbAvailable = false, gatewayAvailable = false } = {}) {
  keys(patch, ['llm', 'knowledge', 'sns', 'gate', 'answers', 'limits'], 'settings')
  const next = structuredClone(current)
  if (patch.llm !== undefined) {
    keys(patch.llm, ['base', 'backup', 'failover', 'embedding', 'light'], 'llm')
    if (patch.llm.base !== undefined) next.llm.base = applyModel(next.llm.base, patch.llm.base, 'llm.base', { masterKey })
    if (patch.llm.backup !== undefined) {
      const before = next.llm.backup
      next.llm.backup = applyModel(before, patch.llm.backup, 'llm.backup', { masterKey })
      // the consent was given for ONE destination: another endpoint or provider kind needs it again (and failover is off until then)
      if ((next.llm.backup.baseUrl !== before.baseUrl || next.llm.backup.kind !== before.kind) && patch.llm.failover?.consent !== true) next.llm.failover = { enabled: false, consent: false }
    }
    if (patch.llm.failover !== undefined) {
      keys(patch.llm.failover, ['enabled', 'consent'], 'llm.failover')
      for (const [k, v] of Object.entries(patch.llm.failover)) { if (typeof v !== 'boolean') throw new SettingsError('invalid_settings', `llm.failover.${k}`); next.llm.failover[k] = v }
      if (!next.llm.failover.consent) next.llm.failover.enabled = patch.llm.failover.enabled === true // refused below with a clear code
    }
    if (patch.llm.embedding !== undefined) next.llm.embedding = applyModel(next.llm.embedding, patch.llm.embedding, 'llm.embedding', { masterKey, embedding: true })
    if (patch.llm.light !== undefined) next.llm.light = applyModel(next.llm.light ?? { enabled: false, kind: 'openai', baseUrl: '', model: '', apiKeyEnv: '', apiKey: null }, patch.llm.light, 'llm.light', { masterKey, toggle: true })
  }
  if (patch.knowledge !== undefined) {
    keys(patch.knowledge, ['mode', 'vectorStore'], 'knowledge')
    if (patch.knowledge.vectorStore !== undefined) {
      if (!VECTOR_STORES.includes(patch.knowledge.vectorStore)) throw new SettingsError('invalid_vector_store', 'knowledge.vectorStore: file | pgvector')
      if (patch.knowledge.vectorStore === 'pgvector' && !vectorDbAvailable) throw new SettingsError('vector_db_unavailable', 'knowledge.vectorStore pgvector: the system passes no database and AGENT_VECTOR_DB_URL is not set')
      next.knowledge.vectorStore = patch.knowledge.vectorStore
    }
    if (patch.knowledge.mode !== undefined) { if (!MODES.includes(patch.knowledge.mode)) throw new SettingsError('invalid_mode', 'knowledge.mode: bm25f | rag | graph'); next.knowledge.mode = patch.knowledge.mode }
  }
  if (patch.limits !== undefined) {
    keys(patch.limits, LIMIT_SLOTS, 'limits')
    next.limits = { ...next.limits }
    for (const [k, v] of Object.entries(patch.limits)) {
      if (v !== null && (!Number.isInteger(v) || v < 1 || v > 10_000_000)) throw new SettingsError('invalid_settings', `limits.${k}: null (no limit) or a whole number of requests from 1`)
      next.limits[k] = v
    }
  }
  if (patch.answers !== undefined) {
    keys(patch.answers, ['numberCheck'], 'answers')
    if (patch.answers.numberCheck !== undefined) {
      if (!NUMBER_CHECK_MODES.includes(patch.answers.numberCheck)) throw new SettingsError('invalid_settings', `answers.numberCheck: one of ${NUMBER_CHECK_MODES.join(', ')}`)
      next.answers = { ...next.answers, numberCheck: patch.answers.numberCheck }
    }
  }
  if (patch.sns !== undefined) {
    keys(patch.sns, ['requireApproval', 'approverRoles', 'reportRoles', 'reportOn'], 'sns')
    if (patch.sns.requireApproval !== undefined) { if (typeof patch.sns.requireApproval !== 'boolean') throw new SettingsError('invalid_settings', 'sns.requireApproval'); next.sns.requireApproval = patch.sns.requireApproval }
    if (patch.sns.approverRoles !== undefined) next.sns.approverRoles = roleList(patch.sns.approverRoles, roles, 'sns.approverRoles')
    if (patch.sns.reportRoles !== undefined) next.sns.reportRoles = roleList(patch.sns.reportRoles, roles, 'sns.reportRoles')
    if (patch.sns.reportOn !== undefined) {
      keys(patch.sns.reportOn, ['rebuilt', 'failures', 'models'], 'sns.reportOn')
      for (const [k, v] of Object.entries(patch.sns.reportOn)) { if (typeof v !== 'boolean') throw new SettingsError('invalid_settings', `sns.reportOn.${k}`); next.sns.reportOn[k] = v }
    }
  }
  if (patch.gate !== undefined) {
    keys(patch.gate, ['enabled', 'knowledgeMinPassRate', 'reportMaxAgeDays'], 'gate')
    next.gate = { ...GATE_DEFAULTS, ...next.gate }
    if (patch.gate.enabled !== undefined) { if (typeof patch.gate.enabled !== 'boolean') throw new SettingsError('invalid_settings', 'gate.enabled'); next.gate.enabled = patch.gate.enabled }
    if (patch.gate.knowledgeMinPassRate !== undefined) {
      const v = patch.gate.knowledgeMinPassRate
      if (typeof v !== 'number' || !(v >= 0.5 && v <= 1)) throw new SettingsError('invalid_gate_floor', 'gate.knowledgeMinPassRate: 0.5 to 1')
      next.gate.knowledgeMinPassRate = Math.round(v * 100) / 100
    }
    if (patch.gate.reportMaxAgeDays !== undefined) {
      const v = patch.gate.reportMaxAgeDays
      if (!Number.isInteger(v) || v < 1 || v > 90) throw new SettingsError('invalid_gate_age', 'gate.reportMaxAgeDays: 1 to 90')
      next.gate.reportMaxAgeDays = v
    }
  }
  if (next.knowledge.mode === 'rag' && patch.knowledge?.mode === 'rag' && !next.llm.embedding.enabled) throw new SettingsError('embedding_required', 'knowledge.mode rag needs an embedding model (llm.embedding.enabled)')
  // the light model: only complete (URL, model and a key or its variable) can be turned on
  const ready = (m) => Boolean(m?.baseUrl && m?.model && (m?.apiKeyEnv || m?.apiKey))
  if (next.llm.light?.enabled && patch.llm?.light !== undefined && !ready(next.llm.light)) throw new SettingsError('light_model_required', 'llm.light.enabled needs the light model (llm.light: baseUrl, model, a key)')
  // the knowledge graph is built by the light model when it is on, else by the base model: refuse it, like RAG, until that model is set
  const base = next.llm.base
  if (next.knowledge.mode === 'graph' && patch.knowledge?.mode === 'graph' && !next.llm.light?.enabled && !ready(base)) throw new SettingsError('base_model_required', 'knowledge.mode graph needs the base model (llm.base: baseUrl, model, a key) or the light model')
  // failover: a complete backup model, the administrator's consent to its destination, and (for the AI plane) the gateway token
  if (next.llm.failover.enabled && (patch.llm?.failover !== undefined || patch.llm?.backup !== undefined)) {
    const b = next.llm.backup
    if (!(b.baseUrl && b.model && (b.apiKeyEnv || b.apiKey))) throw new SettingsError('backup_model_required', 'llm.failover needs the backup model (llm.backup: baseUrl, model, a key)')
    if (!next.llm.failover.consent) throw new SettingsError('failover_consent_required', 'llm.failover.consent: confirm that conversations and documents may be sent to the backup model when the base model fails')
    if (!gatewayAvailable) throw new SettingsError('gateway_token_required', 'llm.failover needs the model gateway: set AGENT_MODEL_GATEWAY_TOKEN (32 characters or more) in the environment')
  }
  return next
}

/** What GET /api/agent/settings shows: everything but the keys (their status instead). */
export function publicSettings(s, { env, masterKey } = {}) {
  const model = (m) => {
    const { apiKey: _hidden, ...rest } = m
    return { ...rest, key: keyStatus(m, { env, masterKey }) }
  }
  return { ...s, llm: { base: model(s.llm.base), backup: model(s.llm.backup), failover: { ...s.llm.failover }, embedding: model(s.llm.embedding), light: model(s.llm.light ?? { enabled: false, kind: 'openai', baseUrl: '', model: '', apiKeyEnv: '', apiKey: null }) }, keyStorage: Boolean(masterKey) }
}

export function loadSettings(file, defaults) {
  if (!existsSync(file)) return structuredClone(defaults)
  const s = JSON.parse(readFileSync(file, 'utf8'))
  return { ...structuredClone(defaults), ...s, llm: { ...structuredClone(defaults.llm), ...s.llm, failover: { ...defaults.llm.failover, ...s.llm?.failover } }, knowledge: { ...defaults.knowledge, ...s.knowledge }, sns: { ...defaults.sns, ...s.sns, reportOn: { ...defaults.sns.reportOn, ...s.sns?.reportOn } }, gate: { ...defaults.gate, ...s.gate }, answers: { ...defaults.answers, ...s.answers }, limits: { ...defaults.limits, ...s.limits } }
}

/** Atomic write (temp file + rename). */
export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, file)
}
