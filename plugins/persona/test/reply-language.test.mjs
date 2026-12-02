// bridge-persona tells the model which language to reply in: the business system's (manifest system.locale), after the
// persona section and also when no AI profile is set — so an en / zh system answers in its language although the preset's
// own persona text (profile/template) is Japanese. ja (and no manifest) add nothing: the prompt stays exactly as before.
// Fictional data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PERSONA_MESSAGES, createApplicationRegistry, replyLanguageOf } from '@dsh-bridge/dsh-core'
import { apply } from '../src/index.js'

const silent = { debug() {}, info() {}, warn() {}, error() {} }

const manifestFor = (id, locale) => ({
  bridge: 1,
  version: '2026-11-28',
  system: { id, name: id, locale, timezone: 'UTC' },
  roles: { staff: { label: 'Staff', scope: 'all', delegation: 'propose' } },
  events: { 'room.booked': { payload: ['roomId'], severity: 'info' } },
  tools: [],
})

function fakeBusiness(profiles) {
  return async (url) => {
    const u = new URL(url)
    const h = new Map([['bridge-protocol', '1'], ['etag', '"p1"']])
    const ok = u.pathname === '/bridge/v1/ai-profile' && u.host in profiles
    return {
      status: ok ? 200 : 404, ok, headers: { get: (k) => h.get(k.toLowerCase()) ?? null },
      text: async () => JSON.stringify(ok ? { ok: true, profile: profiles[u.host], version: 1, updatedAt: null } : { ok: false, error: 'not_found' }),
    }
  }
}

async function setup() {
  const registry = createApplicationRegistry({
    applications: [
      { id: 'room-booking', name: 'Room Booking', apiUrl: 'http://en.test', serviceToken: 'svc', default: true, bots: [{ platform: 'slack', botId: 'BE' }], manifest: manifestFor('room-booking', 'en-US') },
      { id: 'desk-booking', name: '工位预约', apiUrl: 'http://zh.test', serviceToken: 'svc', bots: [{ platform: 'slack', botId: 'BZ' }], manifest: manifestFor('desk-booking', 'zh-CN') },
      { id: 'seat-booking', name: '좌석 예약', apiUrl: 'http://ko.test', serviceToken: 'svc', bots: [{ platform: 'slack', botId: 'BK' }], manifest: manifestFor('seat-booking', 'ko-KR') },
      { id: 'daily-report', name: '日報', apiUrl: 'http://ja.test', serviceToken: 'svc', bots: [{ platform: 'slack', botId: 'BJ' }], manifest: manifestFor('daily-report', 'ja-JP') },
      { id: 'visit-log', name: '訪問記録', apiUrl: 'http://none.test', serviceToken: 'svc', bots: [{ platform: 'slack', botId: 'BN' }] },
    ],
    // en and ja have a profile; zh, ko and the application without a manifest have none (404)
    fetch: fakeBusiness({ 'en.test': { nickname: 'Sam' }, 'ja.test': { nickname: 'あおい' } }),
    logger: silent,
  })
  await registry.ensureManifests()
  await registry.refreshAiProfiles()
  const contexts = []
  const listeners = new Map()
  const ctx = {
    bridgeApps: registry,
    systemPrompt: { context: (c) => { contexts.push(c); return () => {} } },
    logger: () => silent,
    provide(k, v) { ctx[k] = v },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(fn)
      return () => listeners.get(event)?.delete(fn)
    },
    emit(event, ...args) { for (const fn of listeners.get(event) ?? []) fn(...args) },
  }
  apply(ctx, {})
  return (sessionId, botId) => {
    ctx.emit('dsh-im/inbound', { sessionId, source: { platform: 'slack', botId, userId: 'U1' }, text: 'hi' })
    return contexts[0].text({ agent: { session: { id: sessionId } } })
  }
}

test('en: the reply-language section follows the persona section', async () => {
  const prompt = await setup()
  const en = prompt('s-en', 'BE')
  assert.ok(en.startsWith('## Rules you always follow'))
  assert.ok(en.endsWith(`\n\n${PERSONA_MESSAGES.en.replyLanguage(null)}`))
  assert.match(en, /## Reply language\n- Reply in English, briefly\./)
})

test('zh / other languages: the section is there even without an AI profile', async () => {
  const prompt = await setup()
  assert.equal(prompt('s-zh', 'BZ'), '## 回复的语言\n- 用简体中文简洁地回复。对方用其他语言跟你说话时，用对方的语言回复。')
  assert.equal(prompt('s-ko', 'BK'), replyLanguageOf('ko-KR'))
  assert.match(prompt('s-ko', 'BK'), /in the language of the business system \(ko-KR\)/)
})

test('ja and no manifest: nothing is added (the preset\'s own rule says Japanese)', async () => {
  const prompt = await setup()
  const ja = prompt('s-ja', 'BJ')
  assert.ok(ja.startsWith('## 必ず守る規則'))
  assert.ok(!ja.includes('返答の言語'))
  assert.ok(!ja.includes('Reply language'))
  assert.equal(prompt('s-none', 'BN'), '')
})
