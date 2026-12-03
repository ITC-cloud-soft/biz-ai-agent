// The configuration file of table-bridge (YAML or JSON): one table, its columns, which status changes are events, who
// sees which rows, which decisions are written back. loadConfig() reads it, fills the defaults and fails fast with every
// problem at once. `${NAME}` in a string is replaced by the environment variable NAME (secrets never live in the file).
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parseYaml } from '@dsh-bridge/protocol'

export const ROLES = Object.freeze(['admin', 'manager', 'staff'])
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
const TABLE_RE = /^([A-Za-z_][A-Za-z0-9_]{0,62}\.)?[A-Za-z_][A-Za-z0-9_]{0,62}$/
const STATUS_RE = /^[a-z][a-z0-9_]{0,39}$/
const EVENT_TYPE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
const ENTITY_RE = /^[a-z][a-z0-9_]{1,39}$/
const SYSTEM_ID_RE = /^[a-z][a-z0-9-]{1,39}$/
const ENV_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g

export class ConfigError extends Error {
  constructor(problems) {
    super(`table-bridge config:\n  - ${problems.join('\n  - ')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

/** Replaces ${NAME} by env.NAME in every string (an unset variable is a problem, never an empty string). */
function interpolate(value, env, problems, path = '') {
  if (typeof value === 'string') {
    return value.replace(ENV_RE, (_, name) => {
      if (env[name] === undefined || env[name] === '') { problems.push(`${path}: environment variable ${name} is not set`); return '' }
      return env[name]
    })
  }
  if (Array.isArray(value)) return value.map((v, i) => interpolate(v, env, problems, `${path}[${i}]`))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, env, problems, path ? `${path}.${k}` : k)]))
  return value
}

/** loadConfig({ file } | { config, baseDir }, { env }) -> the normalised configuration (throws ConfigError). */
export function loadConfig(source, { env = process.env } = {}) {
  let raw
  let baseDir = source.baseDir ?? process.cwd()
  if (source.file) {
    const text = readFileSync(source.file, 'utf8')
    raw = /\.json$/i.test(source.file) ? JSON.parse(text) : parseYaml(text)
    baseDir = dirname(resolve(source.file))
  } else raw = structuredClone(source.config)
  const problems = []
  const c = interpolate(raw ?? {}, env, problems)
  const out = normalise(c, problems, baseDir)
  if (problems.length) throw new ConfigError(problems)
  return out
}

const list = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])

function normalise(c, problems, baseDir) {
  const bad = (msg) => problems.push(msg)
  // a SQL column is an identifier; a Bitable field name may be any short text (状态, 负责人 …)
  const fieldRe = c.table?.source === 'bitable' ? /^[^\u0000-\u001f"]{1,100}$/ : IDENT_RE
  const ident = (v, path) => {
    if (typeof v !== 'string' || !fieldRe.test(v)) bad(`${path}: ${c.table?.source === 'bitable' ? 'a field name' : 'a column name of letters, digits and _'} (got ${JSON.stringify(v)})`)
    return v
  }

  // ── where the Bridge keeps its state (and, for a SQL table, where the table is) ─────────────────────────────────────
  const db = c.database ?? {}
  const database = { kind: db.kind ?? 'sqlite' }
  if (database.kind === 'sqlite') {
    if (typeof db.file !== 'string' || !db.file) bad('database.file: the SQLite file (created when missing)')
    else database.file = db.file === ':memory:' || isAbsolute(db.file) ? db.file : resolve(baseDir, db.file)
  } else if (database.kind === 'postgres') {
    if (typeof db.url !== 'string' || !/^postgres(ql)?:\/\//.test(db.url)) bad('database.url: postgres://… (put it in an environment variable: url: ${DATABASE_URL})')
    database.url = db.url
    database.max = Number.isInteger(db.max) ? db.max : 5
  } else bad(`database.kind: sqlite or postgres (got ${JSON.stringify(db.kind)})`)

  // ── the system ──────────────────────────────────────────────────────────────────────────────────────────────────
  const t = c.table ?? {}
  const sys = c.system ?? {}
  const source = t.source ?? 'database'
  if (!['database', 'bitable'].includes(source)) bad(`table.source: database or bitable (got ${JSON.stringify(source)})`)
  if (source === 'database' && (typeof t.name !== 'string' || !TABLE_RE.test(t.name))) bad(`table.name: the table (schema.table allowed) (got ${JSON.stringify(t.name)})`)
  const entity = t.entity ?? String(t.name ?? 'record').split('.').pop().toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/s$/, '')
  if (!ENTITY_RE.test(entity)) bad(`table.entity: [a-z][a-z0-9_] (got ${JSON.stringify(entity)})`)
  const system = {
    id: sys.id ?? `${entity.replace(/_/g, '-')}s`,
    name: sys.name ?? `${entity[0]?.toUpperCase() ?? ''}${entity.slice(1).replace(/_/g, ' ')}s`,
    locale: sys.locale ?? 'en-US',
    timezone: sys.timezone ?? 'UTC',
    description: sys.description ?? null,
    orgId: sys.orgId ?? 'my-org',
  }
  if (!SYSTEM_ID_RE.test(system.id)) bad(`system.id: [a-z][a-z0-9-] (got ${JSON.stringify(system.id)})`)

  const columns = t.columns ?? {}
  const table = {
    source,
    name: t.name ?? null,
    entity,
    label: t.label ?? `${entity[0]?.toUpperCase() ?? ''}${entity.slice(1).replace(/_/g, ' ')}`,
    primaryKey: source === 'bitable' ? 'record_id' : ident(t.primaryKey ?? 'id', 'table.primaryKey'),
    keyType: source === 'bitable' ? 'text' : t.keyType ?? 'integer',
    status: ident(columns.status ?? t.statusColumn ?? 'status', 'table.columns.status'),
    assignee: columns.assignee ?? t.assigneeColumn ?? null,
    requester: columns.requester ?? t.requesterColumn ?? null,
    updatedAt: columns.updatedAt ?? t.updatedAtColumn ?? null,
    updatedAtFormat: t.updatedAtFormat ?? 'iso',
    link: t.link ?? '/api/records/{id}',
  }
  if (!['integer', 'text'].includes(table.keyType)) bad(`table.keyType: integer or text (got ${JSON.stringify(table.keyType)})`)
  if (!['iso', 'epoch_ms', 'epoch_s'].includes(table.updatedAtFormat)) bad('table.updatedAtFormat: iso, epoch_ms or epoch_s')
  for (const k of ['assignee', 'requester', 'updatedAt']) if (table[k] !== null) ident(table[k], `table.columns.${k}`)
  if (typeof table.link !== 'string' || !table.link.includes('{id}') || !/^(\/|https:\/\/)\S+$/.test(table.link)) bad('table.link: a web path or https URL with {id}, e.g. /requests/{id} (default /api/records/{id})')

  const statuses = list(t.statuses)
  if (!statuses.length) bad('table.statuses: the status values of the status column (e.g. [open, pending_approval, approved, rejected, done])')
  for (const s of statuses) if (typeof s !== 'string' || !STATUS_RE.test(s)) bad(`table.statuses: "${s}" must be [a-z][a-z0-9_] (map other values in your app, or rename them)`)

  // ── what the AI may read ────────────────────────────────────────────────────────────────────────────────────────
  const r = c.read ?? {}
  const readColumns = list(r.columns ?? [table.primaryKey, table.status])
  readColumns.forEach((col, i) => ident(col, `read.columns[${i}]`))
  for (const must of [table.primaryKey, table.status]) if (!readColumns.includes(must)) readColumns.unshift(must)
  const read = {
    columns: [...new Set(readColumns)],
    pii: r.pii ?? 'none',
    description: r.description ?? null,
  }
  if (!['none', 'personal', 'financial', 'sensitive', 'health'].includes(read.pii)) bad('read.pii: none, personal, financial, sensitive or health')

  // ── who sees which rows ─────────────────────────────────────────────────────────────────────────────────────────
  const access = {}
  const rawAccess = c.access ?? { admin: 'all', manager: 'all', staff: table.assignee ? `${table.assignee} = :userId` : 'none' }
  for (const role of ROLES) access[role] = parseAccess(rawAccess[role] ?? 'none', `access.${role}`, bad, ident)

  // ── status changes that are events ──────────────────────────────────────────────────────────────────────────────
  const events = []
  list(c.events).forEach((e, i) => {
    const p = `events[${i}]`
    const to = e?.when?.status ?? e?.to
    if (!statuses.includes(to)) { bad(`${p}.when.status: one of table.statuses (got ${JSON.stringify(to)})`); return }
    const from = e?.when?.from === undefined ? null : list(e.when.from)
    for (const f of from ?? []) if (!statuses.includes(f)) bad(`${p}.when.from: "${f}" is not in table.statuses`)
    const type = e.type ?? `${entity}.${to}`
    if (!EVENT_TYPE_RE.test(type) || type.startsWith('approval.') || type.startsWith('sns_identity.')) bad(`${p}.type: ${JSON.stringify(type)} (entity.status_like, not approval.* / sns_identity.*)`)
    const notify = e.notify === undefined || e.notify === null ? null : parseAudience(e.notify, `${p}.notify`, bad, table)
    events.push({
      to, from, type, notify,
      label: e.label ?? `${table.label} ${to.replace(/_/g, ' ')}`,
      message: e.message ?? null,
      action: e.action ?? null,
      severity: e.severity ?? 'info',
    })
  })
  const types = new Set()
  for (const e of events) {
    if (types.has(e.type)) bad(`events: the event type ${e.type} is declared twice`)
    types.add(e.type)
  }

  // ── approvals: a status that waits for a person; the decision is written back ─────────────────────────────────────
  let approval = null
  if (c.approval) {
    const a = c.approval
    approval = {
      status: a.when?.status ?? a.status,
      roles: list(a.roles ?? ['admin', 'manager']),
      approve: a.approve?.status ?? a.approve,
      reject: a.reject?.status ?? a.reject,
      ttlDays: Number.isInteger(a.ttlDays) ? a.ttlDays : 14,
      title: a.title ?? `${table.label} approval`,
    }
    for (const k of ['status', 'approve', 'reject']) if (!statuses.includes(approval[k])) bad(`approval.${k === 'status' ? 'when.status' : `${k}.status`}: one of table.statuses (got ${JSON.stringify(approval[k])})`)
    if (new Set([approval.status, approval.approve, approval.reject]).size !== 3) bad('approval: the waiting, approved and rejected statuses must differ')
    for (const role of approval.roles) if (!ROLES.includes(role) || role === 'staff') bad(`approval.roles: admin and / or manager (got ${JSON.stringify(role)})`)
    if (approval.ttlDays < 1 || approval.ttlDays > 90) bad('approval.ttlDays: 1–90')
    if (!table.requester && !table.assignee) bad('approval: needs table.columns.requester or table.columns.assignee (the person who asks never decides)')
  }

  // ── what the AI may propose (a person accepts every proposal) ─────────────────────────────────────────────────────
  const pr = c.proposals ?? {}
  const proposals = {
    statuses: list(pr.statuses ?? []),
    roles: list(pr.roles ?? ROLES),
    notes: pr.notes !== false,
  }
  for (const s of proposals.statuses) {
    if (!statuses.includes(s)) bad(`proposals.statuses: "${s}" is not in table.statuses`)
    if (approval && [approval.approve, approval.reject].includes(s)) bad(`proposals.statuses: "${s}" is an approval decision: only the approvers decide it (the AI never proposes it)`)
  }
  for (const role of proposals.roles) if (!ROLES.includes(role)) bad(`proposals.roles: admin / manager / staff (got ${JSON.stringify(role)})`)

  // ── polling ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const poll = { intervalMs: Number.isInteger(c.poll?.intervalMs) ? c.poll.intervalMs : 2000 }
  if (poll.intervalMs < 200) bad('poll.intervalMs: at least 200')

  // ── Feishu / Lark Bitable (table.source: bitable) ─────────────────────────────────────────────────────────────────
  let bitable = null
  if (source === 'bitable') {
    const b = c.bitable ?? {}
    bitable = {
      appToken: b.appToken, tableId: b.tableId, appId: b.appId, appSecret: b.appSecret,
      baseUrl: (b.baseUrl ?? 'https://open.feishu.cn').replace(/\/+$/, ''),
      viewId: b.viewId ?? null,
    }
    for (const k of ['appToken', 'tableId', 'appId', 'appSecret']) if (typeof bitable[k] !== 'string' || !bitable[k]) bad(`bitable.${k}: required (appId / appSecret from environment variables: appSecret: \${FEISHU_APP_SECRET})`)
    if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(bitable.baseUrl)) bad('bitable.baseUrl: https://open.feishu.cn, https://open.larksuite.com (or http://127.0.0.1 for a fake)')
  }

  // the notification text: {recordNumber} only for a numeric key (template parameters are typed: no free text)
  for (const e of events) {
    const now = e.to.replace(/_/g, ' ')
    e.message ??= table.keyType === 'integer' ? `${table.label} #{recordNumber} is now ${now}.` : `A ${table.label.toLowerCase()} is now ${now}.`
    for (const m of [e.message, e.action ?? '']) {
      for (const [, p] of m.matchAll(/\{([A-Za-z0-9_]+)\}/g)) {
        if (p !== 'recordNumber' || table.keyType !== 'integer') bad(`events (${e.type}): the placeholder {${p}} (only {recordNumber}, and only with keyType integer)`)
      }
    }
  }

  const server = {
    port: Number.isInteger(c.server?.port) ? c.server.port : 8787,
    host: c.server?.host ?? '127.0.0.1',
    serviceToken: c.server?.serviceToken ?? null,
    bffSecret: c.server?.bffSecret ?? null,
  }
  const users = list(c.users).map((u, i) => {
    const p = `users[${i}]`
    if (!u || typeof u !== 'object') { bad(`${p}: { loginId, password, role, displayName?, ref? }`); return null }
    if (typeof u.loginId !== 'string' || !/^[A-Za-z0-9._@-]{2,64}$/.test(u.loginId)) bad(`${p}.loginId: [A-Za-z0-9._@-]{2,64}`)
    if (typeof u.password !== 'string' || u.password.length < 8) bad(`${p}.password: at least 8 characters (from an environment variable: password: \${ALICE_PASSWORD})`)
    if (!ROLES.includes(u.role)) bad(`${p}.role: admin / manager / staff`)
    return { loginId: u.loginId, password: u.password, role: u.role, displayName: u.displayName ?? null, ref: u.ref === undefined ? null : String(u.ref) }
  }).filter(Boolean)
  return { system, database, table, statuses, read, access, events, approval, proposals, poll, bitable, server, users }
}

/**
 * A row rule: "all" | "none" | "col = :userId" (AND-joined with "and") | { col: ':userId' | value | [values] } | a list of
 * those (any of them). -> { all: true } | { none: true } | { any: [[{ column, value | userRef | values }]] }
 */
export function parseAccess(rule, path, bad, ident) {
  if (rule === 'all') return { all: true }
  if (rule === 'none' || rule === null || rule === undefined) return { none: true }
  const conj = (r) => {
    if (typeof r === 'string') {
      return r.split(/\s+and\s+/i).map((part) => {
        const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(:userId|'[^']*'|-?\d+)\s*$/.exec(part)
        if (!m) { bad(`${path}: "${part}" (write col = :userId, col = 'value' or col = 42; join with "and")`); return null }
        return m[2] === ':userId' ? { column: ident(m[1], path), userRef: true } : { column: ident(m[1], path), value: m[2].startsWith("'") ? m[2].slice(1, -1) : Number(m[2]) }
      }).filter(Boolean)
    }
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      return Object.entries(r).map(([col, v]) => (v === ':userId' ? { column: ident(col, path), userRef: true }
        : Array.isArray(v) ? { column: ident(col, path), values: v } : { column: ident(col, path), value: v }))
    }
    bad(`${path}: all, none, "col = :userId" or { col: ':userId' }`)
    return []
  }
  const any = (Array.isArray(rule) ? rule : [rule]).map(conj).filter((c) => c.length)
  return any.length ? { any } : { none: true }
}

/** notify: assignee | requester | { roles: [...] } | [ ... ] -> { assignee, requester, roles } */
function parseAudience(n, path, bad, table) {
  const out = { assignee: false, requester: false, roles: [] }
  for (const x of list(n)) {
    if (x === 'assignee') { out.assignee = true; if (!table.assignee) bad(`${path}: assignee needs table.columns.assignee`) }
    else if (x === 'requester') { out.requester = true; if (!table.requester) bad(`${path}: requester needs table.columns.requester`) }
    else if (x && typeof x === 'object' && Array.isArray(x.roles)) {
      for (const r of x.roles) if (!ROLES.includes(r)) bad(`${path}.roles: admin / manager / staff (got ${JSON.stringify(r)})`)
      out.roles.push(...x.roles)
    } else bad(`${path}: assignee, requester or { roles: [manager] } (got ${JSON.stringify(x)})`)
  }
  return out
}
