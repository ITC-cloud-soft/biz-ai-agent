#!/usr/bin/env node
// The core idea in one command, without DSH, a model or a database: two employees ask the same question and each gets only
// what they may read. Starts the pilot (leave-requests-knowledge, fictional data) on a free port with a throwaway data folder,
// signs in as `manager` and as `staff1`, runs the same permission-filtered knowledge search for both, prints the headings
// each one gets, and stops the server.
//
//   node examples/leave-requests-knowledge/dev/try-search.mjs ["your question"]
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const question = process.argv[2] ?? 'how many consecutive days can a manager approve'
const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url))

const freePort = () => new Promise((resolve, reject) => {
  const s = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'biz-ai-agent-try-'))
const child = spawn(process.execPath, [server], {
  env: { ...process.env, NODE_ENV: 'development', LEAVE_PORT: String(port), LEAVE_DATA_DIR: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
child.stdout.on('data', (d) => { log += d })
child.stderr.on('data', (d) => { log += d })
const stop = () => { child.kill(); rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }

try {
  for (let i = 0; ; i++) {
    // its "leave-requests on …" line comes after the employees exist (the server answers /login a moment before that)
    if (log.includes('leave-requests on ')) break
    if (i > 60 || child.exitCode !== null) throw new Error(`the pilot did not start:\n${log}`)
    await new Promise((r) => setTimeout(r, 500))
  }
  console.log(`Question: "${question}"\n`)
  for (const [who, role] of [['manager', 'manager'], ['staff1', 'staff member']]) {
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ loginId: who, password: 'leave-dev' }),
    })
    if (!login.ok) throw new Error(`sign-in as ${who} failed: HTTP ${login.status}`)
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    const res = await fetch(`${base}/bridge/v1/knowledge/search?q=${encodeURIComponent(question)}`, { headers: { cookie } })
    const body = await res.json()
    console.log(`${who} (${role}) gets:`)
    for (const r of (body.results ?? []).slice(0, 3)) console.log(`  · ${r.title}${r.heading ? ` › ${r.heading}` : ''}\n      ${r.text.slice(0, 110)}${r.text.length > 110 ? '…' : ''}`)
    if (!body.results?.length) console.log('  (nothing they may read)')
    console.log('')
  }
  console.log('Same question, same index: each answer holds only what its asker may read. The filter runs before ranking,')
  console.log('so the hidden section does not even change the staff member\'s scores. The AI employee searches the same way,')
  console.log('with the asker\'s own delegation (tool leave_knowledge_search).')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  stop()
}
