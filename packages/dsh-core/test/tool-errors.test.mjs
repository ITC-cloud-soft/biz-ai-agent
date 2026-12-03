// A failed business tool gives the model one plain sentence (never HTTP codes, error codes, paths or application ids); the
// technical detail goes to the log. The answer filter's net removes raw errors an answer still quotes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { format } from 'node:util'
import {
  BridgeHttpError, BridgeProtocolError, BridgeUnreachableError, classifyToolError, createBusinessApi, createToolRequester, defineTool, guardTool,
  scrubRawErrors, toolErrorSentence, toolFailure,
} from '../src/index.js'
import { startFakeApi } from './helpers.mjs'

const RAW = /HTTP \d{3}|delegation_not_permitted|\/api\/|equipment-inspection|not allowed|failed with/

function recorder() {
  const lines = []
  const at = (level) => (...args) => lines.push({ level, text: format(...args) })
  return { lines, logger: { info: at('info'), warn: at('warn'), debug() {} } }
}

test('classifyToolError: business API status / kind, gate denials, and the tool\'s own argument messages', () => {
  const http = (status, code = '') => new BridgeHttpError(`x API GET /a failed with HTTP ${status}`, { status, code })
  assert.equal(classifyToolError(http(403, 'delegation_not_permitted')), 'forbidden')
  assert.equal(classifyToolError(http(401)), 'forbidden')
  assert.equal(classifyToolError(http(404)), 'not_found')
  assert.equal(classifyToolError(http(422, 'invalid_due_on')), 'invalid')
  assert.equal(classifyToolError(http(429)), 'busy')
  assert.equal(classifyToolError(http(503)), 'unavailable')
  assert.equal(classifyToolError(new BridgeUnreachableError('could not reach')), 'unavailable')
  assert.equal(classifyToolError(new BridgeProtocolError('speaks 2')), 'unavailable')
  // a wrapped error (toolError keeps status / code) and a cause chain
  assert.equal(classifyToolError(Object.assign(new Error('t: …'), { status: 403, code: 'role_not_permitted', kind: 'http' })), 'forbidden')
  assert.equal(classifyToolError(new Error('outer', { cause: http(404) })), 'not_found')
  // the gate tags its refusals
  assert.equal(classifyToolError(Object.assign(new Error('t: not allowed — …'), { denial: 'other_app' })), 'other_app')
  assert.equal(classifyToolError(Object.assign(new Error('t: not allowed — …'), { denial: 'group' })), 'group')
  // the tool's own message about its arguments stays for the model to correct its call
  assert.equal(classifyToolError(new Error('facility_get: "equipmentId" is required')), null)
})

test('toolFailure: the plain sentence in the business system\'s language; status / code / detail kept; detail logged without the query', () => {
  const raw = new BridgeHttpError('equipment-inspection API GET /api/inspections/overdue?name=Sato failed with HTTP 403 (delegation_not_permitted)', {
    status: 403, code: 'delegation_not_permitted', applicationId: 'equipment-inspection',
  })
  const wrapped = Object.assign(new Error(`facility_list_overdue: ${raw.message}`, { cause: raw }), { status: 403, code: raw.code, kind: 'http' })
  const { lines, logger } = recorder()
  const out = toolFailure('facility_list_overdue', wrapped, { locale: 'ja-JP', logger })
  assert.equal(out.message, 'この方の権限では、この情報は見られません。')
  assert.doesNotMatch(out.message, RAW)
  assert.deepEqual([out.status, out.code, out.toolFailure, out.applicationId], [403, 'delegation_not_permitted', 'forbidden', 'equipment-inspection'])
  assert.equal(out.detail, wrapped.message)
  assert.equal(out.cause, wrapped)
  assert.equal(lines.length, 1)
  assert.match(lines[0].text, /facility_list_overdue.*forbidden.*HTTP 403 \(delegation_not_permitted\)/)
  assert.ok(!lines[0].text.includes('Sato'), 'the query string (what the person asked for) is not logged')
  assert.equal(toolFailure('t', out), out, 'already translated')

  assert.equal(toolFailure('t', wrapped, { locale: 'en', logger }).message, 'This person is not allowed to see this information.')
  assert.equal(toolFailure('t', wrapped, { locale: 'zh-CN', logger }).message, '以此人的权限，无法查看这些信息。')
  assert.equal(toolFailure('t', wrapped, { access: 'propose', logger }).message, 'この方の権限では、この提案はできません。')
  assert.equal(toolFailure('t', new BridgeUnreachableError('could not reach x at http://10.0.0.5'), { logger }).message, toolErrorSentence('unavailable'))
  assert.equal(lines.at(-1).level, 'warn', 'an unreachable business system is a warning; a refusal is info')
  // gate denials: the group guide; a deployment's own hint is added; argument errors pass unchanged
  assert.equal(toolFailure('t', Object.assign(new Error('t: not allowed — group'), { denial: 'group' }), { logger }).message, '業務の内容は個別チャットでお尋ねください。')
  assert.equal(toolFailure('t', Object.assign(new Error('t: not allowed'), { denial: 'unlinked', hint: '設定 → SNS 連携から連携できます。' }), { logger }).message,
    `${toolErrorSentence('unlinked')}設定 → SNS 連携から連携できます。`)
  const arg = new Error('facility_get: "equipmentId" is required')
  assert.equal(toolFailure('facility_get', arg, { logger }), arg)
})

test('guardTool: the reported bug — a 403 from the business system reaches the model as one plain sentence', async () => {
  const api = await startFakeApi(() => ({ status: 403, body: { ok: false, error: 'delegation_not_permitted' } }))
  try {
    const app = {
      id: 'equipment-inspection', label: 'equipment-inspection API', manifest: () => ({ system: { locale: 'ja-JP' } }),
      api: createBusinessApi({ applicationId: 'equipment-inspection', label: 'equipment-inspection API', baseUrl: () => api.url, serviceToken: () => 'svc' }),
    }
    const requester = createToolRequester({ application: () => app })
    const gate = { authorize: async () => ({ mode: 'delegated', delegationToken: 'dlg', applicationId: app.id, cacheKey: 'k' }), forget() {} }
    const { lines, logger } = recorder()
    const tool = guardTool(gate, defineTool({
      name: 'facility_list_overdue', description: 'Read-only', execute: () => requester.requestJson('facility_list_overdue', '/api/inspections/overdue'),
    }), { application: () => app, logger })
    const error = await tool.execute({}, {}).then(() => null, (e) => e)
    assert.equal(error.message, 'この方の権限では、この情報は見られません。')
    assert.doesNotMatch(String(error), RAW, 'what DSH shows the model (`Error: <message>`)')
    assert.equal(error.status, 403)
    assert.match(lines.map((l) => l.text).join('\n'), /facility_list_overdue failed \(forbidden.*GET \/api\/inspections\/overdue failed with HTTP 403 \(delegation_not_permitted\)/)
    // a gate refusal: plain too, in English for an English business system
    const en = { ...app, manifest: () => ({ system: { locale: 'en-US' } }) }
    const refused = guardTool({ authorize: async () => { throw Object.assign(new Error('x: not allowed — this conversation belongs to application "a", not "b"'), { denial: 'other_app' }) } },
      defineTool({ name: 'facility_x', description: 'Read-only', execute: () => ({}) }), { application: () => en, logger })
    const e2 = await refused.execute({}, {}).then(() => null, (e) => e)
    assert.equal(e2.message, 'That business system cannot be used in this conversation.')
  } finally {
    await api.close()
  }
})

test('scrubRawErrors: the demo answers lose the quoted errors and keep the person\'s sentence', () => {
  const cases = [
    ['点検の一覧を取得できませんでした（Error: facility_list_overdue: equipment-inspection API GET /api/inspections/overdue failed with HTTP 403 (delegation_not_permitted)）',
      '点検の一覧を取得できませんでした'],
    ['日報のツールはこの会話では使えません（Error: example_app_list_reports: not allowed — this conversation belongs to application "equipment-inspection", not "example-app"）',
      '日報のツールはこの会話では使えません'],
    // the label DSH puts before a (plain) tool error
    ['点検の一覧を取得できませんでした（Error: この方の権限では、この情報は見られません。）', '点検の一覧を取得できませんでした（この方の権限では、この情報は見られません。）'],
    ['取得に失敗しました: HTTP 500 (internal_error) traceId: 4bf92f3577b34da6', '取得に失敗しました'],
    ['Error: facility_get: equipment-inspection API GET /api/x failed with HTTP 404', '業務システムで処理できませんでした。続くときは管理者にお知らせください。'],
  ]
  for (const [input, expected] of cases) {
    const { text, removed } = scrubRawErrors(input)
    assert.equal(text, expected, input)
    assert.ok(removed.length > 0)
    assert.doesNotMatch(text, RAW)
  }
  assert.equal(scrubRawErrors('Error: facility_get: GET /api/x failed with HTTP 404', { locale: 'en' }).text, toolErrorSentence('failed', { locale: 'en' }))
  // ordinary answers are untouched
  for (const ok of [
    '期限切れの点検は 1 件です（FE-002）。',
    '点検一覧は http://127.0.0.1:19741/ です。詳しくは （リンクを省きました） もどうぞ。',
    '【ご案内】点検の登録\n1. 「点検」→「登録」を押します。（担当者のみ）',
    'The report (due 12/10) is ready. 3 items need your review.',
  ]) assert.deepEqual(scrubRawErrors(ok), { text: ok, removed: [] }, ok)
  // multi-line: only the line with the raw error changes
  assert.equal(scrubRawErrors('1 件あります。\n詳細は取得できませんでした（HTTP 502）\n以上です。').text, '1 件あります。\n詳細は取得できませんでした\n以上です。')
})
