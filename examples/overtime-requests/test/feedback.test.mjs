// Answer feedback on the running overtime-requests system: the AI (an employee's delegation) proposes a feedback record when the employee says an
// answer was wrong; administrators see it on the Evals page (reason, tools, sources, role — no words, no name) and confirm it
// (→ an eval case draft) or dismiss it. No model anywhere.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { checkAgentSuite } from '@dsh-bridge/agent-evals'
import { startWithPeople } from './helpers.mjs'

let env
const KIND = 'overtime_answer_feedback'
const propose = (headers, payload) => env.call('POST', '/bridge/v1/proposals', { headers, body: { kind: KIND, payload } })
const evals = async (headers = env.people.admin.web) => (await env.call('GET', '/api/agent/evals', { headers })).body
const GOOD = { reason: 'wrong_fact', tools: 'overtime_knowledge_search, overtime_request_stats', sources: 'https://overtime.example/handbook/overtime-policy#monthly-cap', lang: 'en' }

before(async () => { env = await startWithPeople({ webBase: 'https://overtime.example' }) })
after(() => env?.srv.stop())

test('the AI records feedback for the employee it acts for: fixed reasons, tool names and source links only — no free text', async () => {
  const ai = await env.delegated(env.people.staff1)
  const r = await propose(ai, GOOD)
  assert.equal(r.status, 201, JSON.stringify(r.body))
  for (const bad of [
    { ...GOOD, note: 'the employee said: my manager Test staff2 is wrong' },
    { ...GOOD, reason: 'angry' },
    { ...GOOD, tools: 'overtime_knowledge_search; DROP TABLE' },
    { ...GOOD, sources: 'the policy says 45 hours' },
    { ...GOOD, lang: 'fr' },
  ]) {
    const x = await propose(ai, bad)
    assert.deepEqual([x.status, x.body.error], [400, 'invalid_payload'], JSON.stringify(bad))
  }
  assert.equal((await propose(await env.delegated(env.people.manager), { reason: 'not_found' })).status, 201)
  assert.equal((await env.call('GET', '/api/overtime-requests', { headers: env.people.admin.web })).body.overtimeRequests.length, 0, 'it changes no overtime data')
})

test('the Evals page lists it with the role, never the person; only administrators see or decide it', async () => {
  const fb = (await evals()).feedback
  assert.equal(fb.kind, KIND)
  assert.equal(fb.items.length, 2)
  const staffItem = fb.items.find((i) => i.role === 'staff')
  assert.deepEqual([staffItem.status, staffItem.reason, staffItem.tools, staffItem.sources, staffItem.lang], ['pending_review', 'wrong_fact', ['overtime_knowledge_search', 'overtime_request_stats'], [GOOD.sources], 'en'])
  assert.ok(!JSON.stringify(fb).includes(env.people.staff1.id), 'no employee ID on the page')
  for (const who of ['staff1', 'manager']) {
    assert.equal((await env.call('GET', '/api/agent/evals', { headers: env.people[who].web })).status, 403)
    assert.equal((await env.call('POST', `/api/agent/feedback/${staffItem.id}/confirm`, { headers: env.people[who].web })).status, 403)
  }
  const ai = await env.delegated(env.people.admin)
  assert.notEqual((await env.call('POST', `/api/agent/feedback/${staffItem.id}/confirm`, { headers: ai })).status, 200, 'not the AI')
})

test('confirm → an eval case draft (the question left for a person to write with fictional data); dismiss; each only once', async () => {
  const { items } = (await evals()).feedback
  const staffItem = items.find((i) => i.role === 'staff')
  const managerItem = items.find((i) => i.role === 'manager')
  const ok = await env.call('POST', `/api/agent/feedback/${staffItem.id}/confirm`, { headers: env.people.admin.web })
  assert.equal(ok.status, 200)
  const d = ok.body.feedback.draft
  assert.deepEqual([d.kind, d.lang, d.asker, d.tools.expect, d.answer.citeAny], ['answers', 'en', 'staff', ['overtime_knowledge_search', 'overtime_request_stats'], ['overtime-policy#monthly-cap']])
  assert.match(d.q, /^TODO/)
  // once a person writes the question and the fact, the draft is a valid case of this system's suite
  const filled = { ...d, q: 'How many overtime hours may I hold in one month?', answer: { ...d.answer, match: ['(^|[^0-9])45([^0-9]|$)'] } }
  assert.doesNotThrow(() => checkAgentSuite({ floors: { answers: 0.8 }, askers: { staff: { role: 'staff' } }, cases: [filled] }))
  assert.equal((await env.call('POST', `/api/agent/feedback/${staffItem.id}/confirm`, { headers: env.people.admin.web })).body.error, 'already_decided')
  const no = await env.call('POST', `/api/agent/feedback/${managerItem.id}/dismiss`, { headers: env.people.admin.web })
  assert.deepEqual([no.status, no.body.feedback.status, 'draft' in no.body.feedback], [200, 'rejected', false])
  assert.equal((await env.call('POST', '/api/agent/feedback/00000000-0000-4000-8000-000000000000/confirm', { headers: env.people.admin.web })).status, 404)
})
