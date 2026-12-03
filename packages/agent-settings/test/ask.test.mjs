// The settings screen's "ask as yourself" box: the URL it calls (the system's permission-filtered search) and the rows it shows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ASK_MAX, KNOWLEDGE_SEARCH_PATH, askUrl, hitRows } from '../src/index.mjs'
import { asset } from '../src/screen.mjs'

test('ask box: the search URL — the Bridge knowledge route, the question encoded and capped, at most 5 hits', () => {
  assert.equal(KNOWLEDGE_SEARCH_PATH, '/bridge/v1/knowledge/search')
  assert.equal(askUrl('  how many days?  '), '/bridge/v1/knowledge/search?q=how%20many%20days%3F&limit=5')
  assert.equal(askUrl('年假 & 承認'), `/bridge/v1/knowledge/search?q=${encodeURIComponent('年假 & 承認')}&limit=5`)
  assert.equal(askUrl('x', 99), '/bridge/v1/knowledge/search?q=x&limit=5', 'the route allows 1–5')
  assert.equal(askUrl('x', 0), '/bridge/v1/knowledge/search?q=x&limit=5')
  assert.equal(askUrl('x', 2), '/bridge/v1/knowledge/search?q=x&limit=2')
  for (const empty of ['', '   ', null, undefined]) assert.equal(askUrl(empty), null)
  const long = askUrl('a'.repeat(500))
  assert.equal(new URL(long, 'http://x').searchParams.get('q').length, ASK_MAX)
})

test('ask box: rows — section title › heading, a one-line snippet, only safe links, best first', () => {
  const rows = hitRows([
    { id: 'leave-policy#manager-rules#1', documentId: 'leave-policy', title: 'Leave policy', heading: 'Approval rules for managers', text: 'A manager may approve\nup to 10 consecutive working days.', source: { title: 'Leave policy › Approval rules for managers', url: 'http://127.0.0.1:19750/handbook/leave-policy#manager-rules' }, score: 3.2 },
    { id: 'faq#1', documentId: 'faq', title: 'FAQ', heading: '', text: 'x'.repeat(400), source: '/handbook/faq', score: 1 },
    { id: 'evil#1', title: 'T', heading: 'T', text: 't', source: { url: 'javascript:alert(1)' } },
    { id: 'evil#2', title: 'T', heading: 'H', text: 't', source: { url: '//evil.example/x' } },
    null, 'junk', { title: 'no id' },
  ])
  assert.deepEqual(rows.map((r) => r.id), ['leave-policy#manager-rules#1', 'faq#1', 'evil#1', 'evil#2'])
  assert.deepEqual(rows[0], { id: 'leave-policy#manager-rules#1', section: 'Leave policy › Approval rules for managers', snippet: 'A manager may approve up to 10 consecutive working days.', link: 'http://127.0.0.1:19750/handbook/leave-policy#manager-rules' })
  assert.equal(rows[1].section, 'FAQ')
  assert.equal(rows[1].link, '/handbook/faq')
  assert.ok(rows[1].snippet.length <= 280 && rows[1].snippet.endsWith('…'))
  assert.equal(rows[2].section, 'T', 'a heading equal to the title is not repeated')
  assert.equal(rows[2].link, null, 'no script link')
  assert.equal(rows[3].link, null, 'no other host by //')
  assert.deepEqual(hitRows(undefined), [])
  assert.deepEqual(hitRows({ results: [] }), [])
})

test('ask box: the built screen has it on the knowledge page (web-kit DataTable / Empty, the app\'s look, three languages)', () => {
  const app = asset('app.js')?.body.toString('utf8') ?? ''
  assert.ok(app.includes(KNOWLEDGE_SEARCH_PATH), 'the bundle calls the knowledge search (npm run build -w @dsh-bridge/agent-settings)')
  const esc = (s) => s.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`) // esbuild's ASCII output
  for (const s of ['Ask as yourself', '自分の権限で聞いてみる', '用自己的权限问一问']) assert.ok(app.includes(esc(s)), s)
  const css = asset('app.css')?.body.toString('utf8') ?? ''
  assert.match(css, /\.as-ask__hits \.dbw-table/)
  const source = readFileSync(new URL('../web/App.tsx', import.meta.url), 'utf8')
  assert.match(source, /<AskAsMe t=\{t\} cfg=\{cfg\} \/>/, 'on the knowledge (documents) page')
  assert.match(source, /<ui\.DataTable[\s\S]*<ui\.Empty/, 'the hits are web-kit\'s table and empty state')
})
