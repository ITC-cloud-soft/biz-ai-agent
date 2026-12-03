// dev/try-chat.mjs (npm run try:chat): the DSH launch line it waits for, whether a model key is there (never its value), and the
// next steps it prints (the admin's SNS page with Slack first, then staff1's link code).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasModelKey, launchUrl, nextSteps } from '../dev/try-chat.mjs'

test('try-chat: the launch line, the model key check, the next steps', () => {
  assert.equal(launchUrl('[i] dsh web: http://127.0.0.1:19750/dsh/?token=abc\n'), 'http://127.0.0.1:19750/dsh/?token=abc')
  assert.equal(launchUrl('loading plugins …'), undefined)

  const home = mkdtempSync(join(tmpdir(), 'pilot-chat-'))
  try {
    assert.equal(hasModelKey({ home, env: {} }), false)
    assert.equal(hasModelKey({ home, env: { DEEPSEEK_API_KEY: 'sk-x' } }), true)
    writeFileSync(join(home, '.credentials.yaml'), 'DEEPSEEK_API_KEY: sk-x\n')
    assert.equal(hasModelKey({ home, env: {} }), true)
  } finally { rmSync(home, { recursive: true, force: true }) }

  const root = join(tmpdir(), 'repo')
  const lines = nextSteps({ pilot: 'http://127.0.0.1:19750', home: join(root, '.dsh-home-pilot'), modelKey: false, root }).join('\n')
  assert.match(lines, /http:\/\/127\.0\.0\.1:19750\/login and sign in as admin/)
  assert.match(lines, /Start setup → Copy manifest/)
  assert.match(lines, /staff1 .*Issue a link code/)
  assert.match(lines, /set DEEPSEEK_API_KEY/)
  assert.match(lines, /Logs: \.dsh-home-pilot[\\/]dsh\.log/)
  assert.doesNotMatch(nextSteps({ pilot: 'p', home: root, modelKey: true, root }).join('\n'), /set DEEPSEEK_API_KEY/)
})
