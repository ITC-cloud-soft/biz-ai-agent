// The AI employee's profile page preview in the business system's language: the same text as @dsh-bridge/dsh-core
// renderPersona / signatureOf with the manifest's system.locale (ja default, en, zh, any other language → en). Fictional data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PERSONA_MESSAGES, nicknameOf, renderPersona, signatureOf } from '@dsh-bridge/dsh-core'
import { FIXED_RULES_PREVIEW, nicknamePreview, personaPreview, previewLocale, signaturePreview } from '../src/core/index.ts'

const FULL = {
  nickname: 'Sakura', firstPerson: 'I', tone: { preset: 'soft', note: 'warm endings' },
  company: 'A fictional trading company.\n\n\n\nWeekdays 9 to 18.', personality: 'calm,\nchecks ahead', background: 'an AI employee of the office',
  examples: ['Good morning. There are 12 requests today.', '  ', 'Understood.'], agents: { billing: { nickname: 'Haru', personality: 'good with numbers' }, empty: {} },
}

test('preview = dsh-core in every language', () => {
  const profiles = [FULL, { nickname: '小樱' }, { nickname: '  ' }, null, { ...FULL, tone: { preset: 'unknown' } }, { nickname: 'x'.repeat(40), company: 'y'.repeat(3000), examples: ['a', 'b', 'c', 'd'] }]
  for (const locale of [undefined, '', 'ja-JP', 'en-US', 'en', 'zh-CN', 'zh_TW', 'ko-KR', 'fr']) {
    for (const profile of profiles) {
      for (const agentId of [undefined, 'billing', 'empty', 'none']) {
        for (const appName of ['', 'Purchase Requests']) {
          for (const rules of [true, false]) {
            assert.equal(personaPreview({ profile, agentId, appName, rules, locale }), renderPersona({ profile, agentId, appName, rules, locale }), JSON.stringify({ locale, agentId, appName, rules }))
          }
        }
        assert.equal(nicknamePreview(profile, agentId), nicknameOf(profile, agentId))
      }
    }
    for (const [a, n] of [['Purchase Requests', 'Sakura'], ['采购申请', ''], ['', 'Sakura'], [undefined, undefined], ['  ', '  Haru  ']]) {
      assert.equal(signaturePreview(a, n, locale), signatureOf(a, n, { locale }), JSON.stringify({ locale, a, n }))
    }
  }
})

test('previewLocale and the fixed rules', () => {
  assert.equal(previewLocale(), 'ja')
  assert.equal(previewLocale('en-GB'), 'en')
  assert.equal(previewLocale('zh-Hans'), 'zh')
  assert.equal(previewLocale('ko'), 'en')
  assert.deepEqual([...FIXED_RULES_PREVIEW], [...PERSONA_MESSAGES.ja.rules])
  assert.equal(signaturePreview('Purchase Requests', 'Sakura', 'en-US'), '— Sakura (Purchase Requests AI assistant)')
  assert.match(personaPreview({ profile: { nickname: '小樱' }, appName: '采购申请', locale: 'zh-CN' }), /^## 必须遵守的规则/)
})
