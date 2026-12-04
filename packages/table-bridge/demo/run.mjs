#!/usr/bin/env node
// npm run demo — one table + one configuration file = a business system that speaks first.
//
// 1. creates a SQLite file with a `requests` table and a few rows (fictional), 2. starts table-bridge on it with
// examples/requests.table-bridge.yaml, 3. changes one row's status the way YOUR app would (its own connection, plain SQL)
// and shows the Bridge v1 events that come out, 4. an approver decides; the decision is written back to the row,
// 5. shows what the AI may read for a staff member. Nothing leaves this machine. `--keep` leaves the server running.
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig, startTableBridge } from '../src/index.mjs'

const keep = process.argv.includes('--keep')
const dir = mkdtempSync(join(tmpdir(), 'table-bridge-demo-'))
const file = join(dir, 'requests.db')
const serviceToken = randomBytes(18).toString('hex')
const bffSecret = randomBytes(18).toString('hex')
const password = 'demo-password'
const bold = (s) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s)
const step = (n, s) => console.log(`\n${bold(`${n}. ${s}`)}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── 1. your table (your app made it; table-bridge only reads it and writes back decisions) ─────────────────────────────
step(1, `Your table: ${file}`)
const yours = new DatabaseSync(file)
yours.exec('pragma journal_mode = wal; pragma busy_timeout = 5000')
yours.exec('create table requests (id integer primary key, title text not null, status text not null, assignee text, requester text, updated_at text not null)')
const insert = yours.prepare('insert into requests (title, status, assignee, requester, updated_at) values (?, ?, ?, ?, ?)')
for (const [title, status, assignee, requester] of [
  ['Order two monitors', 'open', 'amy', 'sam'],
  ['Renew the design tool licence', 'open', 'sam', 'amy'],
  ['Book the meeting room for the offsite', 'done', 'amy', 'amy'],
]) insert.run(title, status, assignee, requester, new Date().toISOString())
console.table(yours.prepare('select id, title, status, assignee, requester from requests').all())

// ── 2. one configuration file → a Bridge v1 system ───────────────────────────────────────────────────────────────────
step(2, 'table-bridge with examples/requests.table-bridge.yaml (no backend code)')
const config = loadConfig({ file: fileURLToPath(new URL('../examples/requests.table-bridge.yaml', import.meta.url)) }, {
  env: { TABLE_BRIDGE_SERVICE_TOKEN: serviceToken, TABLE_BRIDGE_BFF_SECRET: bffSecret },
})
config.database.file = file
// greetings and dates in this machine's time zone (the example file says UTC; a trial at 23:00 local was greeted "Good afternoon")
config.system.timezone = process.env.TABLE_BRIDGE_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || config.system.timezone
config.poll.intervalMs = 300
config.users = [
  { loginId: 'alex', password, role: 'admin', displayName: 'Alex (admin)', ref: 'alex' },
  { loginId: 'morgan', password, role: 'manager', displayName: 'Morgan (approver)', ref: 'morgan' },
  { loginId: 'amy', password, role: 'staff', displayName: 'Amy', ref: 'amy' },
  { loginId: 'sam', password, role: 'staff', displayName: 'Sam', ref: 'sam' },
]
const server = await startTableBridge({ config, port: keep ? 8787 : 0, host: '127.0.0.1' })
const base = server.base
console.log(`serving on ${base}  (GET /bridge/v1/manifest → ${Object.keys(server.app.manifest.events).length} event types, ${server.app.manifest.tools.length} AI tools; time zone ${config.system.timezone})`)

const call = async (method, path, { headers = {}, body } = {}) => {
  const res = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, body: await res.json(), headers: res.headers }
}
const service = { 'x-service-token': serviceToken }
let cursor = 0
async function newEvents() {
  const r = await call('GET', `/bridge/v1/events?after=${cursor}`, { headers: service })
  cursor = r.body.nextAfter
  return r.body.events
}
const show = (events) => {
  if (!events.length) console.log('   (no events)')
  for (const e of events) console.log(`   #${e.id} ${bold(e.type)}  ${JSON.stringify(e.payload)}`)
}
async function waitForEvents() {
  for (let i = 0; i < 30; i += 1) {
    await sleep(200)
    const ev = await newEvents()
    if (ev.length) return ev
  }
  return []
}

console.log('GET /bridge/v1/events (what the DSH reads):')
show(await newEvents())
console.log('   the rows that were already there are the baseline: only changes become events')

// ── 3. your app changes one row ───────────────────────────────────────────────────────────────────────────────────────
step(3, "Your app: update requests set status = 'pending_approval' where id = 2")
yours.prepare('update requests set status = ?, updated_at = ? where id = ?').run('pending_approval', new Date().toISOString(), 2)
show(await waitForEvents())
console.log('   ids and status values only — never the title. approval.requested puts an [Approve] [Reject] card in the approvers\' chat')
console.log('   (morgan or alex, never amy who asked); bridge-events / notify / superagent-source read the same feed.')

// ── 4. a person decides (here on the web API; in chat the card does the same) ─────────────────────────────────────────
step(4, 'Morgan approves')
const login = async (loginId) => (await call('POST', '/api/auth/login', { body: { loginId, password } })).headers.get('set-cookie').split(';')[0]
const morgan = { cookie: await login('morgan') }
const pending = (await call('GET', '/api/approvals', { headers: morgan })).body.approvals
const decided = await call('POST', `/api/approvals/${pending[0].id}/decision`, { headers: morgan, body: { action: 'approve' } })
console.log(`   POST /api/approvals/…/decision → ${decided.status} ${decided.body.approval.status}`)
console.log(`   your table now: ${JSON.stringify(yours.prepare('select id, status from requests where id = 2').get())}  (written back by table-bridge)`)
show(await waitForEvents())

// ── 5. what the AI may read for Amy ───────────────────────────────────────────────────────────────────────────────────
step(5, "What the AI may read when Amy asks (GET /api/records, Amy's rights)")
const amy = { cookie: await login('amy') }
console.table((await call('GET', '/api/records', { headers: amy })).body.records)
console.log('   only rows where Amy is the assignee or the requester, only the columns in read.columns.')
console.log('   The AI can propose a status (open / done); a person accepts. It can never approve.')

if (keep) {
  // for demo/try.mjs (docs/QUICKSTART_DSH): the URL, token and file of THIS run, git-ignored, deleted on Ctrl+C
  const state = join(dirname(fileURLToPath(import.meta.url)), '.work', 'keep.json')
  mkdirSync(dirname(state), { recursive: true })
  writeFileSync(state, `${JSON.stringify({ base, serviceToken, file, password }, null, 2)}\n`, { mode: 0o600 })
  console.log(`\nStill running on ${base}. The service token for a DSH / curl: ${serviceToken}`)
  console.log(`  curl -H "x-service-token: ${serviceToken}" ${base}/bridge/v1/events`)
  console.log(`Change rows in ${file} with any SQLite client and watch the events. Ctrl+C to stop.`)
  console.log(`Saved for demo/try.mjs (another terminal: link, add, pending, proposals): ${state}`)
  process.on('SIGINT', async () => {
    await server.stop()
    yours.close()
    rmSync(dir, { recursive: true, force: true })
    rmSync(state, { force: true })
    console.log(`\nStopped. Removed ${file} and ${state}.`)
    process.exit(0)
  })
} else {
  await server.stop()
  yours.close()
  rmSync(dir, { recursive: true, force: true })
  console.log(`\nDone. Next: connect a DSH (README "Connect the AI"), or run it on your own table: copy examples/requests.table-bridge.yaml.`)
}
