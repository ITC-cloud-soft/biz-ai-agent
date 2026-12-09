// Declared aggregates (counts, totals, averages computed by the business system under the asker's own rights) — the pure
// functions, then registerAggregate (the route GET /bridge/v1/aggregates/<name> on createBridgeApp's router).
// Moved here from biz-ai-agent's @dsh-bridge/aggregates (2026-12-09); that package re-exports this module.
//
// What the business system may count, add up and average for the AI — and nothing else. Pure functions.
//
//   defineAggregate({
//     name: 'leave-requests',                               the URL segment: GET /bridge/v1/aggregates/leave-requests
//     rows: async (asker, ctx) => [...],                    ONLY the rows this asker may see — the same rule as the screen
//     measures:   { count: { kind: 'count' }, days: { kind: 'sum', field: 'days', unit: 'days' }, average_days: { kind: 'avg', field: 'days', unit: 'days' } },
//     dimensions: { status: { field: 'status' }, month: { field: 'startsOn', bucket: 'month' } },
//     filters:    { status: { field: 'status', values: ['pending', 'approved'] }, from: { field: 'startsOn', op: 'gte', type: 'date' }, to: { field: 'startsOn', op: 'lte', type: 'date' } },
//   })
//
// Why declared, and not free SQL: the system decides which numbers exist (measures), how they may be cut (dimensions, filters)
// and — through rows(asker) — whose rows are counted. A question that needs anything else gets "the system does not give that
// figure", which is the honest answer. The model gets the result and only the result: it never adds up rows itself (a number
// check on the AI side, e.g. biz-ai-agent's plugin-grounding, then finds every figure in a tool result).
import { fail } from './http.mjs'

export const AGGREGATE_NAME_RE = /^[a-z][a-z0-9-]{0,62}$/
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const MAX_GROUPS = 100
const KINDS = ['count', 'sum', 'avg', 'min', 'max']
const BUCKETS = ['day', 'month', 'year']
const RESERVED = ['measure', 'groupBy']

export class AggregateError extends Error {
  constructor(code, message = code) { super(message); this.code = code; this.status = 400 }
}

const valueOf = (row, field) => (typeof field === 'function' ? field(row) : row?.[field])
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Checks a declaration at start (a mistake here is the developer's: TypeError). Returns a frozen copy. */
export function defineAggregate(def) {
  const where = `defineAggregate(${def?.name ?? '?'})`
  if (!isObj(def)) throw new TypeError('defineAggregate: a declaration object is required')
  if (!AGGREGATE_NAME_RE.test(String(def.name ?? ''))) throw new TypeError(`${where}: name must match ${AGGREGATE_NAME_RE}`)
  if (typeof def.rows !== 'function') throw new TypeError(`${where}: rows(asker, ctx) is required — the rows THIS asker may see`)
  const measures = Object.entries(def.measures ?? {})
  if (!measures.length) throw new TypeError(`${where}: at least one measure`)
  for (const [k, m] of measures) {
    if (!KEY_RE.test(k)) throw new TypeError(`${where}: measure name ${k}`)
    if (!KINDS.includes(m?.kind)) throw new TypeError(`${where}: measure ${k}: kind ${KINDS.join(' | ')}`)
    if (m.kind !== 'count' && m.field === undefined) throw new TypeError(`${where}: measure ${k}: field is required for ${m.kind}`)
  }
  for (const [k, d] of Object.entries(def.dimensions ?? {})) {
    if (!KEY_RE.test(k)) throw new TypeError(`${where}: dimension name ${k}`)
    if (d?.field === undefined) throw new TypeError(`${where}: dimension ${k}: field is required`)
    if (d.bucket !== undefined && !BUCKETS.includes(d.bucket)) throw new TypeError(`${where}: dimension ${k}: bucket ${BUCKETS.join(' | ')}`)
  }
  for (const [k, f] of Object.entries(def.filters ?? {})) {
    if (!KEY_RE.test(k) || RESERVED.includes(k)) throw new TypeError(`${where}: filter name ${k}`)
    if (f?.field === undefined) throw new TypeError(`${where}: filter ${k}: field is required`)
    if (Array.isArray(f.values)) { if (!f.values.length || f.values.some((v) => typeof v !== 'string')) throw new TypeError(`${where}: filter ${k}: values are strings`) }
    else if (!['gte', 'lte'].includes(f.op) || !['date', 'number'].includes(f.type)) throw new TypeError(`${where}: filter ${k}: either values [...] or op gte | lte with type date | number`)
  }
  return Object.freeze({ ...def, measures: { ...def.measures }, dimensions: { ...(def.dimensions ?? {}) }, filters: { ...(def.filters ?? {}) } })
}

/** The JSON Schema of the tool's arguments — put it as the manifest tool's `input` (a test keeps the two equal). */
export function aggregateInputSchema(def) {
  const properties = { measure: { enum: Object.keys(def.measures) } }
  const dims = Object.keys(def.dimensions)
  if (dims.length) properties.groupBy = { enum: dims }
  for (const [k, f] of Object.entries(def.filters)) {
    properties[k] = Array.isArray(f.values) ? { enum: [...f.values] } : f.type === 'date' ? { type: 'string', format: 'date' } : { type: 'number' }
  }
  return { type: 'object', additionalProperties: false, required: ['measure'], properties }
}

/** The query string of a request → { measure, groupBy, filters } or AggregateError (400). */
export function parseAggregateQuery(def, query) {
  const get = (k) => (typeof query?.get === 'function' ? query.get(k) : query?.[k] ?? null)
  const keys = typeof query?.keys === 'function' ? [...query.keys()] : Object.keys(query ?? {})
  const allowed = new Set([...RESERVED, ...Object.keys(def.filters)])
  const unknown = keys.filter((k) => !allowed.has(k))
  if (unknown.length) throw new AggregateError('unknown_parameter', `unknown parameter(s): ${unknown.join(', ')}`)
  const measure = get('measure') ?? Object.keys(def.measures)[0]
  if (!Object.hasOwn(def.measures, measure)) throw new AggregateError('invalid_measure', `measure: ${Object.keys(def.measures).join(' | ')}`)
  const groupBy = get('groupBy') || null
  if (groupBy !== null && !Object.hasOwn(def.dimensions, groupBy)) throw new AggregateError('invalid_group_by', `groupBy: ${Object.keys(def.dimensions).join(' | ') || 'none'}`)
  const filters = {}
  for (const [k, f] of Object.entries(def.filters)) {
    const v = get(k)
    if (v === null || v === '') continue
    if (Array.isArray(f.values)) { if (!f.values.includes(v)) throw new AggregateError(`invalid_${k}`, `${k}: ${f.values.join(' | ')}`); filters[k] = v }
    else if (f.type === 'date') { if (!DATE_RE.test(v) || Number.isNaN(Date.parse(v))) throw new AggregateError(`invalid_${k}`, `${k}: YYYY-MM-DD`); filters[k] = v }
    else { const n = Number(v); if (!Number.isFinite(n)) throw new AggregateError(`invalid_${k}`, `${k}: a number`); filters[k] = n }
  }
  return { measure, groupBy, filters }
}

const round = (n) => (n === null ? null : Math.round(n * 100) / 100)
const bucketOf = (v, bucket) => {
  if (!bucket) return v === null || v === undefined || v === '' ? '(none)' : String(v)
  const s = String(v ?? '')
  if (!DATE_RE.test(s.slice(0, 10))) return '(none)'
  return bucket === 'year' ? s.slice(0, 4) : bucket === 'month' ? s.slice(0, 7) : s.slice(0, 10)
}
function measureOf(m, rows) {
  if (m.kind === 'count') return rows.length
  const nums = rows.map((r) => Number(valueOf(r, m.field))).filter((n) => Number.isFinite(n))
  if (!nums.length) return m.kind === 'sum' ? 0 : null
  if (m.kind === 'sum') return round(nums.reduce((a, b) => a + b, 0))
  if (m.kind === 'avg') return round(nums.reduce((a, b) => a + b, 0) / nums.length)
  return m.kind === 'min' ? Math.min(...nums) : Math.max(...nums)
}

/**
 * The result over rows the asker may see (rows() already applied the rights):
 * { aggregate, measure, kind, unit, groupBy, filters, value | groups: [{ key, value, rows }], rows, asOf }
 */
export function computeAggregate(def, rows, { measure, groupBy = null, filters = {} }, { now = new Date() } = {}) {
  const m = def.measures[measure]
  let list = Array.isArray(rows) ? rows : []
  for (const [k, v] of Object.entries(filters)) {
    const f = def.filters[k]
    list = list.filter((r) => {
      const x = valueOf(r, f.field)
      if (Array.isArray(f.values)) return x === v
      if (f.type === 'date') { const d = String(x ?? '').slice(0, 10); return DATE_RE.test(d) && (f.op === 'gte' ? d >= v : d <= v) }
      const n = Number(x)
      return Number.isFinite(n) && (f.op === 'gte' ? n >= v : n <= v)
    })
  }
  const out = { aggregate: def.name, measure, kind: m.kind, ...(m.unit ? { unit: m.unit } : {}), groupBy, filters, rows: list.length, asOf: now.toISOString() }
  if (!groupBy) return { ...out, value: measureOf(m, list) }
  const d = def.dimensions[groupBy]
  const groups = new Map()
  for (const r of list) {
    const key = bucketOf(valueOf(r, d.field), d.bucket)
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const keys = [...groups.keys()].sort()
  return { ...out, groups: keys.slice(0, MAX_GROUPS).map((key) => ({ key, value: measureOf(m, groups.get(key)), rows: groups.get(key).length })), ...(keys.length > MAX_GROUPS ? { truncated: true } : {}) }
}

// ── the route ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export const AGGREGATES_PATH = '/bridge/v1/aggregates'
export const aggregateEndpoint = (name) => `GET ${AGGREGATES_PATH}/${name}`

/**
 * registerAggregate(bridge, def) — bridge = the result of createBridgeApp ({ router, kit }); def = defineAggregate(...) or its input.
 * @returns {{ path: string, endpoint: string, delegatedRoles: string[] }}
 */
export function registerAggregate(bridge, declaration) {
  const { router, kit } = bridge ?? {}
  if (!router || !kit) throw new TypeError('registerAggregate: pass the result of createBridgeApp ({ router, kit })')
  const def = defineAggregate(declaration)
  const path = `${AGGREGATES_PATH}/${def.name}`
  const endpoint = aggregateEndpoint(def.name)
  const delegatedRoles = kit.allowlist[endpoint] ?? []
  if (!delegatedRoles.length) kit.log?.(`[server-kit aggregates] the manifest declares no read tool "${endpoint}": the AI (delegations) cannot use ${def.name}`)
  router.add('GET', path, kit.readToolPolicy(endpoint, [...kit.declaredRoles]), async ({ principal, query }) => {
    let q
    try { q = parseAggregateQuery(def, query) } catch (error) {
      if (error instanceof AggregateError) fail(400, error.code, error.message)
      throw error
    }
    const asker = { id: String(principal.user.id), role: principal.user.role }
    const rows = await def.rows(asker, kit.ctx())
    return { status: 200, body: { ok: true, ...computeAggregate(def, rows, q, { now: kit.now?.() ?? new Date() }) } }
  })
  return { path, endpoint, delegatedRoles: [...delegatedRoles] }
}

