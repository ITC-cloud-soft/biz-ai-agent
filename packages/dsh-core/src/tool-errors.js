// tool-errors.js — what a person may hear when a business tool fails, and the net that keeps raw errors out of IM answers.
//
// The model repeats what a tool returns. A failed business tool therefore returns ONE plain sentence in the business system's
// language (「この方の権限では、この情報は見られません。」), never the technical error (`GET /api/… failed with HTTP 403
// (delegation_not_permitted)`, application ids, trace ids). The technical detail goes to the log (guardTool → toolFailure).
//
//  - classifyToolError(error)   → 'forbidden' | 'other_app' | 'unlinked' | 'no_sender' | 'group' | 'not_found' | 'invalid'
//                                  | 'busy' | 'unavailable' | 'failed' | null (the tool's own message about its arguments: kept,
//                                  so the model can correct its call)
//  - toolFailure(tool, error, …) → the Error the model sees (message = the sentence; status / code / kind / detail kept as fields)
//  - scrubRawErrors(text, …)    → the answer filter's net (bridge-identity): an answer that still quotes a raw error
//                                  (`Error: <tool>: …`, `HTTP 403`, `(delegation_not_permitted)`, `not allowed — …`, trace ids)
//                                  loses that part before it reaches the person; DSH's `Error:` label before a plain
//                                  sentence is dropped and the sentence kept.
// Pure except for the logger call in toolFailure.

import { groupChatGuide } from './outbound.js'
import { frameLocale } from './messages.js'

export const TOOL_ERROR_KINDS = Object.freeze(['forbidden', 'other_app', 'unlinked', 'no_sender', 'group', 'not_found', 'invalid', 'busy', 'unavailable', 'failed'])

/** The sentences, per language. forbidden has a read and a propose form. group is the group-chat guide (outbound.js). */
export const TOOL_ERROR_MESSAGES = Object.freeze({
  ja: Object.freeze({
    forbidden: 'この方の権限では、この情報は見られません。',
    forbiddenPropose: 'この方の権限では、この提案はできません。',
    other_app: 'この会話では、その業務システムの情報は扱えません。',
    unlinked: '業務システムとの連携がまだのため、お調べできません。業務 Web で SNS の連携をしてから、もう一度お尋ねください。',
    no_sender: 'この会話からは業務システムの情報を扱えません。連携済みの SNS か業務 Web からお尋ねください。',
    not_found: '該当する情報が見つかりませんでした。',
    invalid: 'その内容では業務システムが受け付けませんでした。内容を確かめて、もう一度お試しください。',
    busy: '業務システムが混み合っています。少し時間をおいて、もう一度お試しください。',
    unavailable: '業務システムにつながらないため、いまはお調べできません。少し時間をおいて、もう一度お試しください。',
    failed: '業務システムで処理できませんでした。続くときは管理者にお知らせください。',
  }),
  en: Object.freeze({
    forbidden: 'This person is not allowed to see this information.',
    forbiddenPropose: 'This person is not allowed to make this proposal.',
    other_app: 'That business system cannot be used in this conversation.',
    unlinked: 'Your chat account is not linked to the business system yet, so this cannot be looked up. Please link it in the business web app and ask again.',
    no_sender: 'Business information is not available from this conversation. Please ask from a linked chat account or use the business web app.',
    not_found: 'Nothing matching was found.',
    invalid: 'The business system did not accept this. Please check the details and try again.',
    busy: 'The business system is busy. Please try again in a little while.',
    unavailable: 'The business system cannot be reached right now. Please try again in a little while.',
    failed: 'The business system could not process this. If it keeps happening, please tell your administrator.',
  }),
  zh: Object.freeze({
    forbidden: '以此人的权限，无法查看这些信息。',
    forbiddenPropose: '以此人的权限，无法提出这项提议。',
    other_app: '在此对话中无法使用该业务系统的信息。',
    unlinked: '您的聊天账号尚未与业务系统关联，因此无法查询。请在业务系统网页中完成关联后再询问。',
    no_sender: '此对话无法使用业务系统的信息。请通过已关联的聊天账号或业务系统网页询问。',
    not_found: '没有找到相应的信息。',
    invalid: '业务系统未受理此内容。请确认后再试。',
    busy: '业务系统繁忙，请稍后再试。',
    unavailable: '目前无法连接业务系统，请稍后再试。',
    failed: '业务系统未能处理此请求。如果持续出现，请联系管理员。',
  }),
})

const API_KINDS = new Set(['http', 'unreachable', 'invalid_body', 'protocol', 'request', 'reported'])

/** The error itself or the first error in its cause chain that carries a business API result (status / kind). */
function apiErrorOf(error) {
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 5; e = e.cause, depth++) {
    if (API_KINDS.has(e.kind) || Number.isInteger(e.status)) return e
  }
  return null
}

/** The first non-empty value of `key` along the cause chain. */
function inChain(error, key) {
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 5; e = e.cause, depth++) {
    if (e[key] !== undefined && e[key] !== null && e[key] !== '') return e[key]
  }
  return undefined
}

/**
 * The kind of a tool failure (see the header), or null for a message the tool wrote about its own arguments.
 * The delegation gate tags its refusals with `denial` (tools-sdk.js); business API errors carry status / kind.
 */
export function classifyToolError(error) {
  if (!error || typeof error !== 'object') return 'failed'
  if (TOOL_ERROR_KINDS.includes(error.denial)) return error.denial
  const api = apiErrorOf(error)
  if (!api) return null
  const status = Number.isInteger(api.status) ? api.status : 0
  if (api.kind === 'unreachable' || api.kind === 'protocol' || api.kind === 'invalid_body') return 'unavailable'
  if (api.kind === 'request' || api.kind === 'reported') return 'failed'
  if (status === 401 || status === 403) return 'forbidden'
  if (status === 404 || status === 410) return 'not_found'
  if (status === 400 || status === 409 || status === 412 || status === 422) return 'invalid'
  if (status === 429) return 'busy'
  if (status === 0 || status >= 500) return 'unavailable'
  return 'failed'
}

/** The sentence for a kind. `hint`: a deployment's own guidance for unlinked / no_sender (denyHints), added when given. */
export function toolErrorSentence(kind, { locale, access = 'read', hint } = {}) {
  const lang = frameLocale(locale)
  const t = TOOL_ERROR_MESSAGES[lang]
  if (kind === 'group') return groupChatGuide(lang)
  const base = kind === 'forbidden' && access === 'propose' ? t.forbiddenPropose : t[kind] ?? t.failed
  return hint ? `${base}${lang === 'en' ? ' ' : ''}${hint}` : base
}

// the query string can carry what the person asked for (a name, …): kept out of the log line
const withoutQuery = (text) => String(text).replace(/(\/[^\s?()]*)\?[^\s()]*/g, '$1?…')

/**
 * The error a failed tool gives the model: its message is the plain sentence; the technical message is logged and kept as
 * `detail` (with status / code / kind / applicationId / denial, and the original as `cause`). A null kind (the tool's own
 * message about its arguments) returns the error unchanged.
 * @param {string} tool
 * @param {unknown} error
 * @param {{ locale?: string, access?: 'read'|'propose'|'open', logger?: object }} [opts]
 */
export function toolFailure(tool, error, { locale, access = 'read', logger } = {}) {
  if (error?.toolFailure) return error // already translated (a nested guarded call)
  const kind = classifyToolError(error)
  if (kind === null) return error
  const detail = error instanceof Error ? error.message : String(error)
  const api = apiErrorOf(error)
  const hint = typeof error?.hint === 'string' && error.hint.trim() ? error.hint.trim() : ''
  const out = new Error(toolErrorSentence(kind, { locale, access, hint }), { cause: error })
  Object.assign(out, {
    toolFailure: kind,
    detail,
    status: inChain(error, 'status') ?? api?.status,
    code: inChain(error, 'code') ?? api?.code,
    kind: inChain(error, 'kind') ?? api?.kind,
    applicationId: inChain(error, 'applicationId'),
    ...(error?.denial ? { denial: error.denial } : {}),
  })
  const expected = Boolean(error?.denial) || kind === 'forbidden' || kind === 'not_found' || kind === 'invalid'
  const line = ['bridge-tools: %s failed (%s; told the person: %s): %s', tool, kind, out.message, withoutQuery(detail)]
  try {
    if (expected) (logger?.info ?? logger?.warn)?.(...line)
    else (logger?.warn ?? logger?.info)?.(...line)
  } catch { /* a logger never breaks the answer */ }
  return out
}

// ── the answer filter's net ─────────────────────────────────────────────────────────────────────────────────────────

// what only a raw error looks like (never ordinary business text)
const RAW_MARKERS = [
  /\b[A-Za-z]*Error: [a-z][a-z0-9_]{1,63}: /, //            Error: facility_list_overdue: …   (DSH's tool error prefix)
  /\bHTTP [1-5]\d\d\b/, //                                    HTTP 403
  /\bfailed with HTTP\b/,
  /\bnot allowed — /, //                                      the delegation gate's refusal
  /\((?:[a-z][a-z0-9]*_)+[a-z0-9]+\)/, //                    (delegation_not_permitted)
  /\b(?:trace|request|error|correlation)[ _-]?id\s*[:=]\s*\S+/i, // traceId: 4bf92f…
  /\b(?:BridgeHttpError|BridgeApiError|BridgeUnreachableError|BridgeProtocolError|ECONNREFUSED|ETIMEDOUT)\b/,
]
const hasRawError = (text) => RAW_MARKERS.some((re) => re.test(text))
// DSH shows a thrown tool error to the model as `Error: <message>`; before a plain sentence (toolFailure) only the label goes
const ERROR_LABEL = /(^|[\s（(「『])[A-Za-z]*Error: (?![a-z][a-z0-9_]{1,63}: )/g

// a parenthetical (full-width or ASCII, one level of nesting) that may hold the quoted error
const PARENS = /（[^（）]*(?:（[^（）]*）[^（）]*)*）|\((?:[^()]|\([^()]*\))*\)/g
const ONLY_PUNCT = /^[\s:：、。,.!?！？\-—–・"'「」『』（）()[\]]*$/

/**
 * Remove raw errors an answer still quotes. A parenthetical that holds one is dropped; a line that holds one keeps the
 * person's text before it and loses the rest (a line, or an answer, left empty becomes the plain `failed` sentence).
 * Text without raw errors is returned unchanged.
 * @returns {{ text: string, removed: string[] }}
 */
export function scrubRawErrors(text, { locale } = {}) {
  if (typeof text !== 'string' || !text) return { text, removed: [] }
  const removed = []
  const unlabelled = text.replace(ERROR_LABEL, (label, lead) => { removed.push(label.slice(lead.length)); return lead })
  if (!hasRawError(unlabelled)) return { text: removed.length ? unlabelled : text, removed }
  const fallback = toolErrorSentence('failed', { locale })
  const lines = unlabelled.split('\n').map((line) => {
    if (!hasRawError(line)) return line
    let out = line.replace(PARENS, (group) => {
      if (!hasRawError(group)) return group
      removed.push(group)
      return ''
    })
    if (hasRawError(out)) {
      const cut = Math.min(...RAW_MARKERS.map((re) => out.search(re)).filter((i) => i >= 0))
      const from = Math.max(0, out.slice(0, cut).search(/\S*$/)) // the start of the token the marker is in
      removed.push(out.slice(from))
      out = out.slice(0, from).replace(/[\s:：、,(（「『\-—]+$/, '')
    }
    return ONLY_PUNCT.test(out) ? fallback : out
  })
  const out = lines.join('\n')
  return { text: ONLY_PUNCT.test(out) ? fallback : out, removed }
}
