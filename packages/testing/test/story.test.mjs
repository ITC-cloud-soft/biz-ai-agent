// The demo transcript (e2e/story.mjs): cards are their own framed block, never part of the AI's text bubble; replies sit
// before the next message a person sent in the same millisecond.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardLines, messageBlocks, storyLines } from '../e2e/story.mjs'

const card = {
  type: 'flex',
  altText: '【承認のお願い】修理依頼',
  contents: {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', contents: [
        { type: 'text', text: '【承認のお願い】修理依頼' },
        { type: 'box', layout: 'vertical', contents: [
          { type: 'box', layout: 'baseline', contents: [{ type: 'text', text: '依頼ID' }, { type: 'text', text: '17200404' }] },
          { type: 'box', layout: 'baseline', contents: [{ type: 'text', text: '見積額' }, { type: 'text', text: '12000円' }] },
        ] },
        { type: 'text', text: 'お疲れさまです。修理依頼の承認をお願いします。\n▶ お願いしたいこと：内容を確認してください。' },
      ],
    },
    footer: {
      type: 'box', layout: 'vertical', contents: [
        { type: 'button', action: { type: 'postback', label: '承認', data: 'a' } },
        { type: 'button', action: { type: 'postback', label: '差戻', data: 'r' } },
        { type: 'text', text: '— 設備点検 AI 秘書' },
      ],
    },
  },
}

test('cardLines: rows of a card are "label：value", body text keeps its lines, buttons come last', () => {
  assert.deepEqual(cardLines(card), [
    '【承認のお願い】修理依頼', '依頼ID：17200404', '見積額：12000円',
    'お疲れさまです。修理依頼の承認をお願いします。', '▶ お願いしたいこと：内容を確認してください。',
    '— 設備点検 AI 秘書', '[ 承認 ] [ 差戻 ]',
  ])
  assert.deepEqual(cardLines({ type: 'flex', altText: 'alt only', contents: { type: 'bubble' } }), ['alt only'])
})

test('messageBlocks: text chunks form one bubble; a card in the same API call is a separate block', () => {
  const blocks = messageBlocks([{ type: 'text', text: '前半' }, { type: 'text', text: '後半' }, card, { type: 'image' }])
  assert.deepEqual(blocks.map((b) => b.kind), ['text', 'card', 'other'])
  assert.deepEqual(blocks[0].lines, ['前半', '後半'])
  assert.ok(!blocks[0].lines.some((l) => /承認のお願い/.test(l)), 'no card text in the text bubble')
})

test('storyLines: a reply and a card sent together are two blocks; a tie in time puts the reply before the next message', () => {
  const users = { manager: 'Umanager' }
  const said = [
    { at: 100, who: 'manager', text: 'リンクの確認', replyToken: 't1' },
    { at: 200, who: 'manager', text: '日報も見せて', replyToken: 't2' }, // sent in the same millisecond the reply to t1 arrived
  ]
  const lineLog = [
    { kind: 'loading', at: 150 },
    { kind: 'reply', replyToken: 't1', at: 200, messages: [{ type: 'text', text: '点検一覧はこちらです。' }, card] },
    { kind: 'reply', replyToken: 't2', at: 300, messages: [{ type: 'text', text: 'この会話では使えません。' }] },
    { kind: 'push', to: 'Uother', at: 310, messages: [{ type: 'text', text: 'not in this story' }] },
  ]
  const text = storyLines({ said, lineLog, users }).join('\n')
  const at = (s) => text.indexOf(s)
  assert.ok(at('リンクの確認') < at('点検一覧はこちらです。'))
  assert.ok(at('点検一覧はこちらです。') < at('日報も見せて'), 'the reply comes before the next message of the same millisecond')
  assert.ok(at('日報も見せて') < at('この会話では使えません。'))
  // the answer bubble ends before the card block starts
  const bubble = text.slice(at('点検一覧はこちらです。'), at('┌'))
  assert.ok(!/承認のお願い|依頼ID/.test(bubble), 'no card text in the answer bubble')
  assert.match(text, /AI 社員 ▶ manager（設備責任者）  ［カード］\n {4}┌─+\n {4}│ 【承認のお願い】修理依頼/)
  assert.ok(!text.includes('not in this story'))
})
