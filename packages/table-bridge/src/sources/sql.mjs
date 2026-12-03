// The table in the same database as the Bridge state (SQLite file or PostgreSQL): reads filtered by the row rules in SQL,
// a snapshot of (key, status, people, updated) for change detection, and the one write a person's decision makes.
import { q, quote } from '../sql.mjs'

/**
 * createSqlSource(config) -> source. Every method takes `db` (the transaction's connection when there is one).
 * A row rule is { all } | { none } | { any: [[{ column, value | values | userRef }]] } (config.parseAccess); `viewer.ref` is
 * the value that stands for the viewer in the table's people columns.
 */
export function createSqlSource(config) {
  const { table, read } = config
  const T = quote(table.name)
  const K = quote(table.primaryKey)
  const S = quote(table.status)
  const people = [table.assignee, table.requester].filter(Boolean)
  const ruleCols = Object.values(config.access).flatMap((r) => r.any?.flat().map((c) => c.column) ?? [])
  const readCols = [...new Set([...read.columns, ...people, ...ruleCols])]
  const key = (v) => (table.keyType === 'integer' ? Number(v) : String(v))

  /** where-clause of a row rule, its args continuing at $start. */
  function ruleSql(rule, viewer, start) {
    if (rule.all) return { sql: 'true', args: [] }
    if (rule.none) return { sql: 'false', args: [] }
    const args = []
    const ors = rule.any.map((conj) => conj.map((c) => {
      if (c.userRef) { args.push(viewer?.ref ?? null); return `${quote(c.column)} = $${start + args.length - 1}` }
      if (c.values) {
        const ph = c.values.map((v) => { args.push(v); return `$${start + args.length - 1}` })
        return `${quote(c.column)} in (${ph.join(', ')})`
      }
      args.push(c.value)
      return `${quote(c.column)} = $${start + args.length - 1}`
    }).join(' and '))
    return { sql: ors.map((x) => `(${x})`).join(' or '), args }
  }

  const select = readCols.map(quote).join(', ')
  const out = (r) => {
    const row = {}
    for (const c of readCols) row[c] = normal(r[c])
    return row
  }

  return {
    kind: 'sql',
    validKey(v) {
      if (table.keyType === 'integer') return /^-?\d{1,15}$/.test(String(v))
      return typeof v === 'string' && v.length > 0 && v.length <= 200
    },
    async list(db, rule, viewer, { status = null, limit = 50 } = {}) {
      const w = ruleSql(rule, viewer, 1)
      const args = [...w.args]
      let where = `(${w.sql})`
      if (status) { args.push(status); where += ` and ${S} = $${args.length}` }
      args.push(limit)
      const order = table.updatedAt ? `${quote(table.updatedAt)} desc, ${K} desc` : `${K} desc`
      return (await q(db, `select ${select} from ${T} where ${where} order by ${order} limit $${args.length}`, args)).rows.map(out)
    },
    async get(db, id, rule = { all: true }, viewer = null) {
      const w = ruleSql(rule, viewer, 2)
      const { rows } = await q(db, `select ${select} from ${T} where ${K} = $1 and (${w.sql})`, [key(id), ...w.args])
      return rows.length ? out(rows[0]) : null
    },
    async counts(db, rule, viewer) {
      const w = ruleSql(rule, viewer, 1)
      const { rows } = await q(db, `select ${S} as status, count(*) as n from ${T} where (${w.sql}) group by ${S}`, w.args)
      return Object.fromEntries(rows.map((r) => [String(r.status), Number(r.n)]))
    },
    /** Every row's (key, status, people, updated) — the poller compares it with what it saw last time. */
    async snapshot(db) {
      const cols = [`${K} as k`, `${S} as s`, table.assignee ? `${quote(table.assignee)} as a` : 'null as a', table.requester ? `${quote(table.requester)} as r` : 'null as r',
        table.updatedAt ? `${quote(table.updatedAt)} as u` : 'null as u']
      const { rows } = await q(db, `select ${cols.join(', ')} from ${T}`)
      return rows.map((r) => ({ id: String(normal(r.k)), status: r.s === null ? null : String(r.s), assignee: str(r.a), requester: str(r.r), updated: str(normal(r.u)) }))
    },
    /** A person's decision written back: the status (and updated_at, when the table has one). Returns false when the row is gone. */
    async setStatus(db, id, status, { now = new Date(), expect = null } = {}) {
      const args = [status, key(id)]
      let set = `${S} = $1`
      if (table.updatedAt) {
        args.push(table.updatedAtFormat === 'iso' ? now.toISOString() : table.updatedAtFormat === 'epoch_s' ? Math.floor(now.getTime() / 1000) : now.getTime())
        set += `, ${quote(table.updatedAt)} = $${args.length}`
      }
      let where = `${K} = $2`
      if (expect) { args.push(expect); where += ` and ${S} = $${args.length}` }
      return (await q(db, `update ${T} set ${set} where ${where}`, args)).count > 0
    },
  }
}

const str = (v) => (v === null || v === undefined ? null : String(v))
function normal(v) {
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'bigint') return Number(v)
  return v
}
