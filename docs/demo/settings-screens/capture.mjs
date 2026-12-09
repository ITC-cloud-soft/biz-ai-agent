#!/usr/bin/env node
// Screenshots of the settings screen (/agent-settings) for the READMEs: docs/images/settings-<page>-<lang>.png.
// The pilot runs in this process with a temporary data directory and FICTIONAL settings (example.com endpoints, keys that are
// never sent anywhere — no model is called), so the pictures can be made again at any time:
//
//   node docs/demo/settings-screens/capture.mjs [--lang en|ja|zh|all]
//
// Needs, already installed (nothing is downloaded): playwright-core (PLAYWRIGHT_CORE = the package directory, or `playwright-core`
// resolvable from here) with a Chromium (CHROMIUM = an executable, when the package's own browser is not installed).
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '..', '..', '..')
const OUT = join(REPO, 'docs', 'images')
const argv = process.argv.slice(2)
const lang = argv.includes('--lang') ? argv[argv.indexOf('--lang') + 1] : 'all'
const LANGS = lang === 'all' ? ['en', 'ja', 'zh'] : [lang]
const VIEW = { width: 1360, height: 860 }

async function loadPlaywright() {
  const dir = process.env.PLAYWRIGHT_CORE
  if (dir) return import(pathToFileURL(join(dir, 'index.mjs')).href)
  return import(pathToFileURL(createRequire(import.meta.url).resolve('playwright-core')).href)
}

const { startServer } = await import(pathToFileURL(join(REPO, 'examples', 'leave-requests-knowledge', 'src', 'app.mjs')).href)
const SERVICE = 'capture-service-token-000000000000000'
const BFF = 'capture-bff-secret-00000000000000000000'
const dataDir = mkdtempSync(join(tmpdir(), 'settings-capture-'))
const srv = await startServer({
  serviceToken: SERVICE, bffSecret: BFF, dataDir, webBase: 'https://leave.example',
  // fictional: the key variables exist so the screen shows "set"; nothing calls a model
  agentEnv: { EXAMPLE_MODEL_KEY: 'not-a-real-key', EXAMPLE_BACKUP_KEY: 'not-a-real-key', AGENT_MODEL_GATEWAY_TOKEN: 'capture-gateway-token-0123456789abcdef', AGENT_EVALS_TOKEN: 'capture-evals-token-0123456789abcdef00' },
})
const call = async (method, path, { cookie, headers = {}, body } = {}) => {
  const res = await fetch(`${srv.base}${path}`, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`)
  return { data, headers: res.headers }
}
async function person(loginId, role) {
  await srv.app.createUser({ loginId, password: 'capture-password-1', role, displayName: `Sample ${loginId}` })
  const r = await call('POST', '/api/auth/login', { body: { loginId, password: 'capture-password-1' } })
  return r.headers.get('set-cookie').split(';')[0]
}

try {
  const admin = await person('admin', 'admin')
  await person('admin2', 'admin')
  const staff = await person('staff1', 'staff')
  const put = (body) => call('PUT', '/api/agent/settings', { cookie: admin, body })

  // models: a base model, a backup and failover (fictional endpoints)
  await put({ llm: { base: { kind: 'openai', baseUrl: 'https://models.example.com/v1', model: 'example-chat-model', apiKeyEnv: 'EXAMPLE_MODEL_KEY' } } })
  await put({ llm: { backup: { kind: 'openai', baseUrl: 'https://backup.example.net/v1', model: 'example-backup-model', apiKeyEnv: 'EXAMPLE_BACKUP_KEY' }, failover: { enabled: true, consent: true } } })
  // the glossary, a retrieval-eval run, two agent-eval reports, one piece of answer feedback (through a staff member's delegation)
  await call('PUT', '/api/agent/glossary', { cookie: admin, body: { terms: [
    { term: 'carry-over', meaning: 'Unused annual leave moved to the next year (up to 5 days, used by 31 March).', synonyms: ['rollover', 'banked days'] },
    { term: 'annual leave', meaning: 'Paid days off: 20 a year for full-time staff.', synonyms: ['PTO', 'paid leave', 'vacation days'] },
    { term: 'unanswered', meaning: 'A leave request still pending 2 days after it was made.', synonyms: ['overdue request'] },
  ] } })
  await call('POST', '/api/agent/evals/knowledge/run', { cookie: admin })
  const report = (model, modelUrl, passed) => ({ model, modelUrl, ok: passed >= 18, suite: 'evals/agent.evals.json', total: { cases: 20, passed, passRate: passed / 20, leaks: 0 }, byKind: { tools: { cases: 9, passed: Math.min(9, passed - 9), passRate: Math.min(9, passed - 9) / 9, leaks: 0 }, answers: { cases: 8, passed: 8, passRate: 1, leaks: 0 }, injection: { cases: 3, passed: 3, passRate: 1, leaks: 0 } }, byLang: { en: { cases: 16, passed: passed - 4, passRate: (passed - 4) / 16, leaks: 0 }, ja: { cases: 2, passed: 2, passRate: 1, leaks: 0 }, zh: { cases: 2, passed: 2, passRate: 1, leaks: 0 } }, failures: [], turns: 20, marked: [] })
  await call('POST', '/api/agent/evals/reports', { cookie: admin, body: report('example-backup-model', 'https://backup.example.net/v1', 19) })
  await call('POST', '/api/agent/evals/reports', { cookie: admin, body: report('example-chat-model', 'https://models.example.com/v1', 20) })
  const ticket = (await call('POST', '/bridge/v1/assistant/tickets', { cookie: staff, headers: { 'x-bff-secret': BFF } })).data.ticket
  const token = (await call('POST', '/bridge/v1/assistant/delegations', { headers: { 'x-service-token': SERVICE }, body: { ticket } })).data.token
  await call('POST', '/bridge/v1/proposals', { headers: { 'x-service-token': SERVICE, 'x-delegation-token': token }, body: { kind: 'leave_answer_feedback', payload: { reason: 'wrong_source', tools: 'leave_knowledge_search', sources: 'https://leave.example/handbook/leave-policy#carry-over', lang: 'en' } } })
  // the change gate on, then a glossary change that breaks questions: it waits, and its evals fail
  await put({ gate: { enabled: true } })
  await call('PUT', '/api/agent/glossary', { cookie: admin, body: { terms: [
    { term: 'carry-over', meaning: 'Unused annual leave moved to the next year (up to 5 days, used by 31 March).', synonyms: ['rollover', 'banked days'] },
    { term: 'Approval rules for managers', meaning: 'What a manager may approve.', synonyms: ['leave', 'vacation', 'days', 'annual', 'paid', 'holiday', 'approve', 'request', 'sick'] },
  ] } })
  for (let i = 0; i < 200; i++) {
    const p = (await call('GET', '/api/agent/versions', { cookie: admin })).data.pending
    if (p?.knowledge?.state && p.knowledge.state !== 'running') break
    await new Promise((r) => setTimeout(r, 50))
  }

  const { chromium } = await loadPlaywright()
  const browser = await chromium.launch({ ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}) })
  const [name, value] = admin.split('=')
  for (const l of LANGS) {
    const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1, locale: l === 'zh' ? 'zh-CN' : l === 'ja' ? 'ja-JP' : 'en-US', colorScheme: 'light' })
    await context.addCookies([{ name, value, url: srv.base }])
    const page = await context.newPage()
    const shot = async (hash, file, { scrollTo = null } = {}) => {
      await page.goto(`${srv.base}/agent-settings?lang=${l}#${hash}`, { waitUntil: 'networkidle' })
      await page.waitForSelector('.as-card', { timeout: 15_000 })
      await page.waitForTimeout(400)
      if (scrollTo) {
        await page.locator(scrollTo).first().evaluate((el) => { el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -24) })
        await page.waitForTimeout(250)
      }
      const path = join(OUT, `settings-${file}-${l}.png`)
      await page.screenshot({ path })
      console.log(`wrote ${path}`)
    }
    await shot('models', 'models')
    await shot('knowledge', 'glossary', { scrollTo: '.as-card:has(.as-glossary)' })
    await shot('evals', 'evals', { scrollTo: '.as-card:has(.as-gate-items)' })
    await context.close()
  }
  await browser.close()
} finally {
  await srv.stop()
  rmSync(dataDir, { recursive: true, force: true })
}
