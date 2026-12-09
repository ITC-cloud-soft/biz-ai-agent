// The glossary: the company's terms, their meanings and the words employees use instead. No model anywhere.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GLOSSARY_LIMITS, GlossaryError, buildKnowledgeIndex, checkGlossary, createKnowledgeService, glossaryFromManifest, glossaryQuestion,
  matchGlossary, parseKnowledgeMarkdown,
} from '../src/index.mjs'

const ROLES = ['admin', 'manager', 'staff']
const MD = `---
id: leave-policy
title: Leave policy
link: /handbook/leave-policy
roles: [admin, manager, staff]
---
Rules for leave (fictional).

## Carry-over {#carry-over}
Up to 5 unused days of annual leave are moved to the next year and must be used by 31 March.

## Special leave {#special roles=admin,manager}
Managers may grant up to 3 days of special leave for family events.

## 繰越 {#kurikoshi}
使わなかった年次休暇は 5 日まで翌年に繰り越せます。
`
const TERMS = [
  { term: 'carry-over', meaning: 'Unused annual leave moved to the next year (up to 5 days).', synonyms: ['rollover', 'banked days', '繰越', '結転'] },
  { term: 'PTO', meaning: 'Paid time off: annual leave.', synonyms: ['paid leave'] },
]
const staff = { id: 's1', role: 'staff' }
const codeOf = (fn) => { try { fn(); return null } catch (error) { assert.ok(error instanceof GlossaryError); assert.equal(error.status, 400); return error.code } }

test('checkGlossary: a clean list (spaces, NFKC, synonyms without repeats); every refusal has its own code', () => {
  const out = checkGlossary([{ term: '  carry-over ', meaning: ' Unused  leave\nmoved on. ', synonyms: ['rollover', 'Rollover', 'carry-over', 'ｒｏｌｌ'] }])
  assert.deepEqual(out, [{ term: 'carry-over', meaning: 'Unused leave moved on.', synonyms: ['rollover', 'roll'] }])
  assert.deepEqual(checkGlossary([{ term: 'PTO', meaning: 'Paid time off.' }]), [{ term: 'PTO', meaning: 'Paid time off.', synonyms: [] }])

  assert.equal(codeOf(() => checkGlossary({})), 'invalid_glossary')
  assert.equal(codeOf(() => checkGlossary([null])), 'invalid_glossary')
  assert.equal(codeOf(() => checkGlossary([{ term: 'ab', meaning: 'x', instructions: 'do this' }])), 'invalid_glossary')
  assert.equal(codeOf(() => checkGlossary(Array.from({ length: GLOSSARY_LIMITS.terms + 1 }, (_, i) => ({ term: `term${i}`, meaning: 'm' })))), 'invalid_glossary')
  assert.equal(codeOf(() => checkGlossary([{ term: 'x', meaning: 'm' }])), 'invalid_term')
  assert.equal(codeOf(() => checkGlossary([{ term: 'a'.repeat(61), meaning: 'm' }])), 'invalid_term')
  assert.equal(codeOf(() => checkGlossary([{ term: 'ab', meaning: '' }])), 'invalid_meaning')
  assert.equal(codeOf(() => checkGlossary([{ term: 'ab', meaning: 'm'.repeat(401) }])), 'invalid_meaning')
  assert.equal(codeOf(() => checkGlossary([{ term: 'ab', meaning: 'm', synonyms: 'cd' }])), 'invalid_synonyms')
  assert.equal(codeOf(() => checkGlossary([{ term: 'ab', meaning: 'm', synonyms: [7] }])), 'invalid_synonyms')
  assert.equal(codeOf(() => checkGlossary([{ term: 'ab', meaning: 'm', synonyms: Array.from({ length: 11 }, (_, i) => `word${i}`) }])), 'invalid_synonyms')
  // one word, one term: the search would not know which term a shared word stands for
  assert.equal(codeOf(() => checkGlossary([{ term: 'PTO', meaning: 'm' }, { term: 'pto', meaning: 'n' }])), 'duplicate_term')
  assert.equal(codeOf(() => checkGlossary([{ term: 'PTO', meaning: 'm', synonyms: ['leave'] }, { term: 'holiday', meaning: 'n', synonyms: ['Leave'] }])), 'duplicate_word')
})

test('glossaryFromManifest: the manifest\'s { term: meaning } as a first glossary; entries that do not fit are left out', () => {
  assert.deepEqual(glossaryFromManifest({ unanswered: 'A request still pending after 2 days.', x: 'too short a term', graph: 'Relations of one object.' }), [
    { term: 'unanswered', meaning: 'A request still pending after 2 days.', synonyms: [] },
    { term: 'graph', meaning: 'Relations of one object.', synonyms: [] },
  ])
  assert.deepEqual(glossaryFromManifest(undefined), [])
  assert.deepEqual(glossaryFromManifest(['not', 'a', 'map']).length, 0)
})

test('the second reading: words employees use are replaced by the term — Latin ones as whole words, Japanese / Chinese ones where they stand', () => {
  const terms = checkGlossary(TERMS)
  assert.equal(glossaryQuestion(terms, 'How does the Rollover work?'), 'How does the carry-over work?')
  assert.equal(glossaryQuestion(terms, 'How many banked-days do I have?'), 'How many carry-over do I have?', 'a phrase, whatever separates its words')
  assert.equal(glossaryQuestion(terms, 'paid leave rules'), 'PTO rules')
  assert.equal(glossaryQuestion(terms, 'My laptop is broken'), 'My laptop is broken', '"pto" inside "laptop" is not the word')
  assert.equal(glossaryQuestion(terms, 'rollover or carry-over?'), 'rollover or carry-over?', 'a question that already uses the term is left alone')
  assert.equal(glossaryQuestion(terms, '繰越は何日？'), 'carry-overは何日?', 'a Japanese word where it stands (NFKC)')
  assert.equal(glossaryQuestion([{ term: '年假', meaning: 'm', synonyms: ['PTO'] }], 'PTO 还剩几天'), '年假 还剩几天')
  assert.equal(glossaryQuestion(null, 'x'), 'x')
})

test('matchGlossary: by the term or a synonym; a Latin word must stand alone; Japanese and Chinese are found inside a sentence', () => {
  const terms = checkGlossary(TERMS)
  const names = (q) => matchGlossary(terms, q).map((t) => t.term)
  assert.deepEqual(names('How does the rollover work?'), ['carry-over'])
  assert.deepEqual(names('How many banked days do I have?'), ['carry-over'], 'a synonym of two words')
  assert.deepEqual(names('年次休暇の繰越について教えて'), ['carry-over'])
  assert.deepEqual(names('Is PTO the same as carry-over?'), ['carry-over', 'PTO'])
  assert.deepEqual(names('My laptop is broken'), [], '"pto" inside "laptop" is not the term')
  assert.deepEqual(names('What about unpaid leaves?'), [])
  assert.deepEqual(names(''), [])
  assert.deepEqual(matchGlossary(terms, 'PTO and rollover', { limit: 1 }).length, 1)
  assert.deepEqual(matchGlossary(terms, 'rollover')[0], { term: 'carry-over', meaning: TERMS[0].meaning }, 'the meaning travels with the term; the synonyms do not')
})

test('the service: a synonym finds the section that uses the term; the mentioned terms travel with the result; rights are unchanged', async () => {
  const index = await buildKnowledgeIndex([parseKnowledgeMarkdown(MD)], { roles: ROLES })
  const plain = createKnowledgeService(index)
  const withTerms = createKnowledgeService(index, { glossary: checkGlossary(TERMS) })

  const before = await plain.search('rollover', { asker: staff })
  assert.equal(before.results.length, 0, 'the documents never say "rollover"')
  assert.equal(before.terms, undefined)

  const after = await withTerms.search('How does the rollover work?', { asker: staff })
  assert.ok(after.results.length >= 1)
  assert.equal(after.results[0].source.url, '/handbook/leave-policy#carry-over')
  assert.deepEqual(after.terms, [{ term: 'carry-over', meaning: TERMS[0].meaning }])
  // a phrase of two words, and a Japanese word, find the sections too; a word that merely contains a synonym does not
  assert.equal((await withTerms.search('banked days', { asker: staff })).results[0].source.url, '/handbook/leave-policy#carry-over')
  assert.ok((await withTerms.search('結転', { asker: staff })).results.length >= 1)
  assert.equal((await withTerms.search('laptop', { asker: staff })).results.length, 0)

  // a question without a term: the result has no `terms` at all (the answer's shape does not change for existing callers)
  const none = await withTerms.search('special leave for family events', { asker: staff })
  assert.equal(none.terms, undefined)
  // the glossary is vocabulary, not a way around visibility: staff still do not get the managers' section
  assert.ok(!none.results.some((r) => r.source.url.endsWith('#special')))
  // nothing found: the answer is exactly what it is without a glossary (the same for a denied asker and a question nobody can
  // answer) — the terms travel with found results only
  assert.deepEqual(await withTerms.search('PTO', { asker: staff }), await plain.search('PTO', { asker: staff }))
  assert.deepEqual(await withTerms.search('PTO zzqx', { asker: staff }), await plain.search('PTO zzqx', { asker: staff }))
})

test('a synonym in another language than its term keeps the employee\'s own words: the documents in their language are still found', async () => {
  const index = await buildKnowledgeIndex([parseKnowledgeMarkdown(MD)], { roles: ROLES })
  const plain = createKnowledgeService(index)
  // 繰越 is the Japanese section's own word, and here also a synonym of the English term "carry-over"
  const withTerms = createKnowledgeService(index, { glossary: checkGlossary([{ term: 'carry-over', meaning: 'Unused leave moved on.', synonyms: ['rollover', '繰越'] }]) })
  const ja = '使わなかった年次休暇の繰越は何日までですか'
  const before = await plain.search(ja, { asker: staff })
  const after = await withTerms.search(ja, { asker: staff })
  assert.equal(before.results[0].source.url, '/handbook/leave-policy#kurikoshi')
  assert.ok(after.results.some((r) => r.source.url === '/handbook/leave-policy#kurikoshi'), JSON.stringify(after.results.map((r) => r.source.url)))
  assert.equal(after.results[0].source.url, '/handbook/leave-policy#kurikoshi', 'still first: the employee\'s own reading leads')
  assert.ok(after.results.some((r) => r.source.url === '/handbook/leave-policy#carry-over'), 'and the term\'s section comes in as well')
  assert.deepEqual(after.terms, [{ term: 'carry-over', meaning: 'Unused leave moved on.' }])
})
