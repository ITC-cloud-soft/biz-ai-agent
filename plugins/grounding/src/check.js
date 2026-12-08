// The number check: every figure in an answer must come from what the business system returned (the tool results of this turn and
// the few turns before it — ledger.js) or from what the employee wrote. Pure, deterministic, no model.
//
// What it is for: a model that states a number it was never given — "25 days" when the document says 20, a total it added up
// itself, a date or an ID that is in no tool result. What it is NOT: a check of meaning. It compares number tokens, so a wrong
// sentence built from the right numbers passes; that is the evals' job (@dsh-bridge/agent-evals).
//
// Rules of the comparison (kept simple on purpose, so its verdict can be explained to a person):
//  - a figure = a run of digits, with an optional decimal part, that is not part of a word or an identifier (so "610F9794" or
//    "v2" are not figures); thousands separators are dropped ("1,200" = "1200"), full-width digits count (NFKC)
//  - small whole numbers (< min, default 10) are not checked: they are mostly counts, list positions and "[1]" citations, and a
//    model that counts three rows is not inventing data. The price: a wrong "5" is not caught here
//  - links, "[n]" citations and list markers at the start of a line are ignored
//  - today's year, month and day are always allowed (the model is told the date)

const URL_RE = /https?:\/\/[^\s<>"'）)\]]+/g
const CITATION_RE = /\[\d{1,3}\]/g
const LIST_MARKER_RE = /^[ \t]*\d{1,3}[.)、．][ \t]/gm
const THOUSANDS_RE = /(?<=\d),(?=\d{3}(?!\d))/g
// Latin letters only on both sides: "v2" and "610F" are not figures, but "15天", "10営業日" and "3月31日" are
const NUMBER_RE = /(?<![\p{Script=Latin}\d_.])\d+(?:\.\d+)?(?![\p{Script=Latin}\d_]|\.\d)/gu

export const DEFAULT_MIN = 10

const canonical = (token) => {
  if (!token.includes('.')) return String(Number(token))
  const [int, frac] = token.split('.')
  const f = frac.replace(/0+$/, '')
  return f ? `${Number(int)}.${f}` : String(Number(int))
}
const prepare = (text) => String(text ?? '').normalize('NFKC').replace(URL_RE, ' ').replace(THOUSANDS_RE, '')

/** Every figure of a text, canonical ("007" → "7", "12.50" → "12.5"). Sources are read this way: nothing is skipped. */
export function figuresOf(text) {
  return new Set([...prepare(text).matchAll(NUMBER_RE)].map((m) => canonical(m[0])))
}

/** The figures of an ANSWER that are worth checking: citations and list markers removed, small whole numbers skipped. */
export function checkedFiguresOf(answer, { min = DEFAULT_MIN } = {}) {
  const text = prepare(answer).replace(CITATION_RE, ' ').replace(LIST_MARKER_RE, ' ')
  const out = []
  for (const m of text.matchAll(NUMBER_RE)) {
    const c = canonical(m[0])
    if (!c.includes('.') && Number(c) < min) continue
    if (!out.includes(c)) out.push(c)
  }
  return out
}

/** Today's year, month and day (the model is told the date): [ '2026', '12', '9' ]. */
export const todayFigures = (now = new Date()) => [String(now.getFullYear()), String(now.getMonth() + 1), String(now.getDate())]

/**
 * @param {string} answer
 * @param {string[]} sources    the tool results and the employee's own messages of the recent turns
 * @param {object} [o]          { min, allow: figures always accepted (e.g. todayFigures()) }
 * @returns {{ ok: boolean, checked: string[], unconfirmed: string[] }}
 */
export function checkNumbers(answer, sources, { min = DEFAULT_MIN, allow = [] } = {}) {
  const known = new Set(allow.map((a) => canonical(String(a))))
  for (const s of Array.isArray(sources) ? sources : []) for (const f of figuresOf(s)) known.add(f)
  const checked = checkedFiguresOf(answer, { min })
  const unconfirmed = checked.filter((f) => !known.has(f))
  return { ok: unconfirmed.length === 0, checked, unconfirmed }
}

// ── what the employee sees ─────────────────────────────────────────────────────────────────────────────────────────────
// NOTE_MARKS: the fixed beginning of the note in each language (evals and tests recognise a marked answer by it).
export const NOTE_MARKS = Object.freeze({
  en: 'Note: these figures are not in the data the system returned for this answer',
  ja: '注：次の数値は、この回答のためにシステムが返したデータにありません',
  zh: '注：以下数字不在系统为这次回答返回的数据里',
})
const NOTE_TAILS = Object.freeze({
  en: 'Please check them on the screen before you rely on them.',
  ja: '画面で確認してからお使いください。',
  zh: '使用前请在画面上核对。',
})
export const WITHHELD = Object.freeze({
  en: 'I could not confirm some figures of my answer in the system\'s data, so I am not sending it. Please check the screen, or ask again.',
  ja: '回答の中に、システムのデータで確認できない数値があったため、送信を控えました。画面でご確認いただくか、もう一度お尋ねください。',
  zh: '回答里有些数字无法在系统的数据中确认，所以没有发送。请在画面上查看，或者再问一次。',
})
const localeOf = (locale) => (String(locale ?? '').toLowerCase().startsWith('ja') ? 'ja' : String(locale ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en')

/** The note appended to an answer whose figures could not be confirmed. */
export function noteFor(unconfirmed, locale = 'en') {
  const l = localeOf(locale)
  const sep = l === 'en' ? ', ' : '、'
  const end = l === 'en' ? '. ' : '。'
  return `${NOTE_MARKS[l]}${l === 'en' ? ': ' : '：'}${unconfirmed.slice(0, 12).join(sep)}${end}${NOTE_TAILS[l]}`
}
export const withheldText = (locale = 'en') => WITHHELD[localeOf(locale)]
/** True when a text carries the note (any language) or is the withheld sentence. */
export const isMarked = (text) => Object.values(NOTE_MARKS).some((m) => String(text ?? '').includes(m)) || Object.values(WITHHELD).includes(String(text ?? '').trim())

/**
 * The answer after the check. mode 'mark' (default): the answer plus the note. 'withhold': the fixed sentence instead of the answer.
 * @returns {{ text: string, verdict: { ok, checked, unconfirmed }, action: 'none' | 'marked' | 'withheld' }}
 */
export function applyNumberCheck(answer, sources, { mode = 'mark', locale = 'en', min = DEFAULT_MIN, allow = [] } = {}) {
  const text = String(answer ?? '')
  const verdict = checkNumbers(text, sources, { min, allow })
  if (verdict.ok || mode === 'off') return { text, verdict, action: 'none' }
  if (mode === 'withhold') return { text: withheldText(locale), verdict, action: 'withheld' }
  return { text: `${text.trimEnd()}\n\n${noteFor(verdict.unconfirmed, locale)}`, verdict, action: 'marked' }
}
