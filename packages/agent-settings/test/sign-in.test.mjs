// The sign-in page: the screen's look for the system's own login; no open redirect, no inline code without this response's nonce.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { langFromCookie, pickLang, redirectToSignIn, safeNext, signInPage } from '../src/index.mjs'
import { settingsShell } from '../src/screen.mjs'

test('the sign-in page: its language, the system name escaped, the nonce in the CSP and on its only script and style', () => {
  const { html, headers } = signInPage({ lang: 'zh', system: { name: 'A&B <x>' }, next: '/me/sns' })
  assert.match(html, /<html lang="zh-CN">[\s\S]*<title>登录 — A&amp;B &lt;x&gt;<\/title>/)
  assert.doesNotMatch(html, /<x>/)
  const nonce = headers['content-security-policy'].match(/script-src 'nonce-([^']+)'/)[1]
  assert.equal(html.match(/<script nonce="([^"]+)">/)[1], nonce)
  assert.equal(html.match(/<style nonce="([^"]+)">/)[1], nonce)
  assert.equal((html.match(/<script(?![^>]*type="application\/json")/g) ?? []).length, 1, 'one script, nothing external')
  assert.match(html, /"next":"\/me\/sns"/)
  assert.notEqual(signInPage().headers['content-security-policy'], headers['content-security-policy'], 'a new nonce per response')
  assert.match(signInPage({ acceptLanguage: 'en-US,en;q=0.9' }).html, /<html lang="en">[\s\S]*Sign in/)
  assert.match(signInPage({ lang: 'ja' }).html, /サインイン/)
})

test('only a path on this site is a destination', () => {
  for (const bad of ['https://evil.example', '//evil.example', '/' + String.fromCharCode(92) + 'evil.example', 'javascript:alert(1)', '/a"b', '', null]) assert.equal(safeNext(bad), '/agent-settings', String(bad))
  assert.equal(safeNext('/me/sns?lang=en'), '/me/sns?lang=en')
  assert.match(signInPage({ next: '//evil.example' }).html, /"next":"\/agent-settings"/)
})

test('a browser without a session on a screen goes to the sign-in page and back; anything else passes', async () => {
  const run = async (method, url, accept, user) => {
    const res = { status: 0, headers: {}, writeHead(s, h) { this.status = s; this.headers = h }, end() {} }
    const done = await redirectToSignIn({ method, url, headers: { accept } }, res, { authenticate: async () => user })
    return { done, ...res }
  }
  const r = await run('GET', '/me/sns?lang=en', 'text/html,*/*', null)
  assert.equal(r.done, true)
  assert.equal(r.status, 302)
  assert.equal(r.headers.location, '/login?lang=en&next=%2Fme%2Fsns%3Flang%3Den')
  assert.equal((await run('GET', '/agent-settings', 'text/html', { user: {} })).done, false, 'signed in')
  assert.equal((await run('GET', '/api/agent/settings', 'text/html', null)).done, false, 'not a screen')
  assert.equal((await run('GET', '/agent-settings', 'application/json', null)).done, false, 'an API client gets its 401')
  assert.equal((await run('POST', '/agent-settings', 'text/html', null)).done, false)
  const res = { status: 0, headers: {}, writeHead(s, h) { this.status = s; this.headers = h }, end() {} }
  assert.equal(await redirectToSignIn({ method: 'GET', url: '/handbook/leave-policy', headers: { accept: 'text/html' } }, res, { authenticate: async () => null, paths: ['/agent-settings', /^\/handbook\//] }), true, 'a RegExp covers a screen with an id')
  assert.equal(res.headers.location, '/login?next=%2Fhandbook%2Fleave-policy')
})

test('a language picked on the sign-in page is the language of the settings screen afterwards (agent_lang cookie)', () => {
  const picked = signInPage({ lang: 'en', acceptLanguage: 'ja,en;q=0.5', next: '/agent-settings' })
  assert.match(picked.html, /<html lang="en">/)
  const setCookie = picked.headers['set-cookie']
  assert.match(setCookie, /^agent_lang=en; Path=\/; Max-Age=\d+; SameSite=Lax; HttpOnly$/)
  assert.equal(signInPage({ acceptLanguage: 'en' }).headers['set-cookie'], undefined, 'nothing picked: nothing remembered')
  assert.equal(signInPage({ lang: 'fr' }).headers['set-cookie'], undefined, 'only a supported language')
  // the browser comes back with the cookie (and its Accept-Language still says Japanese): the screens answer in English
  const cookie = `lr_session=abc; ${setCookie.split(';')[0]}`
  const cfg = (html) => JSON.parse(/<script type="application\/json" id="agent-settings-config">([^<]*)<\/script>/.exec(html)[1])
  assert.equal(cfg(settingsShell({ acceptLanguage: 'ja', cookie, user: { id: 'u1', role: 'admin' } })).lang, 'en')
  assert.match(settingsShell({ acceptLanguage: 'ja', cookie, mode: 'me' }), /<html lang="en">[\s\S]*<title>SNS link<\/title>/)
  assert.match(signInPage({ acceptLanguage: 'ja', cookie }).html, /<html lang="en">/, 'the sign-in page remembers it too')
  assert.equal(pickLang('zh', 'ja', cookie), 'zh', '?lang= (a new choice) wins over the remembered one')
  assert.equal(pickLang(null, 'zh', 'agent_lang=xx'), 'zh', 'an unknown value is ignored')
  assert.equal(langFromCookie('a=1; agent_lang=ja'), 'ja')
  assert.equal(langFromCookie(undefined), null)
})
