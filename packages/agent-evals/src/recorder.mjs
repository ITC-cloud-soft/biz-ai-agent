// The model recorder: an OpenAI-compatible proxy between DSH and the model under test (a real provider or a mock), for evals.
//
//   const rec = await startModelRecorder({ port, upstream: 'https://provider.example/v1' })
//   DSH's provider baseURL = rec.url      (the Authorization header DSH sends goes on to the upstream unchanged)
//   rec.records  = [{ at, status, stream, userText, toolResults, toolNames, text, toolCalls: [{ name, arguments }] }]
//
// It is how an eval sees WHICH TOOL a real model called and what the tools handed back, without asking DSH or the model: the
// request carries the tool results of the turn so far, the answer carries the tool calls (JSON or an SSE stream, both are read).
//
// For evals only — it keeps what passes through in memory, so it must only ever see fictional data. It is not part of a running
// system (the product's model gateway records numbers and codes, never content).
import http from 'node:http'

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('') : '')

/** The current turn of a chat request: the user's words and the tool results after the last final assistant answer. */
export function tailOf(messages = []) {
  let start = 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m?.role === 'assistant' && !(Array.isArray(m.tool_calls) && m.tool_calls.length > 0)) { start = i + 1; break }
  }
  const turn = messages.slice(start)
  return {
    userText: turn.filter((m) => m?.role === 'user').map((m) => textOf(m.content)).join('\n'),
    toolResults: turn.filter((m) => m?.role === 'tool').map((m) => textOf(m.content)),
  }
}

const parseArgs = (s) => { try { return s ? JSON.parse(s) : {} } catch { return { _unparsed: String(s).slice(0, 500) } } }

/** An SSE chat-completions stream → { text, toolCalls: [{ name, arguments }] } (deltas joined; tool calls by index). */
export function assembleSse(raw) {
  let text = ''
  const calls = new Map()
  for (const line of String(raw).split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    let chunk
    try { chunk = JSON.parse(data) } catch { continue }
    const delta = chunk?.choices?.[0]?.delta
    if (!delta) continue
    if (typeof delta.content === 'string') text += delta.content
    for (const tc of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const i = tc.index ?? 0
      const cur = calls.get(i) ?? { name: '', args: '' }
      if (tc.function?.name) cur.name += tc.function.name
      if (typeof tc.function?.arguments === 'string') cur.args += tc.function.arguments
      calls.set(i, cur)
    }
  }
  return { text, toolCalls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => ({ name: c.name, arguments: parseArgs(c.args) })) }
}

const fromJson = (raw) => {
  let m = null
  try { m = JSON.parse(raw)?.choices?.[0]?.message ?? null } catch { m = null }
  return { text: textOf(m?.content), toolCalls: (Array.isArray(m?.tool_calls) ? m.tool_calls : []).map((tc) => ({ name: tc?.function?.name ?? '', arguments: parseArgs(tc?.function?.arguments) })) }
}

/**
 * @param {object} o
 * @param {string} o.upstream            the model's base URL (…/v1): the request path after /v1 is appended to it
 * @param {number} [o.port]              0 = any free port
 * @param {object} [o.headers]           extra headers for the upstream (e.g. { 'api-key': … } for an Azure deployment)
 * @returns {Promise<{ url, port, records, close }>}
 */
export async function startModelRecorder({ upstream, port = 0, host = '127.0.0.1', headers = {}, fetch: fetchImpl = globalThis.fetch } = {}) {
  if (!upstream) throw new TypeError('startModelRecorder: upstream is required')
  const base = String(upstream).replace(/\/+$/, '')
  const records = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', async () => {
      const raw = Buffer.concat(chunks)
      const path = String(req.url ?? '').replace(/^\/v1(?=\/|$)/, '')
      let body = null
      try { body = raw.length ? JSON.parse(raw.toString('utf8')) : null } catch { body = null }
      const chat = req.method === 'POST' && /\/chat\/completions(\?|$)/.test(path)
      const record = chat ? { at: Date.now(), status: 0, stream: body?.stream === true, toolNames: (body?.tools ?? []).map((t) => t?.function?.name ?? t?.name).filter(Boolean), ...tailOf(body?.messages), text: '', toolCalls: [] } : null
      try {
        const up = await fetchImpl(`${base}${path}`, {
          method: req.method,
          headers: { ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}), ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}), ...headers },
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
        })
        res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-cache' })
        const parts = []
        if (up.body) for await (const c of up.body) { parts.push(Buffer.from(c)); res.write(c) }
        res.end()
        if (record) {
          const text = Buffer.concat(parts).toString('utf8')
          Object.assign(record, { status: up.status }, up.ok ? (record.stream ? assembleSse(text) : fromJson(text)) : {})
        }
      } catch {
        if (record) record.status = 502
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
        res.end('{"error":{"message":"recorder: the model could not be reached"}}')
      }
      if (record) records.push(record)
    })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) })
  const actual = server.address().port
  return {
    url: `http://${host}:${actual}/v1`, port: actual, records,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()) }),
  }
}
