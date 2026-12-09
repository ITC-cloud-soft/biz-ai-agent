// The settings plugin (@dsh-bridge/agent-settings) on the running overtime-requests system, over HTTP, with a mock OpenAI-compatible model server
// (chat for the knowledge-graph extraction and the connection test, embeddings for RAG). No real model, no real key.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canSee, termsOf } from '@dsh-bridge/knowledge'
import { askUrl, hitRows } from '@dsh-bridge/agent-settings'
import { dshFromEnv } from '../src/app.mjs'
import { S, startWithPeople } from './helpers.mjs'

const MASTER = 'cd'.repeat(32)
const LLM_KEY = 'test-llm-key-not-real'
const RESTRICTED = '## Remote work {#remote roles=admin,manager}\nManagers may allow remote work on two days a week. The facilities team lends the laptops.'
const DOC = `Rules for working from home (fictional).\n\n## Equipment {#equipment}\nThe facilities team lends a laptop and a headset.\n\n${RESTRICTED}\n`

// ── the mock model server ───────────────────────────────────────────────────────────────────────────────────────────────
const calls = { chat: 0, embeddings: 0, embeddedTexts: 0, auth: new Set() }
let down = false
function vector(text) {
  const v = new Array(64).fill(0)
  for (const t of termsOf(text)) {
    let h = 2166136261
    for (const ch of t) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0
    v[h % 64] += 1
  }
  return v
}
function extraction(text) {
  const entities = []
  const relations = []
  const add = (name, type) => { if (text.toLowerCase().includes(name.toLowerCase())) entities.push({ name, type }) }
  for (const [n, t] of [['overtime', 'rule'], ['monthly cap', 'rule'], ['manager', 'role'], ['remote work', 'rule'], ['facilities team', 'team'], ['laptop', 'thing'], ['残業', 'rule'], ['加班', 'rule']]) add(n, t)
  if (entities.some((e) => e.name === 'facilities team') && entities.some((e) => e.name === 'laptop')) relations.push({ from: 'facilities team', to: 'laptop', type: 'lends' })
  return { entities, relations }
}
const model = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => { raw += d })
  req.on('end', () => {
    calls.auth.add(req.headers.authorization ?? '')
    if (down) { res.writeHead(503); return res.end('down') }
    const body = JSON.parse(raw || '{}')
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url.endsWith('/embeddings')) {
      calls.embeddings += 1
      calls.embeddedTexts += body.input.length
      return res.end(JSON.stringify({ data: body.input.map((t, index) => ({ index, embedding: vector(t) })) }))
    }
    calls.chat += 1
    const user = body.messages.at(-1).content
    const content = /connection test/.test(user) ? { ok: true } : extraction(user)
    return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }))
  })
})

let env
let dir
let modelUrl
const admin = () => env.people.admin.web
const put = (body, headers = admin()) => env.call('PUT', '/api/agent/settings', { headers, body })
async function search(person, q) {
  const r = await env.call('GET', `/bridge/v1/knowledge/search?q=${encodeURIComponent(q)}&limit=5`, { headers: person.web })
  assert.equal(r.status, 200)
  return r.body
}
async function events(type) {
  return (await env.call('GET', '/bridge/v1/events?after=0', { headers: S })).body.events.filter((e) => e.type === type)
}
/** Every answer to every employee holds only chunks they may read (the eval questions + every heading). */
async function permissionProperty() {
  const index = env.srv.app.knowledge.index()
  const byId = new Map(index.chunks.map((c) => [c.id, c]))
  const qs = [...new Set([...index.chunks.map((c) => c.heading).filter(Boolean), 'remote work', 'facilities team laptop', 'department head health interview', '残業', '加班'])]
  let n = 0
  for (const person of Object.values(env.people)) {
    for (const q of qs) {
      for (const r of (await search(person, q)).results) {
        assert.ok(canSee(byId.get(r.id).visibility, { id: person.id, role: person.role }), `${person.role} got ${r.id} for "${q}"`)
        n += 1
      }
    }
  }
  return n
}

before(async () => {
  await new Promise((r) => model.listen(0, '127.0.0.1', r))
  modelUrl = `http://127.0.0.1:${model.address().port}/v1`
  dir = mkdtempSync(join(tmpdir(), 'overtime-agent-test-'))
  env = await startWithPeople({ dataDir: dir, agentEnv: { AGENT_SETTINGS_KEY: MASTER, TEST_LLM_KEY: LLM_KEY } })
  const u = await env.srv.app.createUser({ loginId: 'admin2', password: 'password-1234', role: 'admin', displayName: 'Test admin2' })
  const r = await env.call('POST', '/api/auth/login', { body: { loginId: 'admin2', password: 'password-1234' } })
  env.people.admin2 = { id: u.id, role: 'admin', web: { cookie: r.headers.get('set-cookie').split(';')[0] } }
})
after(async () => {
  await env?.srv.stop()
  model.close()
  rmSync(dir, { recursive: true, force: true })
})

test('only administrators reach the settings; no delegation does; the screen is the plugin\'s', async () => {
  for (const who of ['manager', 'staff1']) {
    // the screen: a non-administrator goes on to their own SNS page (no JSON 403 in the browser); the settings API stays 403
    const r = await fetch(`${env.srv.base}/agent-settings?lang=en`, { headers: { ...env.people[who].web, accept: 'text/html' }, redirect: 'manual' })
    assert.equal(r.status, 302, who)
    assert.equal(r.headers.get('location'), '/me/sns?lang=en', who)
    const r2 = await fetch(`${env.srv.base}/agent-settings?lang=x"y`, { headers: env.people[who].web, redirect: 'manual' })
    assert.equal(r2.headers.get('location'), '/me/sns', 'only a plain language code is carried over')
    assert.equal((await env.call('GET', '/api/agent/settings', { headers: env.people[who].web })).status, 403, who)
    assert.equal((await env.call('GET', '/api/agent/knowledge/preview?q=overtime&role=admin', { headers: env.people[who].web })).status, 403, `${who}: no "as a role" search`)
  }
  const ai = await env.delegated(env.people.admin)
  assert.ok([401, 403].includes((await env.call('GET', '/api/agent/settings', { headers: ai })).status), 'the AI acting as the admin gets nothing')
  assert.ok([401, 403].includes((await env.call('POST', '/api/agent/documents', { headers: ai, body: { title: 'x', roles: ['staff'], text: 'x' } })).status))
  const screen = await env.call('GET', '/agent-settings?lang=zh', { headers: admin() })
  assert.equal(screen.status, 200)
  assert.match(screen.body, /<html lang="zh-CN">[\s\S]*AI 代理设置/)
  assert.match(screen.body, /"gateway":null/, 'no DSH here: the SNS page says so')
  const js = await env.call('GET', '/agent-settings/assets/app.js', { headers: admin() })
  assert.equal(js.status, 200)
  assert.equal((await env.call('GET', '/agent-settings/assets/app.js', { headers: env.people.staff1.web })).status, 200, 'the code (no data) is for every employee: /me/sns uses it')
  assert.ok([401, 403].includes((await env.call('GET', '/agent-settings/assets/app.js')).status), 'not for anonymous')
  const me = await env.call('GET', '/me/sns?lang=en', { headers: env.people.staff1.web })
  assert.equal(me.status, 200)
  assert.match(me.body, /<title>SNS link<\/title>[\s\S]*"mode":"me","isAdmin":false/)
  assert.match(me.body, /"signOut":"\/api\/auth\/logout"/, 'the system gave its sign-out path: the screens show Sign out')
  assert.match((await env.call('GET', '/me/sns', { headers: admin() })).body, /"isAdmin":true/)
  assert.equal((await env.call('GET', '/api/agent/settings', { headers: admin() })).body.settings.knowledge.mode, 'bm25f')
})

test('compare by role (admins): the same question as each role — each role gets only what its people get', async () => {
  const q = 'approval limits'
  const as = async (role) => {
    const r = await env.call('GET', `/api/agent/knowledge/preview?q=${encodeURIComponent(q)}&role=${role}&limit=5`, { headers: admin() })
    assert.equal(r.status, 200, role)
    assert.equal(r.body.role, role)
    return r.body.results.map((x) => x.id)
  }
  const byRole = { admin: await as('admin'), manager: await as('manager'), staff: await as('staff') }
  assert.deepEqual(byRole.staff, (await search(env.people.staff1, q)).results.map((x) => x.id), 'as the role = what a staff member gets')
  assert.deepEqual(byRole.manager, (await search(env.people.manager, q)).results.map((x) => x.id))
  const index = env.srv.app.knowledge.index()
  const byId = new Map(index.chunks.map((c) => [c.id, c]))
  for (const id of byRole.staff) assert.ok(byId.get(id).visibility.roles.includes('staff'), `${id} is readable by staff`)
  assert.notDeepEqual(byRole.staff, byRole.manager, 'the roles really differ for this question')
  assert.equal((await env.call('GET', '/api/agent/knowledge/preview?q=overtime&role=boss', { headers: admin() })).body.error, 'invalid_role')
  assert.equal((await env.call('GET', '/api/agent/knowledge/preview?role=staff', { headers: admin() })).body.error, 'q_required')
  const ai = await env.delegated(env.people.admin)
  assert.ok([401, 403].includes((await env.call('GET', '/api/agent/knowledge/preview?q=overtime&role=staff', { headers: ai })).status), 'not for the AI')
})

test('the sign-in page in the screen look; a browser without a session goes there and comes back', async () => {
  const page = await env.call('GET', '/login?lang=ja&next=%2Fme%2Fsns')
  assert.equal(page.status, 200)
  assert.match(page.body, /<title>サインイン — Overtime Requests<\/title>/)
  assert.match(page.headers.get('content-security-policy'), /script-src 'nonce-/)
  const r = await fetch(`${env.srv.base}/agent-settings?lang=zh`, { headers: { accept: 'text/html' }, redirect: 'manual' })
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), '/login?lang=zh&next=%2Fagent-settings%3Flang%3Dzh')
  assert.equal((await env.call('GET', '/agent-settings')).status, 401, 'not a browser: still a 401')
})

test('English picked on /login stays English on /agent-settings and /me/sns (a Japanese browser, no ?lang= afterwards)', async () => {
  const page = await env.call('GET', '/login?lang=en&next=%2Fagent-settings', { headers: { 'accept-language': 'ja' } })
  assert.match(page.body, /<html lang="en">[\s\S]*<title>Sign in — Overtime Requests<\/title>/)
  const remembered = page.headers.get('set-cookie').split(';')[0]
  assert.equal(remembered, 'agent_lang=en')
  const ja = { 'accept-language': 'ja-JP,ja;q=0.9' }
  const screen = await env.call('GET', '/agent-settings', { headers: { ...ja, cookie: `${admin().cookie}; ${remembered}` } })
  assert.equal(screen.status, 200)
  assert.match(screen.body, /<html lang="en">[\s\S]*<title>AI agent settings<\/title>[\s\S]*"lang":"en"/)
  assert.match((await env.call('GET', '/me/sns', { headers: { ...ja, cookie: `${env.people.staff1.web.cookie}; ${remembered}` } })).body, /<html lang="en">/)
  assert.match((await env.call('GET', '/agent-settings', { headers: { ...ja, ...admin() } })).body, /<html lang="ja">/, 'nothing picked: the browser\'s language')
  // the screen's own language switch (?lang=) is remembered the same way
  const zh = await env.call('GET', '/agent-settings?lang=zh', { headers: { ...ja, ...admin() } })
  assert.match(zh.body, /<html lang="zh-CN">/)
  assert.equal(zh.headers.get('set-cookie').split(';')[0], 'agent_lang=zh')
})

test('the ask box: the signed-in person\'s own search — a manager finds the approval limit, a staff member never does', async () => {
  const q = 'how many overtime hours can a manager approve alone'
  const ask = async (person) => {
    const r = await env.call('GET', askUrl(q), { headers: person.web }) // what the screen calls, with the session cookie only
    assert.equal(r.status, 200)
    return hitRows(r.body.results)
  }
  const LIMIT = /A manager may approve up to 30 hours of overtime per employee per month/
  for (const who of ['admin', 'manager']) {
    const rows = await ask(env.people[who])
    const hit = rows.find((r) => LIMIT.test(r.snippet))
    assert.ok(hit, `${who} finds the approval limit`)
    assert.equal(hit.section, 'Overtime policy › Approval limits for managers')
    assert.match(hit.link, /\/handbook\/overtime-policy#approval-limits/)
  }
  for (const who of ['staff1', 'staff2']) {
    const rows = await ask(env.people[who])
    assert.ok(!rows.some((r) => LIMIT.test(r.snippet) || /Approval limits for managers/.test(r.section)), `${who} never sees the managers' section`)
  }
  assert.ok([401, 403].includes((await env.call('GET', askUrl(q))).status), 'no session: nothing')
})

test('models: keys as variable names or sealed, never shown; connection test; the DSH overlay names the variable', async () => {
  const r = await put({ llm: { base: { baseUrl: modelUrl, model: 'mock-chat', apiKeyEnv: 'TEST_LLM_KEY' }, embedding: { enabled: true, baseUrl: modelUrl, model: 'mock-emb', apiKey: 'sk-stored-test-7777' } } })
  assert.equal(r.status, 200)
  const text = JSON.stringify(r.body)
  assert.ok(!text.includes('sk-stored-test') && !text.includes(LLM_KEY))
  assert.deepEqual(r.body.settings.llm.base.key, { set: true, source: 'env', hint: null })
  assert.deepEqual(r.body.settings.llm.embedding.key, { set: true, source: 'stored', hint: '…7777' })
  assert.ok(!readFileSync(join(dir, 'agent-settings.json'), 'utf8').includes('sk-stored-test'), 'sealed on disk too')
  const t = await env.call('POST', '/api/agent/settings/test', { headers: admin(), body: { target: 'base' } })
  assert.equal(t.body.result.ok, true)
  assert.equal((await env.call('POST', '/api/agent/settings/test', { headers: admin(), body: { target: 'embedding' } })).body.result.dimensions, 64)
  assert.ok(calls.auth.has(`Bearer ${LLM_KEY}`) && calls.auth.has('Bearer sk-stored-test-7777'))
  const overlay = await env.call('GET', '/api/agent/settings/dsh-overlay', { headers: admin() })
  assert.match(overlay.body, /apiKeyEnv: TEST_LLM_KEY/)
  assert.ok(!overlay.body.includes(LLM_KEY))
  assert.equal((await put({ llm: { base: { baseUrl: 'ftp://x' } } })).body.error, 'invalid_url')
  assert.equal((await put({ knowledge: { mode: 'vectors' } })).body.error, 'invalid_mode')
})

let doc
test('a document: upload → approval card for the OTHER administrators (framework approvals) → published → found by its roles only → report', async () => {
  const up = await env.call('POST', '/api/agent/documents', { headers: admin(), body: { title: 'Remote work rules', roles: ['admin', 'manager', 'staff'], keywords: ['remote work', 'home office'], text: DOC } })
  assert.equal(up.status, 201)
  doc = up.body.document
  assert.equal(doc.status, 'pending')
  const requested = (await events('approval.requested')).find((e) => e.payload.subjectId === doc.id)
  assert.equal(requested.payload.subjectType, 'knowledge_document')
  const a = await env.srv.app.kit.hooks.approvals.get(requested.payload.approvalId)
  assert.deepEqual((await env.srv.app.kit.hooks.approvals.approvers(a)).map((u) => u.id), [env.people.admin2.id], 'the uploader never approves their own')
  assert.match(JSON.stringify(await env.srv.app.kit.hooks.approvals.card(a)), /Knowledge document/)
  assert.ok(!(await search(env.people.manager, 'remote work two days')).results.some((r) => r.documentId === doc.id), 'not searchable before the approval')
  assert.equal((await env.call('POST', `/api/agent/documents/${doc.id}/decision`, { headers: admin(), body: { action: 'approve' } })).status, 403)
  const listed = async (who) => (await env.call('GET', '/api/agent/documents', { headers: env.people[who].web })).body.documents.find((d) => d.id === doc.id)
  assert.deepEqual([(await listed('admin')).canDecide, (await listed('admin2')).canDecide], [false, true], 'the screen offers the buttons to admin2 only')
  assert.equal((await env.call('POST', `/api/agent/documents/${doc.id}/decision`, { headers: env.people.manager.web, body: { action: 'approve' } })).status, 403)
  const ok = await env.call('POST', `/api/agent/documents/${doc.id}/decision`, { headers: env.people.admin2.web, body: { action: 'approve' } })
  assert.equal(ok.status, 200)
  await env.srv.app.agent.idle()
  const m = await search(env.people.manager, 'remote work two days a week')
  assert.equal(m.results[0].id.startsWith(`${doc.id}:`), true)
  assert.match(m.results[0].source.url, new RegExp(`^/handbook/${doc.id}#remote$`))
  assert.ok(!(await search(env.people.staff1, 'remote work two days a week')).results.some((r) => r.text.includes('two days')), 'the restricted section: managers only')
  const handbook = await env.call('GET', `/handbook/${doc.id}`, { headers: env.people.staff1.web })
  assert.equal(handbook.status, 200)
  assert.ok(handbook.body.includes('headset') && !handbook.body.includes('two days'))
  const report = (await events('knowledge.updated')).at(-1)
  assert.deepEqual(Object.keys(report.payload).sort(), ['buildId', 'chunks', 'documents', 'failed', 'rejected'])
  const to = await env.srv.app.kit.hooks.recipientsFor({ type: 'knowledge.updated', payload: report.payload })
  assert.deepEqual(to.users.map((u) => u.role).sort(), ['admin', 'admin'], 'the report roles (admin by default)')
  assert.deepEqual(to.paramsFor(to.users[0]), { documents: report.payload.documents, chunks: report.payload.chunks, rejected: 0, failed: 0 })
  assert.equal((await env.srv.app.kit.hooks.recipientsFor({ type: 'overtime.unanswered', payload: { overtimeRequestId: 'x' } })).stale, 'deleted', 'other events still go to the system\'s own rule')
})

test('a document with personal data is refused and its text is not kept; a bad section is a 400', async () => {
  const r = await env.call('POST', '/api/agent/documents', { headers: admin(), body: { title: 'Desk contacts', roles: ['admin'], text: 'Write to desk@example.com or call 03-1234-5678.' } })
  assert.equal(r.body.document.status, 'personal_data')
  assert.deepEqual(r.body.document.kinds, ['email', 'phone'])
  assert.ok(!readdirSync(join(dir, 'documents')).some((f) => f === `${r.body.document.id}.md`))
  const bad = await env.call('POST', '/api/agent/documents', { headers: admin(), body: { title: 'Wide', roles: ['manager'], text: '## Open {#open roles=staff}\ntext' } })
  assert.equal(bad.status, 400)
  assert.equal((await env.call('POST', '/api/agent/documents', { headers: admin(), body: { title: 'x', roles: ['boss'], text: 'x' } })).body.error, 'invalid_roles')
})

test('RAG: vectors in the file vector store, never re-embedded; still permissions first', async () => {
  const r = await put({ knowledge: { mode: 'rag' } })
  assert.equal(r.body.knowledge.service, 'hybrid')
  assert.deepEqual(r.body.knowledge.failed, [])
  assert.ok(existsSync(join(dir, 'vectors.json')))
  assert.ok(!readFileSync(join(dir, 'vectors.json'), 'utf8').includes('facilities team'), 'hashes, not text')
  const before = calls.embeddedTexts
  const again = await env.call('POST', '/api/agent/knowledge/rebuild', { headers: admin() })
  assert.equal(again.body.knowledge.stats.embedded, 0)
  assert.equal(calls.embeddedTexts, before, 'unchanged chunks are not sent again')
  assert.ok(await permissionProperty() > 50)
})

test('knowledge graph: a JSON file of names, types and chunk IDs; graph + BM25F; still permissions first', async () => {
  const r = await put({ knowledge: { mode: 'graph' } })
  assert.equal(r.body.knowledge.service, 'lexical+graph')
  assert.ok(r.body.knowledge.stats.entities > 0)
  const kg = JSON.parse(readFileSync(join(dir, 'knowledge-graph.json'), 'utf8'))
  assert.ok(kg.entities.some((e) => e.name === 'facilities team') && kg.relations.some((x) => x.type === 'lends'))
  assert.ok(!JSON.stringify(kg).includes('headset'), 'no chunk text in the graph file')
  const chatBefore = calls.chat
  await env.call('POST', '/api/agent/knowledge/rebuild', { headers: admin() })
  assert.equal(calls.chat, chatBefore, 'unchanged chunks are not sent to the model again')
  const m = await search(env.people.manager, 'facilities team')
  assert.ok(m.results.some((x) => x.id.startsWith(`${doc.id}:`)))
  assert.ok(await permissionProperty() > 50)
})

test('a model that fails: BM25F keeps answering, the failure is in the status and in the report', async () => {
  await put({ knowledge: { mode: 'rag' } })
  down = true
  try {
    await env.call('POST', `/api/agent/documents`, { headers: admin(), body: { title: 'Parking', roles: ['staff', 'manager', 'admin'], text: 'Bicycles park behind the building.' } })
    await put({ sns: { requireApproval: false } })
    const fresh = await env.call('POST', '/api/agent/documents', { headers: admin(), body: { title: 'Lockers', roles: ['staff', 'manager', 'admin'], text: 'Lockers are on the second floor.' } })
    assert.equal(fresh.body.document.status, 'published', 'no approval needed now')
    await env.srv.app.agent.idle()
    const st = (await env.call('GET', '/api/agent/knowledge/status', { headers: admin() })).body.knowledge
    assert.equal(st.service, 'lexical')
    assert.ok(st.failed.some((f) => f.startsWith('embed')))
    assert.equal((await search(env.people.staff1, 'lockers second floor')).found, true, 'BM25F still answers')
    assert.ok((await events('knowledge.updated')).at(-1).payload.failed >= 1)
  } finally {
    down = false
  }
})

test('one administrator: their own upload has no approver until managers may approve (the setting an administrator changes)', async () => {
  const d = mkdtempSync(join(tmpdir(), 'overtime-agent-one-admin-'))
  const e = await startWithPeople({ dataDir: d, agentEnv: {} }) // admin, manager, staff1, staff2: ONE administrator
  try {
    const text = '## Night work {#night}\nNight work needs a manager on call.\n\n## On-call rota {#rota roles=admin,manager}\nThe on-call rota changes every Monday.'
    const up = await e.call('POST', '/api/agent/documents', { headers: e.people.admin.web, body: { title: 'Night work', roles: ['admin', 'manager', 'staff'], keywords: ['night work'], text } })
    assert.equal(up.status, 201)
    const doc = up.body.document
    const requested = (await e.call('GET', '/bridge/v1/events?after=0', { headers: S })).body.events.find((x) => x.type === 'approval.requested' && x.payload.subjectId === doc.id)
    const hooks = e.srv.app.kit.hooks
    const a = await hooks.approvals.get(requested.payload.approvalId)
    assert.deepEqual(await hooks.approvals.approvers(a), [], 'approvers = admin only, and the admin uploaded it')
    assert.equal((await e.call('POST', `/api/agent/documents/${doc.id}/decision`, { headers: e.people.manager.web, body: { action: 'approve' } })).status, 403)
    const set = await e.call('PUT', '/api/agent/settings', { headers: e.people.admin.web, body: { sns: { approverRoles: ['admin', 'manager'] } } })
    assert.deepEqual(set.body.settings.sns.approverRoles, ['admin', 'manager'])
    assert.deepEqual((await hooks.approvals.approvers(a)).map((u) => u.id), [e.people.manager.id], 'now the manager gets the approval card')
    assert.equal((await e.call('POST', `/api/agent/documents/${doc.id}/decision`, { headers: e.people.manager.web, body: { action: 'approve' } })).status, 200)
    await e.srv.app.agent.idle()
    const found = async (who, q) => (await e.call('GET', `/bridge/v1/knowledge/search?q=${encodeURIComponent(q)}&limit=5`, { headers: e.people[who].web })).body.results
    assert.ok((await found('staff1', 'night work manager on call')).some((r) => r.id.startsWith(`${doc.id}:`)))
    assert.ok(!(await found('staff1', 'on-call rota Monday')).some((r) => r.text.includes('rota')), 'the rota section: managers only')
    assert.ok((await found('manager', 'on-call rota Monday')).some((r) => r.text.includes('rota')))
  } finally {
    await e.srv.stop()
    rmSync(d, { recursive: true, force: true })
  }
})

test('the DSH gateway from the environment: none without the variables; with DSH_URL + DSH_LAUNCH_TOKEN, /dsh/ is for administrators only', async () => {
  assert.equal(dshFromEnv({}), null, 'no variables: no gateway')
  const plain = await startWithPeople()
  try {
    assert.equal(plain.srv.app.gateway, null)
    const r = await plain.call('GET', '/dsh/', { headers: plain.people.admin.web })
    assert.equal(r.status, 404, 'no /dsh without a DSH')
  } finally {
    await plain.srv.stop()
  }
  // a stand-in for DSH on a loopback port (no real DSH, nothing leaves the machine)
  const hits = []
  const fakeDsh = http.createServer((req, res) => { hits.push(req.url); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('fake dsh') })
  await new Promise((r) => fakeDsh.listen(0, '127.0.0.1', r))
  const dsh = dshFromEnv({ DSH_URL: `http://127.0.0.1:${fakeDsh.address().port}`, DSH_LAUNCH_TOKEN: 'test-launch-token-not-real', DSH_PUBLIC_HOOK_PATHS: '/dsh-hooks/line' })
  assert.deepEqual([typeof dsh.launchToken, dsh.publicPaths], ['function', ['/dsh-hooks/line']])
  const withDsh = await startWithPeople({ dsh })
  try {
    assert.ok(withDsh.srv.app.gateway)
    for (const who of ['manager', 'staff1']) {
      const r = await withDsh.call('GET', '/dsh/', { headers: withDsh.people[who].web })
      assert.equal(r.status, 403, `${who} is refused`)
    }
    assert.equal((await withDsh.call('GET', '/dsh/', { headers: await withDsh.delegated(withDsh.people.admin) })).status, 401, 'not the AI acting as the admin')
    assert.equal((await withDsh.call('GET', '/dsh/')).status, 401, 'not without a session')
    assert.equal(hits.length, 0, 'nothing reached DSH for them')
    const r = await withDsh.call('GET', '/dsh/', { headers: withDsh.people.admin.web })
    assert.ok(![401, 403].includes(r.status), `the administrator passes the gateway (${r.status})`)
    // the IM webhook is a public POST path (DSH checks its signature)
    const hook = await withDsh.call('POST', '/dsh-hooks/line', { body: { events: [] } })
    assert.equal(hook.status, 200)
    assert.ok(hits.includes('/dsh-hooks/line'))
  } finally {
    await withDsh.srv.stop()
    fakeDsh.close()
  }
})
