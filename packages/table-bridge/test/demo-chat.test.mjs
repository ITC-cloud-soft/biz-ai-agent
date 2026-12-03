// demo/chat.mjs (pnpm try:chat): the pieces that decide what a newcomer sees — the DSH URL found in its launch line, whether a
// model key is there (without reading it out), and the next steps (Slack first, then try.mjs link / add).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasModelKey, launchUrl, nextSteps } from '../demo/chat.mjs'

test('launchUrl: the owner URL from DSH\'s launch line, nothing from other lines', () => {
  assert.equal(launchUrl('[i] 12:00 dsh web: http://127.0.0.1:3280/?token=abc123\n'), 'http://127.0.0.1:3280/?token=abc123')
  assert.equal(launchUrl('loading plugins …'), undefined)
})

test('hasModelKey: the environment, the settings file or a .env — never the value', () => {
  const home = mkdtempSync(join(tmpdir(), 'tb-chat-'))
  try {
    assert.equal(hasModelKey({ home, env: {} }), false)
    assert.equal(hasModelKey({ home, env: { DEEPSEEK_API_KEY: 'sk-x' } }), true)
    writeFileSync(join(home, '.credentials.yaml'), 'DEEPSEEK_API_KEY: \n')
    assert.equal(hasModelKey({ home, env: {} }), false, 'an empty value is no key')
    writeFileSync(join(home, '.credentials.yaml'), 'DEEPSEEK_API_KEY: sk-x\n')
    assert.equal(hasModelKey({ home, env: {} }), true)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('nextSteps: the URL, Slack first, the try.mjs commands, the model key only when missing', () => {
  const repo = join(tmpdir(), 'repo')
  const lines = nextSteps({ url: 'http://127.0.0.1:3280/?token=t', home: join(repo, '.dsh-home-quickstart'), modelKey: false, repo }).join('\n')
  assert.match(lines, /^ {2}http:\/\/127\.0\.0\.1:3280\/\?token=t$/m)
  assert.match(lines, /IM bots → Slack → Start setup → Copy manifest/)
  assert.match(lines, /try\.mjs link amy/)
  assert.match(lines, /try\.mjs add amy/)
  assert.match(lines, /Settings → Models/)
  assert.match(lines, /Logs: \.dsh-home-quickstart[\\/]dsh\.log/)
  assert.doesNotMatch(nextSteps({ url: 'u', home: repo, modelKey: true, repo }).join('\n'), /Settings → Models/)
})
