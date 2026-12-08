// Answer feedback: an employee says an answer was wrong → the AI proposes a feedback record (a proposal, like every write the AI
// may make: it changes no business data) → administrators look at it on the Evals page and turn it into an eval case draft.
//
// What is kept: the reason (a fixed code), the tools the AI called in that answer, the sources it cited, the language, and the
// employee's ROLE (not their name, and not the question or the answer: no free text at all — whether to keep a masked question
// is an owner's decision that has not been taken). The framework stores who proposed it (forUserId), as for every proposal.
import { fail, strictKeys } from '@dsh-bridge/server-kit'

export const FEEDBACK_REASONS = Object.freeze(['wrong_fact', 'wrong_source', 'not_found', 'unclear', 'other'])
export const FEEDBACK_LANGS = Object.freeze(['en', 'ja', 'zh'])
const TOOL_RE = /^[a-z][a-z0-9_]{0,63}$/
const SOURCE_RE = /^(?:https?:\/\/[^\s/?#]+)?\/(?!\/)[^\s]{0,300}$/
export const MAX_TOOLS = 10
export const MAX_SOURCES = 5

const split = (v, re) => String(v ?? '').split(re).map((x) => x.trim()).filter(Boolean)

/** A feedback payload (the AI's flat arguments) as lists, or throws a 400 the AI can read. */
export function parseFeedback(p) {
  strictKeys(p, ['reason', 'tools', 'sources', 'lang'], 'invalid_payload')
  if (!FEEDBACK_REASONS.includes(p.reason)) fail(400, 'invalid_payload', `reason: ${FEEDBACK_REASONS.join(' | ')}`)
  if (p.lang !== undefined && !FEEDBACK_LANGS.includes(p.lang)) fail(400, 'invalid_payload', `lang: ${FEEDBACK_LANGS.join(' | ')}`)
  for (const k of ['tools', 'sources']) if (p[k] !== undefined && (typeof p[k] !== 'string' || p[k].length > 600)) fail(400, 'invalid_payload', `${k}: a string`)
  const tools = split(p.tools, /[\s,]+/)
  const sources = split(p.sources, /\s+/)
  if (tools.length > MAX_TOOLS || tools.some((t) => !TOOL_RE.test(t))) fail(400, 'invalid_payload', `tools: up to ${MAX_TOOLS} tool names, comma separated`)
  if (sources.length > MAX_SOURCES || sources.some((s) => !SOURCE_RE.test(s))) fail(400, 'invalid_payload', `sources: up to ${MAX_SOURCES} screen paths or URLs of this system, space separated`)
  return { reason: p.reason, tools: [...new Set(tools)], sources: [...new Set(sources)], lang: p.lang ?? null }
}

/**
 * The proposal kind to add to the system's hooks.proposalKinds (its name comes from the manifest tool: <ns>_propose_answer_feedback
 * → <ns>_answer_feedback). roles: who may give feedback (every role whose employees talk to the AI).
 */
export function feedbackProposalKind({ roles }) {
  if (!Array.isArray(roles) || !roles.length) throw new TypeError('feedbackProposalKind: roles are required')
  return {
    roles: [...roles],
    async validate(p) { parseFeedback(p) },
    // accepting = an administrator confirmed it; it changes no business data (the eval case is written by people, from the draft)
    async apply() {},
  }
}

/** A source as the agent evals cite it: '/handbook/<doc>#<anchor>' → '<doc>#<anchor>' (other URLs as they are). */
export const citeOf = (source, linkPrefix = '/handbook/') => {
  let path = source
  try { path = new URL(source, 'http://x').pathname + new URL(source, 'http://x').hash } catch { /* as it is */ }
  return path.startsWith(linkPrefix) ? path.slice(linkPrefix.length) : source
}

/**
 * The draft of an answer-eval case (packages/agent-evals) from a confirmed feedback. The question is left for a person to write
 * with FICTIONAL data: the feedback never contains the employee's words.
 */
export function evalCaseDraft(item, { linkPrefix = '/handbook/' } = {}) {
  const cites = item.sources.map((s) => citeOf(s, linkPrefix))
  return {
    id: `fb-${String(item.id).slice(0, 8)}`,
    kind: 'answers',
    lang: item.lang ?? 'en',
    asker: item.role ?? 'staff',
    q: 'TODO: the question, rewritten with fictional data',
    note: `from answer feedback ${item.id} (${item.reason}); the employee's own words are not kept — confirm the expected source with the document owner`,
    ...(item.tools.length ? { tools: { expect: item.tools } } : {}),
    answer: { ...(cites.length ? { citeAny: cites } : {}), match: ['TODO: the fact a correct answer states'] },
  }
}
