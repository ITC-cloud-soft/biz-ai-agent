// The glossary on the running pilot, over HTTP: administrators keep the company's terms; the knowledge search uses them (a word
// employees say instead of the documents' word finds the section) and hands the mentioned terms to the AI employee's tool.
// No model anywhere.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ERROR_CODES, errorMessage } from '@dsh-bridge/agent-settings'
import { startWithPeople } from './helpers.mjs'

const MEANING = 'Unused annual leave that is moved to the next year (at most 5 days, to be used by 31 March).'
const TERMS = [
  { term: 'carry-over', meaning: MEANING, synonyms: ['rollover', 'banked days'] },
  { term: 'PTO', meaning: 'Paid time off: the company calls it annual leave.', synonyms: [] },
]
let env
let dir
const admin = () => env.people.admin.web
const getGlossary = (headers = admin()) => env.call('GET', '/api/agent/glossary', { headers })
const putGlossary = (terms, headers = admin()) => env.call('PUT', '/api/agent/glossary', { headers, body: { terms } })
const search = (headers, q) => env.call('GET', `/bridge/v1/knowledge/search?q=${encodeURIComponent(q)}&limit=3`, { headers })

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'leave-glossary-test-'))
  env = await startWithPeople({ dataDir: dir, webBase: 'https://leave.example' })
})
after(async () => {
  await env?.srv.stop()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('before anything is saved the glossary is the manifest\'s own (no synonyms yet); nothing is written', async () => {
  const r = await getGlossary()
  assert.equal(r.status, 200)
  assert.equal(r.body.glossary.source, 'manifest')
  assert.deepEqual(r.body.glossary.terms.map((t) => t.term), ['unanswered', 'graph', 'knowledge'])
  assert.ok(r.body.glossary.terms.every((t) => t.synonyms.length === 0))
  assert.equal(r.body.glossary.limits.terms, 300)
  assert.equal(existsSync(join(dir, 'glossary.json')), false)
})

test('administrators only: staff, managers, the service and the AI (a delegation) cannot read or change the glossary', async () => {
  for (const who of ['staff1', 'manager']) {
    assert.equal((await getGlossary(env.people[who].web)).status, 403, who)
    assert.equal((await putGlossary(TERMS, env.people[who].web)).status, 403, who)
  }
  const ai = await env.delegated(env.people.admin)
  assert.notEqual((await getGlossary(ai)).status, 200, 'not even the administrator\'s own delegation')
  assert.notEqual((await putGlossary(TERMS, ai)).status, 200)
  assert.equal((await getGlossary({})).status, 401)
  assert.equal(existsSync(join(dir, 'glossary.json')), false)
})

test('a word the documents never use finds nothing — until the glossary says which term it stands for', async () => {
  const staff = env.people.staff1.web
  const before1 = await search(staff, 'rollover')
  assert.equal(before1.body.found, false)
  assert.equal(before1.body.terms, undefined)

  const saved = await putGlossary(TERMS)
  assert.equal(saved.status, 200)
  assert.equal(saved.body.glossary.source, 'saved')
  assert.deepEqual(saved.body.glossary.terms, TERMS)
  assert.equal(saved.body.knowledge.state, 'ready')
  assert.equal(saved.body.knowledge.reason, 'glossary')
  assert.equal(JSON.parse(readFileSync(join(dir, 'glossary.json'), 'utf8')).updatedBy, String(env.people.admin.id))

  const after1 = await search(staff, 'rollover')
  assert.equal(after1.body.found, true)
  assert.equal(after1.body.results[0].source.url, 'https://leave.example/handbook/leave-policy#carry-over')
  assert.deepEqual(after1.body.terms, [{ term: 'carry-over', meaning: MEANING }], 'the term and its meaning; never the synonym list')

  // the AI employee (a delegation of the same employee) gets the same answer and the same terms
  const ai = await search(await env.delegated(env.people.staff1), 'banked days')
  assert.equal(ai.status, 200)
  assert.deepEqual(ai.body.terms, [{ term: 'carry-over', meaning: MEANING }])
  // a question without a term keeps the old shape
  assert.equal((await search(staff, 'How many days of annual leave do I get?')).body.terms, undefined)
  // "compare by role" on the settings screen shows the terms too
  const preview = await env.call('GET', `/api/agent/knowledge/preview?q=${encodeURIComponent('banked days')}&role=staff`, { headers: admin() })
  assert.deepEqual(preview.body.terms, [{ term: 'carry-over', meaning: MEANING }])
  // nothing found: exactly the answer a system without a glossary gives, even when the question names a term
  const nothing = await search(staff, 'PTO zzqx')
  assert.deepEqual(nothing.body, { ok: true, query: 'PTO zzqx', found: false, results: [] })
})

test('the glossary is vocabulary, not a way around visibility: a synonym for a managers-only section still shows staff nothing of it', async () => {
  const r = await putGlossary([...TERMS, { term: 'approval', meaning: 'A manager\'s decision on a leave request.', synonyms: ['sign-off'] }])
  assert.equal(r.status, 200)
  const forStaff = await search(env.people.staff1.web, 'sign-off rules')
  const forManager = await search(env.people.manager.web, 'sign-off rules')
  const staffUrls = (forStaff.body.results ?? []).map((x) => x.source.url)
  const managerUrls = (forManager.body.results ?? []).map((x) => x.source.url)
  assert.ok(managerUrls.some((u) => u.includes('/handbook/manager-handbook')), `the manager finds the managers' handbook: ${managerUrls.join(' ')}`)
  assert.ok(!staffUrls.some((u) => u.includes('/handbook/manager-handbook')), 'staff do not')
  assert.deepEqual(forManager.body.terms, [{ term: 'approval', meaning: 'A manager\'s decision on a leave request.' }])
  // staff: the term only if something they may read was found; and then it is the same vocabulary
  if (forStaff.body.found) assert.deepEqual(forStaff.body.terms, forManager.body.terms)
  else assert.equal('terms' in forStaff.body, false)
})

test('refusals keep the saved glossary: a wrong shape, a word used twice, personal data (nothing of it is stored)', async () => {
  const before2 = (await getGlossary()).body.glossary
  const cases = [
    [{ terms: 'carry-over' }, 'invalid_glossary'],
    [{ terms: TERMS, note: 'x' }, 'invalid_glossary'],
    [{ terms: [{ term: 'x', meaning: 'm' }] }, 'invalid_term'],
    [{ terms: [{ term: 'PTO', meaning: '' }] }, 'invalid_meaning'],
    [{ terms: [{ term: 'PTO', meaning: 'm', synonyms: ['a'] }] }, 'invalid_synonyms'],
    [{ terms: [{ term: 'PTO', meaning: 'm' }, { term: 'pto', meaning: 'n' }] }, 'duplicate_term'],
    [{ terms: [{ term: 'PTO', meaning: 'm', synonyms: ['leave'] }, { term: 'holiday', meaning: 'n', synonyms: ['leave'] }] }, 'duplicate_word'],
    [{ terms: [{ term: 'payroll contact', meaning: 'Write to payroll.person@example.com for questions.' }] }, 'glossary_personal_data'],
    [{ terms: [{ term: 'leave desk', meaning: 'Ask Test staff2 on the second floor.' }] }, 'glossary_personal_data'],
  ]
  for (const [body, code] of cases) {
    const r = await env.call('PUT', '/api/agent/glossary', { headers: admin(), body })
    assert.equal(r.status, 400, code)
    assert.equal(r.body.error, code)
    for (const lang of ['ja', 'en', 'zh']) assert.ok(errorMessage(code, lang), `${code} has a sentence in ${lang}`)
    assert.ok(ERROR_CODES.includes(code))
  }
  assert.deepEqual((await getGlossary()).body.glossary, before2)
  const file = readFileSync(join(dir, 'glossary.json'), 'utf8')
  assert.doesNotMatch(file, /payroll\.person|Test staff2/)
})

test('an emptied glossary is a glossary too (the manifest\'s terms do not come back); a restart reads the saved file', async () => {
  assert.equal((await putGlossary([])).status, 200)
  const r = await getGlossary()
  assert.equal(r.body.glossary.source, 'saved')
  assert.deepEqual(r.body.glossary.terms, [])
  assert.equal((await search(env.people.staff1.web, 'rollover')).body.found, false)

  assert.equal((await putGlossary(TERMS)).status, 200)
  const again = await startWithPeople({ dataDir: dir, webBase: 'https://leave.example' })
  try {
    const g = await again.call('GET', '/api/agent/glossary', { headers: again.people.admin.web })
    assert.equal(g.body.glossary.source, 'saved')
    assert.deepEqual(g.body.glossary.terms, TERMS)
    const s = await again.call('GET', `/bridge/v1/knowledge/search?q=${encodeURIComponent('rollover')}`, { headers: again.people.staff1.web })
    assert.equal(s.body.found, true)
    assert.deepEqual(s.body.terms, [{ term: 'carry-over', meaning: MEANING }])
  } finally {
    await again.srv.stop()
  }
})
