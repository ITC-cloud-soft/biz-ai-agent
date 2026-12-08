// bridge-grounding-guard — the number check, as a DSH plugin (cordis): it listens to the session events of every conversation
// (what the tools returned and what the employee wrote, in the conversation's recent turns) and installs an answer filter of dsh-im
// (ctx.dshIm.setAnswerFilter) next to the citation guard and the link guard.
//
//   # cordis.patch.yml (the entry is inserted by this package's bundle; configure it here)
//   - id: bridge-grounding-guard
//     config:
//       mode: mark            # mark (default): the answer plus a note · withhold: a fixed sentence instead · off
//       locale: en            # the language of the note: en | ja | zh
//       minNumber: 10         # whole numbers below it are not checked (counts, list positions)
//       withoutTools: check   # check (default): an answer of a turn without any tool result is checked too
//                             # (a figure then has no source at all, unless the employee wrote it) · skip
//
// The check is deterministic (check.js) and sends nothing anywhere. It keeps the recent turns' texts in memory only (ledger.js).
import { makeLogger, onDispose } from '@dsh-bridge/dsh-core'
import { DEFAULT_MIN, applyNumberCheck, todayFigures } from './check.js'
import { createTurnLedger } from './ledger.js'

export const name = 'bridge-grounding-guard'
export const inject = ['dshIm']
export const MODES = Object.freeze(['mark', 'withhold', 'off'])

/** The ledger shared by the listener and the filter of this plugin instance. */
export const ledger = createTurnLedger()

/**
 * The answer filter: ({ sessionId, text }) -> text.
 * onAction({ action, unconfirmed: n, toolResults }) is called for every checked answer (counts only — never the text or the figures).
 */
export function groundingFilter({ ledger: turns = ledger, mode = 'mark', locale = 'en', min = DEFAULT_MIN, withoutTools = 'check', now = () => new Date(), onAction = null } = {}) {
  return ({ sessionId, text } = {}) => {
    if (mode === 'off' || typeof text !== 'string' || !text) return text
    const turn = turns.turn(sessionId)
    // a conversation whose events never reached this plugin cannot be checked: say nothing rather than mark every answer
    if (!turn.known) return text
    if (withoutTools === 'skip' && turn.toolResults === 0) return text
    const out = applyNumberCheck(text, turn.texts, { mode, locale, min, allow: todayFigures(now()) })
    if (onAction) onAction({ action: out.action, unconfirmed: out.verdict.unconfirmed.length, toolResults: turn.toolResults })
    return out.text
  }
}

export function apply(ctx, config = {}) {
  const logger = makeLogger(ctx, name)
  const mode = MODES.includes(config.mode) ? config.mode : 'mark'
  if (config.mode !== undefined && !MODES.includes(config.mode)) logger.warn(`bridge-grounding-guard: unknown mode ${JSON.stringify(config.mode)}; using mark`)
  if (config.enabled === false || mode === 'off') { logger.info('bridge-grounding-guard: off'); return }
  const dshIm = ctx.dshIm
  if (typeof dshIm?.setAnswerFilter !== 'function' || typeof ctx?.on !== 'function') {
    logger.warn('bridge-grounding-guard: ctx.dshIm.setAnswerFilter or ctx.on is missing; answers are sent without the number check')
    return
  }
  const turns = config.ledger ?? ledger
  const off = ctx.on('session/event', (session, event) => {
    try { turns.observe(session?.id, event) } catch (error) { logger.warn('bridge-grounding-guard: event handling failed: %s', error?.name ?? 'error') }
  }, { global: true })
  const min = Number.isInteger(config.minNumber) && config.minNumber >= 0 ? config.minNumber : DEFAULT_MIN
  const handle = dshIm.setAnswerFilter(groundingFilter({
    ledger: turns, mode, locale: config.locale ?? 'en', min, withoutTools: config.withoutTools === 'skip' ? 'skip' : 'check',
    // the log line: what happened and how many figures, never which ones and never the answer
    onAction: ({ action, unconfirmed, toolResults }) => { if (action !== 'none') logger.info(`bridge-grounding-guard: ${action} an answer (${unconfirmed} figure(s) without a source; ${toolResults} tool result(s) in the turn)`) },
  }))
  onDispose(ctx, () => {
    if (typeof off === 'function') off()
    if (typeof handle === 'function') handle()
    else handle?.dispose?.()
  })
  logger.info(`bridge-grounding-guard: number check installed (${mode})`)
}
