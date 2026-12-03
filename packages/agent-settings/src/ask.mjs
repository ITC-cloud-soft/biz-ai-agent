// The settings screen's "ask as yourself" box: the system's own permission-filtered knowledge search (Bridge v1
// GET /bridge/v1/knowledge/search, @dsh-bridge/knowledge), called with the signed-in person's own session. It shows what the AI
// may quote when it acts for this person, nothing more: the search drops the sections their role may not read before ranking.
// No Node APIs here: the web app (web/App.tsx) bundles this file, and the server tests use the same functions.

export const KNOWLEDGE_SEARCH_PATH = '/bridge/v1/knowledge/search'
export const ASK_MAX = 200 // the route keeps the first 200 characters
export const ASK_LIMIT = 5 // the route's maximum
const SNIPPET_MAX = 280

/** The search URL for a question, or null for an empty one. */
export function askUrl(question, limit = ASK_LIMIT) {
  const q = String(question ?? '').trim().slice(0, ASK_MAX)
  if (!q) return null
  const n = Math.min(ASK_LIMIT, Math.max(1, Math.trunc(Number(limit)) || ASK_LIMIT))
  return `${KNOWLEDGE_SEARCH_PATH}?q=${encodeURIComponent(q)}&limit=${n}`
}

export const PREVIEW_PATH = '/api/agent/knowledge/preview'

/** The admin's "compare by role" URL: the same search asked as a role (src/index.mjs), or null for an empty question / no role. */
export function previewUrl(question, role, limit = 3) {
  const q = String(question ?? '').trim().slice(0, ASK_MAX)
  const r = String(role ?? '').trim()
  if (!q || !r) return null
  const n = Math.min(ASK_LIMIT, Math.max(1, Math.trunc(Number(limit)) || 3))
  return `${PREVIEW_PATH}?q=${encodeURIComponent(q)}&role=${encodeURIComponent(r)}&limit=${n}`
}

/** A link the screen may open: a path on this site or an http(s) URL (the sources are screen links), else null. */
const safeLink = (s) => {
  const v = String(s ?? '')
  return /^\/(?![/\\])/.test(v) || /^https?:\/\//i.test(v) ? v : null
}

/**
 * The search's results ({ id, documentId, title, heading, text, score, source: { title, url } }) → the rows the box shows:
 * { id, section: 'title › heading', snippet, link: the section on the business screen }.
 * Anything that is not a result object is dropped; the order (best first) is kept.
 */
export function hitRows(results) {
  if (!Array.isArray(results)) return []
  return results.filter((r) => r && typeof r === 'object' && r.id != null).map((r) => {
    const source = r.source && typeof r.source === 'object' ? r.source : { url: r.source }
    const title = String(r.title ?? r.documentId ?? '').trim()
    const heading = String(r.heading ?? '').trim()
    const text = String(r.text ?? '').replace(/\s+/g, ' ').trim()
    return {
      id: String(r.id),
      section: typeof source.title === 'string' && source.title.trim() ? source.title.trim() : heading && heading !== title ? `${title} › ${heading}` : title,
      snippet: text.length > SNIPPET_MAX ? `${text.slice(0, SNIPPET_MAX - 1).trimEnd()}…` : text,
      link: safeLink(source.url),
    }
  })
}
