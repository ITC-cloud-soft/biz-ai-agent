// A Feishu / Lark Bitable (多维表格) as the table, through its open API: the app's tenant access token (app id + secret
// from the environment), records/search for the rows, records/{record_id} to read and update one. The record id
// (rec…) is the key; field names are the columns; a person field stands for its first person's open_id (use that as
// the people's `ref`). The Bridge state stays in the configured database (a SQLite file by default).
//
// Bitable has no conditional update: a decision reads the row, checks it still waits, then writes (a person editing the
// same row in the same second can race it; the poller then shows the latest status as its own event).
import { rowMatches } from '../access.mjs'

const PAGE = 500
const MAX_PAGES = 200 // 100,000 rows

export class BitableError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message)
    this.name = 'BitableError'
    this.status = status
    this.code = code
  }
}

/** A field value as one comparable scalar (text segments joined, a person / link → its id or text, options joined). */
export function fieldValue(v) {
  if (v === null || v === undefined) return null
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  if (Array.isArray(v)) {
    if (!v.length) return null
    if (v.every((x) => typeof x === 'string')) return v.join(',')
    if (v[0] && typeof v[0] === 'object' && 'id' in v[0] && !('text' in v[0])) return v[0].id ?? null // person / group / linked record
    if (v.every((x) => x && typeof x === 'object' && 'text' in x)) return v.map((x) => x.text).join('')
    return null
  }
  if (typeof v === 'object') {
    if ('text' in v) return v.text ?? null // url field { text, link }
    if ('value' in v) return fieldValue(v.value) // formula / lookup { type, value }
  }
  return null
}

export function createBitableSource(config, { fetch: fetchFn = globalThis.fetch, now = () => new Date() } = {}) {
  const { bitable, table, read } = config
  const people = [table.assignee, table.requester].filter(Boolean)
  const ruleCols = Object.values(config.access).flatMap((r) => r.any?.flat().map((c) => c.column) ?? [])
  const cols = [...new Set([...read.columns, ...people, ...ruleCols, table.status])]
  const base = `${bitable.baseUrl}/open-apis/bitable/v1/apps/${encodeURIComponent(bitable.appToken)}/tables/${encodeURIComponent(bitable.tableId)}`
  let token = null

  async function tenantToken() {
    if (token && token.until > now().getTime()) return token.value
    const res = await fetchFn(`${bitable.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ app_id: bitable.appId, app_secret: bitable.appSecret }),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok || body?.code !== 0 || !body.tenant_access_token) throw new BitableError(`bitable: tenant access token refused (HTTP ${res.status}, code ${body?.code ?? '-'})`, { status: res.status, code: body?.code ?? null })
    token = { value: body.tenant_access_token, until: now().getTime() + Math.max(60, Number(body.expire ?? 7200) - 300) * 1000 }
    return token.value
  }

  async function call(method, path, { query = {}, body } = {}, retried = false) {
    const url = new URL(`${base}${path}`)
    for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined) url.searchParams.set(k, String(v))
    const res = await fetchFn(url, {
      method,
      headers: { authorization: `Bearer ${await tenantToken()}`, ...(body !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const out = await res.json().catch(() => null)
    // an expired / revoked token: fetch a new one once; too many requests: wait a second, once
    if (!retried && (res.status === 401 || [99991663, 99991664, 99991668].includes(out?.code))) { token = null; return call(method, path, { query, body }, true) }
    if (!retried && (res.status === 429 || out?.code === 1254290)) { await new Promise((r) => setTimeout(r, 1000)); return call(method, path, { query, body }, true) }
    if (res.status === 404 || [1254043, 1254040].includes(out?.code)) return null // RecordIdNotFound / not found
    if (!res.ok || out?.code !== 0) throw new BitableError(`bitable: ${method} ${path.split('?')[0]} failed (HTTP ${res.status}, code ${out?.code ?? '-'})`, { status: res.status, code: out?.code ?? null })
    return out.data ?? {}
  }

  const rowOf = (rec) => {
    const row = { [table.primaryKey]: rec.record_id }
    for (const c of cols) if (c !== table.primaryKey) row[c] = fieldValue(rec.fields?.[c])
    row.__updated = rec.last_modified_time ?? null
    return row
  }
  const strip = (row) => { const { __updated, ...rest } = row; return rest }

  async function all() {
    const rows = []
    let pageToken = null
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const data = await call('POST', '/records/search', { query: { page_size: PAGE, page_token: pageToken }, body: { automatic_fields: true, ...(bitable.viewId ? { view_id: bitable.viewId } : {}) } })
      for (const rec of data?.items ?? []) rows.push(rowOf(rec))
      if (!data?.has_more || !data.page_token) break
      pageToken = data.page_token
    }
    return rows
  }

  return {
    kind: 'bitable',
    validKey: (v) => typeof v === 'string' && /^rec[A-Za-z0-9]{1,60}$/.test(v),
    async list(_db, rule, viewer, { status = null, limit = 50 } = {}) {
      const rows = (await all()).filter((r) => rowMatches(rule, r, viewer?.ref) && (!status || String(r[table.status]) === status))
      rows.sort((a, b) => Number(b.__updated ?? 0) - Number(a.__updated ?? 0))
      return rows.slice(0, limit).map(strip)
    },
    async get(_db, id, rule = { all: true }, viewer = null) {
      if (!this.validKey(id)) return null
      const data = await call('GET', `/records/${encodeURIComponent(id)}`, { query: { automatic_fields: true } })
      const row = data?.record ? rowOf(data.record) : null
      return row && rowMatches(rule, row, viewer?.ref) ? strip(row) : null
    },
    async counts(_db, rule, viewer) {
      const out = {}
      for (const r of await all()) if (rowMatches(rule, r, viewer?.ref)) out[String(r[table.status])] = (out[String(r[table.status])] ?? 0) + 1
      return out
    },
    async snapshot() {
      return (await all()).map((r) => ({
        id: String(r[table.primaryKey]),
        status: r[table.status] === null || r[table.status] === undefined ? null : String(r[table.status]),
        assignee: table.assignee && r[table.assignee] !== null && r[table.assignee] !== undefined ? String(r[table.assignee]) : null,
        requester: table.requester && r[table.requester] !== null && r[table.requester] !== undefined ? String(r[table.requester]) : null,
        updated: r.__updated === null ? null : String(r.__updated),
      }))
    },
    async setStatus(_db, id, status, { expect = null } = {}) {
      if (!this.validKey(id)) return false
      if (expect) {
        const cur = await this.get(null, id)
        if (!cur || String(cur[table.status]) !== expect) return false
      }
      const data = await call('PUT', `/records/${encodeURIComponent(id)}`, { body: { fields: { [table.status]: status } } })
      return Boolean(data?.record)
    },
  }
}
