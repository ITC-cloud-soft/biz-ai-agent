// A fake of the four Feishu / Lark open-API calls table-bridge makes, shaped as the public API documentation describes them:
//   POST /open-apis/auth/v3/tenant_access_token/internal                           { app_id, app_secret } -> { code, tenant_access_token, expire }
//   POST /open-apis/bitable/v1/apps/:app/tables/:table/records/search?page_size&page_token   -> { code, data: { items, has_more, page_token, total } }
//   GET  /open-apis/bitable/v1/apps/:app/tables/:table/records/:record_id          -> { code, data: { record } }
//   PUT  /open-apis/bitable/v1/apps/:app/tables/:table/records/:record_id          { fields } -> { code, data: { record } }
// Text fields come back as text segments in search results and as plain strings from a single read; a person field as
// [{ id: open_id, name }]. It is NOT the real service: what it proves is that table-bridge speaks these shapes.
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'

export async function startFakeFeishu({ appId = 'cli_fake', appSecret = 'fake-secret-000000', appToken = 'bascnFAKE', tableId = 'tblFAKE', pageCap = 3, textFields = [], personFields = [] } = {}) {
  const records = new Map()
  const tokens = new Set()
  const calls = []
  let clock = Date.now()
  const tick = () => { clock += 1000; return clock }

  const segments = (v) => (typeof v === 'string' ? [{ text: v, type: 'text' }] : v)
  const shape = (rec, mode) => {
    const fields = {}
    for (const [k, v] of Object.entries(rec.fields)) {
      if (v === null || v === undefined) continue
      fields[k] = mode === 'search' && textFields.includes(k) ? segments(v) : v
    }
    return { record_id: rec.id, id: rec.id, fields, created_time: rec.created, last_modified_time: rec.modified }
  }
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)) }

  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : null
    const url = new URL(req.url, 'http://fake')
    calls.push(`${req.method} ${url.pathname}`)
    if (req.method === 'POST' && url.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
      if (body?.app_id !== appId || body?.app_secret !== appSecret) return send(res, 200, { code: 10014, msg: 'app secret invalid' })
      const t = `t-${randomBytes(8).toString('hex')}`
      tokens.add(t)
      return send(res, 200, { code: 0, msg: 'ok', tenant_access_token: t, expire: 7200 })
    }
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
    if (!auth || !tokens.has(auth)) return send(res, 400, { code: 99991663, msg: 'Invalid access token for authorization' })
    const prefix = `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records`
    if (!url.pathname.startsWith(prefix)) return send(res, 404, { code: 1254040, msg: 'NOTEXIST' })
    const rest = url.pathname.slice(prefix.length)
    if (req.method === 'POST' && rest === '/search') {
      const size = Math.min(Number(url.searchParams.get('page_size') ?? 20), pageCap)
      const start = Number(url.searchParams.get('page_token') ?? 0)
      const all = [...records.values()]
      const items = all.slice(start, start + size).map((r) => shape(r, 'search'))
      const more = start + size < all.length
      return send(res, 200, { code: 0, msg: 'success', data: { items, has_more: more, page_token: more ? String(start + size) : undefined, total: all.length } })
    }
    const m = /^\/(rec[A-Za-z0-9]+)$/.exec(rest)
    if (!m) return send(res, 404, { code: 1254040, msg: 'NOTEXIST' })
    const rec = records.get(m[1])
    if (!rec) return send(res, 200, { code: 1254043, msg: 'RecordIdNotFound' })
    if (req.method === 'GET') return send(res, 200, { code: 0, msg: 'success', data: { record: shape(rec, 'get') } })
    if (req.method === 'PUT') {
      Object.assign(rec.fields, body?.fields ?? {})
      rec.modified = tick()
      return send(res, 200, { code: 0, msg: 'success', data: { record: shape(rec, 'get') } })
    }
    return send(res, 405, { code: 1254000, msg: 'method' })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`

  return {
    base, appId, appSecret, appToken, tableId, calls, records,
    /** "Your team" adds a row in the Bitable (people fields as [{ id: open_id, name }]). */
    insert(fields) {
      const id = `rec${randomBytes(12).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 10)}` // letters and digits, like the real ones
      const f = { ...fields }
      for (const p of personFields) if (typeof f[p] === 'string') f[p] = [{ id: f[p], name: `Person ${f[p].slice(-4)}` }]
      records.set(id, { id, fields: f, created: tick(), modified: clock })
      return id
    },
    update(id, fields) { const rec = records.get(id); Object.assign(rec.fields, fields); rec.modified = tick() },
    get: (id) => records.get(id) ?? null,
    revokeTokens: () => tokens.clear(),
    stop: () => new Promise((r) => server.close(r)),
  }
}
