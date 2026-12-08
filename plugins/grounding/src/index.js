// bridge-grounding — the number check for an AI employee's answers (see README.md).
export { DEFAULT_MIN, NOTE_MARKS, WITHHELD, applyNumberCheck, checkNumbers, checkedFiguresOf, figuresOf, isMarked, noteFor, todayFigures, withheldText } from './check.js'
export { createTurnLedger, textOf } from './ledger.js'
export { GROUNDING_RULES_EN, GROUNDING_RULES_JA, GROUNDING_RULES_ZH, feedbackRules, groundingRules } from './rules.js'
export { MODES, groundingFilter, ledger, name } from './guard.js'
