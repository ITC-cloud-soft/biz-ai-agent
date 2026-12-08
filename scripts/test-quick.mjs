#!/usr/bin/env node
// npm run test:quick — about a minute: this repository's own agent layer (knowledge, graph, settings, their DSH plugins) and the
// pilot example end to end (business rules, Bridge v1 conformance 52 / 52, knowledge, graph, settings). Each workspace runs its
// own `npm test`; two run at a time; every start and end is printed, and the output of a workspace that fails.
// Not here: the framework packages copied in by sync-framework (dsh-core, server-kit, protocol …), the profile install tests and the
// other examples. `npm test` runs everything.
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// longest first, so the two lanes end together
const SUITES = [
  ['@biz-ai-agent/example-leave-requests-knowledge', 'the pilot: business rules, conformance 52 / 52, knowledge, plugin, graph, settings'],
  ['@dsh-bridge/agent-settings', 'the settings plugin: keys, settings, model clients, screen, sign-in, ask box'],
  ['@dsh-bridge/knowledge', 'permission-aware knowledge search'],
  ['@dsh-bridge/aggregates', 'declared statistics'],
  ['@dsh-bridge/graph', 'the graph route'],
  ['@dsh-bridge/plugin-knowledge', 'the DSH plugin for knowledge'],
  ['@dsh-bridge/plugin-graph', 'the DSH plugin for the graph'],
  ['@dsh-bridge/plugin-grounding', 'the DSH plugin for the number check'],
]
const LANES = 2

// npm itself: the running npm's CLI (npm run sets npm_execpath) through node, else npm on the PATH
const npm = (args) => (process.env.npm_execpath && /\.c?js$/.test(process.env.npm_execpath)
  ? spawn(process.execPath, [process.env.npm_execpath, ...args], { cwd: ROOT, env: process.env })
  : spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: ROOT, env: process.env, shell: process.platform === 'win32' }))

const secs = (ms) => `${(ms / 1000).toFixed(1)}s`
const count = (out, key) => Number((new RegExp(`^(?:ℹ|#) ${key} (\\d+)`, 'm').exec(out) ?? [])[1] ?? 0)

function run([ws]) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    console.log(`▶ ${ws}`)
    const child = npm(['test', '-w', ws])
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => {
      const r = { ws, code, ms: Date.now() - t0, tests: count(out, 'tests'), pass: count(out, 'pass'), fail: count(out, 'fail'), skipped: count(out, 'skipped') }
      const ok = code === 0 && r.fail === 0
      console.log(`${ok ? '✔' : '✖'} ${ws}: ${r.tests} tests, ${r.pass} pass, ${r.fail} fail${r.skipped ? `, ${r.skipped} skipped` : ''} (${secs(r.ms)})`)
      if (!ok) console.log(out.split('\n').map((l) => `  │ ${l}`).join('\n'))
      resolve({ ...r, ok })
    })
  })
}

const t0 = Date.now()
console.log(`test:quick — ${SUITES.length} workspaces, ${LANES} at a time (the full suite: npm test)`)
for (const [ws, what] of SUITES) console.log(`  · ${ws} — ${what}`)
const queue = [...SUITES]
const results = []
const running = new Set()
const beat = setInterval(() => { if (running.size) console.log(`  … ${secs(Date.now() - t0)}: still running ${[...running].join(', ')}`) }, 15_000)
await Promise.all(Array.from({ length: LANES }, async () => {
  for (let s = queue.shift(); s; s = queue.shift()) {
    running.add(s[0])
    results.push(await run(s))
    running.delete(s[0])
  }
}))
clearInterval(beat)
const sum = (k) => results.reduce((a, r) => a + r[k], 0)
const failed = results.filter((r) => !r.ok)
console.log(`\ntest:quick: ${sum('tests')} tests in ${results.length} workspaces, ${sum('pass')} pass, ${sum('fail')} fail, ${sum('skipped')} skipped — ${secs(Date.now() - t0)}`)
if (failed.length) {
  console.log(`failed: ${failed.map((r) => r.ws).join(', ')}`)
  process.exit(1)
}
