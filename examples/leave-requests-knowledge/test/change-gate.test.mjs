// The change gate and the versions on the running pilot, over HTTP (docs/AGENT_SETTINGS.md §2.6). No model anywhere: retrieval
// evals run on the pilot's own suite (BM25F), agent-eval reports are handed in as the runner would.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startWithPeople } from './helpers.mjs'

const TOKEN = 'evals-token-for-tests-0123456789abcdef'
const MODEL_URL = 'https://models.example/v1'
const GOOD_TERMS = [{ term: 'carry-over', meaning: 'Unused annual leave moved to the next year.', synonyms: ['rollover'] }]
// a glossary that reads common words ("leave", "days", "paid" …) as the managers' section "Approval rules for managers". The search
// keeps the employee's own words next to the glossary's reading, so most such mistakes break nothing; measured on the pilot's
// suite, this one still pushes the right section of one English question (en-05) out of the first three
const BAD_TERMS = [{ term: 'Approval rules for managers', meaning: 'What a manager may approve.', synonyms: ['leave', 'vacation', 'days', 'annual', 'paid', 'holiday', 'approve', 'request', 'sick'] }]
let env
let dir
let admin2
const admin = () => env.people.admin.web
const call = (method, path, body, headers = admin()) => env.call(method, path, { headers, body })
const versions = async (headers = admin()) => (await call('GET', '/api/agent/versions', undefined, headers)).body
const search = async (q) => (await env.call('GET', `/bridge/v1/knowledge/search?q=${encodeURIComponent(q)}`, { headers: env.people.staff1.web })).body
const idle = async () => { await env.srv.app.agent?.idle?.(); await new Promise((r) => setTimeout(r, 50)) }
/** Waits until the pending version's retrieval evals are done (they run in the background). */
async function settled() {
  for (let i = 0; i < 200; i++) {
    const p = (await versions()).pending
    if (!p || p.knowledge?.state !== 'running') return p
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('the evals did not finish')
}
const report = (extra = {}) => ({
  model: 'model-b', modelUrl: MODEL_URL, ok: true, suite: 'examples/leave-requests-knowledge/evals/agent.evals.json',
  total: { cases: 17, passed: 17, passRate: 1, leaks: 0 }, byKind: { tools: { cases: 7, passed: 7, passRate: 1, leaks: 0 } }, byLang: { en: { cases: 17, passed: 17, passRate: 1, leaks: 0 } },
  failures: [], turns: 17, marked: [], ...extra,
})
const runner = (body, token = TOKEN) => fetch(`${env.srv.base}/agent-evals/v1/reports`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'leave-gate-test-'))
  env = await startWithPeople({ dataDir: dir, webBase: 'https://leave.example', agentEnv: { AGENT_EVALS_TOKEN: TOKEN } })
  await env.srv.app.createUser({ loginId: 'admin2', password: 'password-1234', role: 'admin', displayName: 'Test admin2' })
  const r = await env.call('POST', '/api/auth/login', { body: { loginId: 'admin2', password: 'password-1234' } })
  admin2 = { cookie: r.headers.get('set-cookie').split(';')[0] }
})
after(async () => {
  await env?.srv.stop()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('gate off (the default): every change takes effect at once and is a version; a version can be rolled back', async () => {
  const v0 = await versions()
  assert.equal(v0.gate.enabled, false)
  assert.deepEqual(v0.versions.map((v) => [v.id, v.kind, v.status, v.current]), [[1, 'initial', 'applied', true]])
  const saved = await call('PUT', '/api/agent/glossary', { terms: GOOD_TERMS })
  assert.equal(saved.status, 200)
  assert.deepEqual([saved.body.applied, saved.body.version.id, saved.body.version.changes], [true, 2, ['glossary']])
  assert.equal((await search('rollover')).found, true)

  const back = await call('POST', '/api/agent/versions/1/rollback')
  assert.equal(back.status, 200)
  assert.deepEqual([back.body.version.kind, back.body.version.from, back.body.version.changes], ['rollback', 1, ['glossary']])
  assert.equal((await search('rollover')).found, false, 'the glossary of version 1 (the manifest\'s) is back')
  assert.equal((await call('POST', '/api/agent/versions/3/rollback')).body.error, 'cannot_roll_back', 'not to the version in effect')
  const list = (await versions()).versions
  assert.deepEqual(list.map((v) => [v.id, v.current, v.canRollBack]), [[3, true, false], [2, false, true], [1, false, true]])
  assert.ok(list.every((v) => !('settings' in v) && !('glossary' in v)), 'the screen never gets the snapshots (they hold sealed keys)')
  const file = JSON.parse(readFileSync(join(dir, 'versions.json'), 'utf8'))
  assert.equal(file.currentId, 3)
})

test('only administrators: staff, managers and the AI reach neither versions nor evals; the runner\'s token opens the report route only', async () => {
  for (const who of ['staff1', 'manager']) {
    for (const [m, p] of [['GET', '/api/agent/versions'], ['GET', '/api/agent/evals'], ['POST', '/api/agent/versions/1/rollback'], ['POST', '/api/agent/evals/knowledge/run'], ['POST', '/api/agent/evals/reports']]) {
      assert.equal((await call(m, p, m === 'POST' ? {} : undefined, env.people[who].web)).status, 403, `${who} ${m} ${p}`)
    }
  }
  const ai = await env.delegated(env.people.admin)
  assert.notEqual((await call('GET', '/api/agent/versions', undefined, ai)).status, 200)
  assert.notEqual((await call('POST', '/api/agent/evals/reports', report(), ai)).status, 201)
  assert.equal((await runner(report(), 'wrong-token-0123456789abcdef0123456789')).status, 401)
  assert.equal((await env.call('GET', '/api/agent/versions', { headers: { authorization: `Bearer ${TOKEN}` } })).status, 401, 'the token is not a session')
})

test('turning the gate on takes effect at once (it only makes changes stricter)', async () => {
  const r = await call('PUT', '/api/agent/settings', { gate: { enabled: true } })
  assert.deepEqual([r.status, r.body.applied, r.body.settings.gate.enabled], [200, true, true])
})

test('gate on: a glossary change waits for the retrieval evals; it passes, it is applied, then it answers', async () => {
  const r = await call('PUT', '/api/agent/glossary', { terms: GOOD_TERMS })
  assert.deepEqual([r.status, r.body.applied], [202, false])
  assert.equal(r.body.glossary.pending.terms[0].term, 'carry-over', 'the editor shows the pending terms')
  assert.equal((await search('rollover')).found, false, 'not in effect yet')
  const p = await settled()
  assert.equal(p.verdict.state, 'pass', JSON.stringify(p.verdict))
  assert.deepEqual(p.knowledge.result.newlyFailing, [])
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/request-approval`)).body.error, 'gate_passed', 'no approval needed')
  const applied = await call('POST', `/api/agent/versions/${p.id}/apply`)
  assert.equal(applied.status, 200)
  assert.equal((await search('rollover')).found, true)
  const ev = (await call('GET', '/api/agent/evals')).body
  assert.equal(ev.suite.knowledge.cases, 60)
  assert.ok(ev.knowledge.some((k) => k.reason === `candidate v${p.id}`), 'the candidate run is on the Evals page')
})

test('gate on: a glossary that breaks questions fails; the author cannot apply or approve it; another administrator can', async () => {
  const r = await call('PUT', '/api/agent/glossary', { terms: [...GOOD_TERMS, ...BAD_TERMS] })
  assert.equal(r.status, 202)
  const p = await settled()
  assert.equal(p.verdict.state, 'fail', JSON.stringify(p.verdict))
  assert.ok(p.knowledge.result.newlyFailing.length > 0, 'the questions it breaks are named')
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/apply`)).body.error, 'gate_not_passed')

  assert.equal((await call('POST', `/api/agent/versions/${p.id}/request-approval`)).status, 200)
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/request-approval`)).body.error, 'approval_pending')
  const mine = (await versions()).pending
  assert.deepEqual([mine.approval.status, mine.canDecide], ['pending', false], 'the author does not decide')
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/decision`, { action: 'approve' })).status, 403)
  assert.equal((await versions(admin2)).pending.canDecide, true)
  const ok = await call('POST', `/api/agent/versions/${p.id}/decision`, { action: 'approve' }, admin2)
  assert.equal(ok.status, 200)
  assert.deepEqual([ok.body.version.status, ok.body.version.appliedHow, ok.body.approval.status], ['applied', 'approved', 'approved'])
  // and back: a rollback is immediate even with the gate on (to a version that was in effect before)
  const prev = (await versions()).versions.find((v) => v.id === p.id - 1)
  assert.equal((await call('POST', `/api/agent/versions/${prev.id}/rollback`)).status, 200)
})

test('gate on: a new base model waits for an agent-eval report for exactly that model; a failing or foreign report does not count', async () => {
  const r = await call('PUT', '/api/agent/settings', { llm: { base: { baseUrl: MODEL_URL, model: 'model-b', apiKeyEnv: 'TEST_BASE_KEY' } } })
  assert.equal(r.status, 202)
  const id = r.body.version.id
  assert.equal(r.body.settings.llm.base.model, '', 'GET still shows what is in effect')
  let p = (await versions()).pending
  assert.deepEqual([p.verdict.state, p.verdict.items.map((i) => [i.kind, i.slot, i.state])], ['waiting', [['model', 'base', 'waiting']]])

  assert.equal((await call('POST', '/api/agent/evals/reports', report({ model: 'model-x' }))).status, 201)
  assert.equal((await runner(report({ ok: false, total: { cases: 17, passed: 10, passRate: 10 / 17, leaks: 0 } }))).status, 201)
  p = (await versions()).pending
  assert.equal(p.verdict.state, 'fail')
  assert.equal((await call('POST', `/api/agent/versions/${id}/apply`)).body.error, 'gate_not_passed')
  assert.equal((await runner(report())).status, 201)
  p = (await versions()).pending
  assert.equal(p.verdict.state, 'pass', 'the newest report for the model decides')
  const applied = await call('POST', `/api/agent/versions/${id}/apply`)
  assert.deepEqual([applied.status, applied.body.settings.llm.base.model], [200, 'model-b'])
  // a new key for the same model needs no evidence: it takes effect at once
  const key = await call('PUT', '/api/agent/settings', { llm: { base: { apiKeyEnv: 'OTHER_KEY' } } })
  assert.deepEqual([key.status, key.body.applied], [200, true])
  const ev = (await call('GET', '/api/agent/evals')).body
  assert.deepEqual(ev.agent.map((x) => [x.model, x.ok, x.by]), [['model-b', true, 'runner'], ['model-b', false, 'runner'], ['model-x', true, String(env.people.admin.id)]])
  assert.deepEqual(ev.inUse.map((m) => m.model), ['model-b'])
  assert.equal(ev.runner.tokenAvailable, true)
  assert.equal((await call('POST', '/api/agent/evals/reports', { model: 'm' })).body.error, 'invalid_report')
})

test('gate on: loosening a rule needs another administrator; a newer change replaces a pending one; discard', async () => {
  const off = await call('PUT', '/api/agent/settings', { gate: { enabled: false } })
  assert.equal(off.status, 202)
  let p = (await versions()).pending
  assert.deepEqual(p.verdict.items.map((i) => [i.kind, i.reason]), [['policy', 'gate_relaxed']])
  assert.equal(p.verdict.state, 'approval')
  // a second change stacks on the pending one and replaces it
  const both = await call('PUT', '/api/agent/settings', { sns: { requireApproval: false } })
  assert.equal(both.status, 202)
  const list = (await versions()).versions
  assert.equal(list.find((v) => v.id === p.id).status, 'superseded')
  p = (await versions()).pending
  assert.deepEqual(p.changes, ['sns.requireApproval', 'gate'])
  assert.deepEqual(p.verdict.items.map((i) => i.reason).sort(), ['document_approval_off', 'gate_relaxed'])
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/discard`)).status, 200)
  assert.equal((await versions()).pending, null)
  assert.equal((await call('GET', '/api/agent/settings')).body.settings.gate.enabled, true, 'nothing of it took effect')
  // a request for approval → another administrator approves → the gate is off
  await call('PUT', '/api/agent/settings', { gate: { enabled: false } })
  p = (await versions()).pending
  await call('POST', `/api/agent/versions/${p.id}/request-approval`)
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/decision`, { action: 'approve' }, admin2)).status, 200)
  assert.equal((await call('GET', '/api/agent/settings')).body.settings.gate.enabled, false)
})

test('a restart keeps the versions, the eval records and what is in effect', async () => {
  const again = await startWithPeople({ dataDir: dir, webBase: 'https://leave.example', agentEnv: { AGENT_EVALS_TOKEN: TOKEN } })
  try {
    const v = (await again.call('GET', '/api/agent/versions', { headers: again.people.admin.web })).body
    assert.ok(v.versions.length >= 10)
    assert.equal(v.versions[0].current, true)
    assert.equal((await again.call('GET', '/api/agent/settings', { headers: again.people.admin.web })).body.settings.llm.base.model, 'model-b')
    assert.ok((await again.call('GET', '/api/agent/evals', { headers: again.people.admin.web })).body.agent.length === 3)
  } finally {
    await again.srv.stop()
  }
  assert.ok(existsSync(join(dir, 'evals.json')))
})

test('the number check on the Models page: its mode reaches DSH through the overlay; with the gate on, weaker needs another administrator', async () => {
  const s = (await call('GET', '/api/agent/settings')).body.settings
  assert.deepEqual([s.numberCheck, s.answers], [{ available: true }, { numberCheck: 'mark' }])
  const overlay = async () => (await fetch(`${env.srv.base}/api/agent/settings/dsh-overlay`, { headers: admin() })).text()
  assert.match(await overlay(), /- id: bridge-grounding-guard\n {2}config:\n {4}mode: mark\n/)
  assert.equal((await call('PUT', '/api/agent/settings', { gate: { enabled: true } })).status, 200)
  // stricter: at once
  let r = await call('PUT', '/api/agent/settings', { answers: { numberCheck: 'withhold' } })
  assert.equal(r.status, 200)
  assert.match(await overlay(), /mode: withhold/)
  // weaker: another administrator decides
  r = await call('PUT', '/api/agent/settings', { answers: { numberCheck: 'off' } })
  assert.equal(r.status, 202)
  const p = (await versions()).pending
  assert.deepEqual([p.changes, p.verdict.items.map((i) => i.reason)], [['answers.numberCheck'], ['number_check_loosened']])
  assert.match(await overlay(), /mode: withhold/, 'nothing changed before the decision')
  await call('POST', `/api/agent/versions/${p.id}/request-approval`)
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/decision`, { action: 'approve' })).status, 403, 'not the author')
  assert.equal((await call('POST', `/api/agent/versions/${p.id}/decision`, { action: 'approve' }, admin2)).status, 200)
  assert.match(await overlay(), /mode: off/)
  // only administrators change it
  for (const headers of [env.people.manager.web, env.people.staff1.web, await env.delegated(env.people.manager)]) {
    assert.ok([401, 403].includes((await call('PUT', '/api/agent/settings', { answers: { numberCheck: 'mark' } }, headers)).status))
  }
})
