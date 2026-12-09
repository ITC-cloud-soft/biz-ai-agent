// The model gateway: the model router behind an OpenAI-compatible endpoint, for the AI plane (DSH).
//
//   POST <mount>/v1/chat/completions      Authorization: Bearer <AGENT_MODEL_GATEWAY_TOKEN>
//
// DSH knows this one provider; which model answers (primary or backup) is decided here, and only this side holds the providers'
// keys. The gateway token is its own secret: it is not the Bridge service token and opens nothing else. Without the token in the
// environment the endpoint does not exist (404). Requests and answers pass through and are never stored or logged.
import { timingSafeEqual } from 'node:crypto'

export const GATEWAY_TOKEN_ENV = 'AGENT_MODEL_GATEWAY_TOKEN'
export const GATEWAY_PATH = '/agent-gateway/v1'
export const GATEWAY_MAX_BODY_BYTES = 32 * 1024 * 1024
const MIN_TOKEN = 32

/** The gateway token from the environment, or null (unset or too short to be a secret). */
export function gatewayTokenFrom(env = process.env) {
  const t = env?.[GATEWAY_TOKEN_ENV]
  return typeof t === 'string' && t.length >= MIN_TOKEN ? t : null
}

const same = (a, b) => {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}

/**
 * handler({ req, res, body }) for POST <mount>/v1/chat/completions (a server-kit route with the PUBLIC policy: the gate does not
 * know this token, the handler checks it). Always answers itself and returns null.
 */
export function createModelGatewayHandler({ router, token, allow = () => true }) {
  return async function handle({ req, res, body }) {
    const expected = token()
    if (!expected) { json(res, 404, { error: { message: 'not found', type: 'invalid_request_error', code: 'not_found' } }); return null }
    const given = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? ''
    if (!same(given, expected)) { json(res, 401, { error: { message: 'invalid gateway token', type: 'invalid_request_error', code: 'invalid_api_key' } }); return null }
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) { json(res, 400, { error: { message: 'messages is required', type: 'invalid_request_error', code: 'invalid_request' } }); return null }
    // the administrator's limit on the base model (requests in the last 24 hours): refused before anything is sent or billed
    if (!allow()) { json(res, 429, { error: { message: 'The model has reached its limit for now.', type: 'rate_limit_error', code: 'daily_limit' } }, { 'retry-after': '3600' }); return null }
    const ac = new AbortController()
    const onClose = () => { if (!res.writableEnded) ac.abort(new Error('client closed')) }
    res.on('close', onClose)
    try {
      const out = await router.request(body, { signal: ac.signal })
      if (out.aborted) { res.destroy(); return null }
      const slot = out.target ? { 'x-agent-model': out.target } : {}
      if (!out.stream) {
        res.writeHead(out.status, { 'content-type': out.contentType || 'application/json', 'cache-control': 'no-store', ...slot, ...(out.retryAfter !== undefined ? { 'retry-after': String(out.retryAfter) } : {}) })
        res.end(out.text ?? '')
        return null
      }
      res.writeHead(out.status, { 'content-type': out.contentType || 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no', ...slot })
      const reader = out.stream.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!res.write(value)) await new Promise((r) => { res.once('drain', r); res.once('close', r) })
          if (ac.signal.aborted) { await reader.cancel().catch(() => {}); break }
        }
        res.end()
      } catch {
        res.destroy() // a stream that broke half-way: the caller must see a broken response, not a short complete one
      }
      return null
    } finally {
      res.off('close', onClose)
    }
  }
}
