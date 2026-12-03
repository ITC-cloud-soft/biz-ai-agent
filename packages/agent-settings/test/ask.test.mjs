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

test('compare by role: the admin preview URL — question and role encoded, top 3 by default, nothing without both', async () => {
  const { PREVIEW_PATH, previewUrl } = await import('../src/index.mjs')
  assert.equal(PREVIEW_PATH, '/api/agent/knowledge/preview')
  assert.equal(previewUrl(' carry over ', 'staff'), '/api/agent/knowledge/preview?q=carry%20over&role=staff&limit=3')
  assert.equal(previewUrl('x', 'a&b', 9), '/api/agent/knowledge/preview?q=x&role=a%26b&limit=5')
  for (const [q, r] of [['', 'staff'], ['x', ''], [null, 'staff'], ['x', null]]) assert.equal(previewUrl(q, r), null)
})

test('error sentences: every code the settings API returns has a sentence in ja / en / zh; unknown codes give null', async () => {
  const { ERROR_CODES, errorMessage } = await import('../src/index.mjs')
  const src = readFileSync(new URL('../src/settings.mjs', import.meta.url), 'utf8') + readFileSync(new URL('../src/index.mjs', import.meta.url), 'utf8')
  const used = new Set([...src.matchAll(/SettingsError\('([a-z_]+)'/g), ...src.matchAll(/fail\(4\d\d, '([a-z_]+)'/g)].map((m) => m[1]))
  for (const code of used) assert.ok(ERROR_CODES.includes(code), `a sentence for ${code}`)
  for (const code of ERROR_CODES) for (const lang of ['ja', 'en', 'zh']) assert.ok(errorMessage(code, lang)?.length > 5, `${code} ${lang}`)
  assert.match(errorMessage('embedding_required', 'en'), /embedding model/i)
  assert.match(errorMessage('embedding_required', 'zh'), /Embedding/)
  assert.equal(errorMessage('embedding_required', 'fr'), errorMessage('embedding_required', 'ja'), 'unknown language: Japanese')
  assert.equal(errorMessage('no_such_code', 'en'), null)
})

test('rebuild problems as sentences: stage + reason, HTTP status and chunk counts kept, unknown reasons still readable', async () => {
  const { problemMessage } = await import('../src/index.mjs')
  assert.equal(problemMessage('graph:no_key', 'en'), 'Knowledge graph (base model): there is no API key. Set the key (or its environment variable) under Models. Search uses BM25F meanwhile.')
  assert.match(problemMessage('embedding:http_401', 'zh'), /^RAG（Embedding 模型）：模型连接失败（HTTP 401）/)
  assert.match(problemMessage('graph:3_chunk(s)_failed', 'ja'), /^ナレッジグラフ（基本モデル）：3 個の区画/)
  assert.doesNotMatch(problemMessage('graph:3_chunk(s)_failed', 'en'), /BM25F/, 'the graph still works for the other sections')
  assert.match(problemMessage('vector_db:no_vector_db', 'en'), /AGENT_VECTOR_DB_URL/)
  assert.match(problemMessage('graph:weird', 'en'), /it failed \(weird\)/)
})
