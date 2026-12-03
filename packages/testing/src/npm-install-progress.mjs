#!/usr/bin/env node
// `npm install @deepseek-ai/dsh@<version>` in the current folder, with a progress line every 15 s (elapsed time and how much is
// on disk so far) — the first download is about 900 MB and npm itself prints nothing at --loglevel=error. Exit status = npm's.
// Started by dsh-cli.mjs (npmInstall); the version is validated there.
import { spawn } from 'node:child_process'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const version = process.argv[2]
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) { console.error(`invalid version ${JSON.stringify(version)}`); process.exit(2) }

/** Bytes under a folder (no links followed; unreadable entries count 0). */
function sizeOf(dir) {
  let total = 0
  const stack = [dir]
  while (stack.length) {
    const d = stack.pop()
    let entries = []
    try { entries = readdirSync(d, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile()) { try { total += lstatSync(p).size } catch { /* gone */ } }
    }
  }
  return total
}

const started = Date.now()
const child = spawn(`npm install --no-audit --no-fund --loglevel=error @deepseek-ai/dsh@${version}`, {
  shell: true, stdio: ['ignore', 2, 2], windowsHide: true,
})
const timer = setInterval(() => {
  const s = Math.round((Date.now() - started) / 1000)
  const mb = Math.round(sizeOf(join(process.cwd(), 'node_modules')) / 1e6)
  console.error(`  … still downloading DSH ${version}: ${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s, ${mb} MB of about 900 MB`)
}, 15_000)
child.on('exit', (code) => { clearInterval(timer); process.exit(code ?? 1) })
child.on('error', (error) => { clearInterval(timer); console.error(error.message); process.exit(1) })
