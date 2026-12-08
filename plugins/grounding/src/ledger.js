// What the business system returned in the recent turns of each conversation, for the number check: the tool results and the
// employee's own messages. In memory only, a few turns deep, dropped after a while; nothing is persisted and nothing is logged.
// (The same texts are already in DSH's own session log — this is a second, short-lived view of them.)
//
// Why more than the current turn: a follow-up ("and how many are left after that?") is often answered from the tool result of the
// turn before, without calling the tool again. Those figures have a source; marking them would be a false alarm. The AI's OWN
// earlier answers are never a source — a figure it invented once does not become true by being repeated.

export const LEDGER_TTL_MS = 30 * 60_000
export const LEDGER_MAX_SESSIONS = 500
export const LEDGER_MAX_CHARS = 400_000
export const LEDGER_KEEP_TURNS = 6

/** The text of a message's content: a string, or the text parts of a part list. */
export function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n')
}

export function createTurnLedger({ ttlMs = LEDGER_TTL_MS, max = LEDGER_MAX_SESSIONS, maxChars = LEDGER_MAX_CHARS, keepTurns = LEDGER_KEEP_TURNS, now = () => Date.now() } = {}) {
  const map = new Map() // sessionId -> { at, turns: [{ turn, texts: [], chars, toolResults }] } (oldest turn first)
  const chars = (e) => e.turns.reduce((n, t) => n + t.chars, 0)
  const entry = (sessionId, turn) => {
    let e = map.get(sessionId)
    // a conversation that was silent for longer than the TTL starts again: old figures are no longer "what the system just returned"
    if (!e || now() - e.at > ttlMs) e = { at: now(), turns: [] }
    const last = e.turns.at(-1)
    if (!last || (turn !== undefined && turn !== null && last.turn !== turn)) {
      e.turns.push({ turn: turn ?? null, texts: [], chars: 0, toolResults: 0 })
      while (e.turns.length > Math.max(1, keepTurns)) e.turns.shift()
    }
    e.at = now()
    map.delete(sessionId)
    map.set(sessionId, e)
    while (map.size > max) map.delete(map.keys().next().value)
    return e
  }
  const add = (sessionId, turn, text, { tool = false } = {}) => {
    if (!sessionId) return
    const e = entry(sessionId, turn)
    const current = e.turns.at(-1)
    if (tool) current.toolResults += 1
    const t = String(text ?? '')
    if (!t) return
    // room for the newest text: the oldest turns go first, then the text itself is cut
    while (e.turns.length > 1 && chars(e) + t.length > maxChars) e.turns.shift()
    const room = maxChars - chars(e)
    if (room <= 0) return
    current.texts.push(t.slice(0, room))
    current.chars += Math.min(t.length, room)
  }
  return {
    /** A DSH session event (ctx.on('session/event')): turn/start, user/message and tool/result are read; everything else is ignored. */
    observe(sessionId, event) {
      if (!sessionId || !event || typeof event !== 'object') return
      const data = event.data ?? {}
      if (event.type === 'turn/start') entry(sessionId, data.turn)
      else if (event.type === 'user/message') add(sessionId, data.turn, textOf(data.message?.content))
      else if (event.type === 'tool/result') add(sessionId, data.turn, textOf(data.message?.content), { tool: true })
    },
    /**
     * The sources of a conversation: texts = the kept turns' tool results and employee messages (oldest first);
     * toolResults = the tool results of the CURRENT turn only; known = false when the conversation is unknown or too old.
     */
    turn(sessionId) {
      const e = sessionId ? map.get(sessionId) : null
      if (!e) return { texts: [], toolResults: 0, known: false }
      if (now() - e.at > ttlMs) { map.delete(sessionId); return { texts: [], toolResults: 0, known: false } }
      return { texts: e.turns.flatMap((t) => t.texts), toolResults: e.turns.at(-1)?.toolResults ?? 0, known: true }
    },
    forget: (sessionId) => map.delete(sessionId),
    size: () => map.size,
  }
}
