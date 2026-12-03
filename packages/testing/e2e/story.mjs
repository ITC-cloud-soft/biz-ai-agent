// The conversation of an e2e run as a readable chat transcript (`pnpm demo`, or `pnpm run e2e -- --story`).
// Everything shown is what the people sent through the mock LINE webhook and what DSH sent back through the mock LINE API:
// the AI employee's answers, notifications, approval cards and their updates. Fictional data only.
//
// One block per LINE message as the person would see it: the AI's text is a speech bubble (│), a card (Flex Message) is a
// framed card (┌ … └) of its own — never inside a text bubble, even when one API call carried both. Within the same
// millisecond, what the AI sent comes before what a person did next (the run sends the next message only after it saw the reply).
import { flexSummary } from '../src/mock-line.mjs'

const WHO = {
  manager: 'manager（設備責任者）',
  inspector: 'inspector1（点検員）',
  stranger: 'stranger（未連携の人）',
  system: '業務システム',
}

/** The text lines of a Flex node. A row of texts (layout baseline / horizontal: 「依頼ID」「17200404」) is one line 「依頼ID：17200404」. */
function flexLines(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((n) => flexLines(n, out)); return out }
  if (node.type === 'text' && typeof node.text === 'string') { out.push(...node.text.split('\n')); return out }
  if (node.type === 'button') return out // buttons: one line at the end (cardLines)
  if (node.type === 'box') {
    const kids = Array.isArray(node.contents) ? node.contents : []
    if ((node.layout === 'baseline' || node.layout === 'horizontal') && kids.length && kids.every((k) => ['text', 'filler', 'spacer'].includes(k?.type))) {
      const texts = kids.filter((k) => k.type === 'text' && typeof k.text === 'string' && k.text.trim()).map((k) => k.text.trim())
      if (texts.length) out.push(texts.length === 2 ? `${texts[0]}：${texts[1]}` : texts.join(' '))
      return out
    }
    kids.forEach((k) => flexLines(k, out))
    return out
  }
  if (node.type === 'carousel') return flexLines(node.contents, out)
  for (const key of ['header', 'hero', 'body', 'footer']) if (node[key]) flexLines(node[key], out)
  return out
}

/** The lines of a card: its texts (rows joined) and its buttons on the last line. */
export function cardLines(message) {
  const lines = flexLines(message?.contents).filter((l) => l.trim())
  const buttons = flexSummary(message).buttons.filter((b) => b.label).map((b) => `[ ${b.label} ]`).join(' ')
  if (!lines.length && message?.altText) lines.push(message.altText)
  return buttons ? [...lines, buttons] : lines
}

/**
 * The blocks of one LINE API call: consecutive text messages (a long answer split in chunks) form one bubble; every card is a
 * block of its own; anything else is a placeholder ([image], …).
 * @returns {Array<{ kind: 'text' | 'card' | 'other', lines: string[] }>}
 */
export function messageBlocks(messages) {
  const blocks = []
  for (const m of messages ?? []) {
    if (m?.type === 'text') {
      const last = blocks.at(-1)
      const lines = String(m.text ?? '').trim().split('\n')
      if (last?.kind === 'text') last.lines.push(...lines)
      else blocks.push({ kind: 'text', lines })
    } else if (m?.type === 'flex') {
      blocks.push({ kind: 'card', lines: cardLines(m) })
    } else {
      blocks.push({ kind: 'other', lines: [`[${m?.type ?? 'message'}]`] })
    }
  }
  return blocks
}

/**
 * The transcript as lines. said = [{ at, who, text, replyToken?, action? }] (what people did), lineLog = the mock LINE log,
 * users = { who: LINE user id }.
 */
export function storyLines({ said, lineLog, users }) {
  const byUser = Object.fromEntries(Object.entries(users).map(([who, id]) => [id, who]))
  const byToken = Object.fromEntries(said.filter((s) => s.replyToken).map((s) => [s.replyToken, s.who]))
  const sent = lineLog
    .filter((e) => (e.kind === 'reply' || e.kind === 'push') && (e.messages ?? []).length)
    .map((e, seq) => ({ at: e.at, seq, to: e.kind === 'push' ? byUser[e.to] : byToken[e.replyToken], blocks: messageBlocks(e.messages), push: e.kind === 'push' }))
    .filter((e) => e.to)
  const entries = [
    ...said.map((s, seq) => ({ ...s, seq, kind: 'person' })),
    ...sent.map((e) => ({ ...e, kind: 'ai' })),
  ].sort((a, b) => (a.at - b.at) || (a.kind === b.kind ? a.seq - b.seq : a.kind === 'ai' ? -1 : 1))

  const lines = ['', '== 会話の記録 / the conversation (LINE, mock) ==', '']
  for (const e of entries) {
    if (e.kind === 'person') {
      lines.push(`${WHO[e.who] ?? e.who} ▶ ${e.action ? `(${e.action})` : e.text}`, '')
      continue
    }
    for (const block of e.blocks) {
      const tags = [e.push ? '自分から' : '', block.kind === 'card' ? 'カード' : ''].filter(Boolean)
      lines.push(`  AI 社員 ▶ ${WHO[e.to] ?? e.to}${tags.length ? `  ［${tags.join('・')}］` : ''}`)
      if (block.kind === 'card') lines.push('    ┌──────────', ...block.lines.map((l) => `    │ ${l}`), '    └──────────')
      else lines.push(...block.lines.map((l) => `    │ ${l}`))
      lines.push('')
    }
  }
  return lines
}

/** Print the transcript (pnpm demo). */
export function printStory({ said, lineLog, users, out = console.log }) {
  for (const line of storyLines({ said, lineLog, users })) out(line)
}
