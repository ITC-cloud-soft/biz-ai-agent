#!/usr/bin/env node
// npm run try:chat — the pilot (leave-requests-knowledge) and a real DSH with its ready profile, in one command.
// The same as the three commands of the README's "Connect a real DSH to the pilot", started and stopped together:
//
//   1. the pinned DSH CLI: $DSH_BIN, or the local copy in .dsh-cli/<version>/ (downloaded on first use, about 900 MB)
//   2. the pilot's profile (examples/leave-requests-knowledge/dsh-profile) installed into an isolated home (.dsh-home-pilot),
//      only when it is not installed yet (--reinstall installs it again). Your personal ~/.dsh is never touched.
//   3. the pilot on http://127.0.0.1:19750, told where DSH is (DSH_URL) and where DSH writes its launch line (DSH_LAUNCH_LOG)
//   4. DSH with the pilot's development service token; its output goes to <home>/dsh.log, which the pilot reads
//
//   node examples/leave-requests-knowledge/dev/try-chat.mjs [--home <dir>] [--port <dsh port>] [--reinstall]
//
// Development only: fictional employees, the development password and service token. Ctrl+C stops both.
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pickDshBin } from '../../../packages/testing/src/dsh-cli.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..', '..', '..')
const PILOT_PORT = 19750
const PROFILE = 'leave'
const DEV_SERVICE_TOKEN = 'leave-dev-service-token-000000000000' // the pilot's development default (src/server.mjs); never in production

/** The owner URL in DSH's launch line (`dsh web: http://…/?token=…`), or undefined. */
export function launchUrl(text) {
  return /dsh web:\s*(\S+)/.exec(text)?.[1]
}

/** True when a model key is where DSH looks for it. Never reads the key's value out. */
export function hasModelKey({ home, env = process.env }) {
  if (env.DEEPSEEK_API_KEY) return true
  const mentions = (file) => existsSync(file) && /DEEPSEEK_API_KEY\s*[:=]\s*\S/.test(readFileSync(file, 'utf8'))
  return mentions(join(home, '.credentials.yaml')) || mentions(join(home, '.env'))
}

/** What to do next, printed when both run. */
export function nextSteps({ pilot, home, modelKey, root = repo }) {
  const rel = (p) => relative(root, p) || '.'
  return [
    '',
    'The pilot and DSH are ready.',
    `  1. Open ${pilot}/login and sign in as admin (password leave-dev) → Settings → SNS: connect Slack there`,
    '     (Start setup → Copy manifest → Open Slack app creation → Create New App → Paste a manifest (YAML tab) → install → paste the xoxb- and xapp- tokens).',
    '     Telegram, Feishu / Lark, Discord, DingTalk … are on the same page.',
    `  2. Sign in as staff1 (${pilot}/login) → Issue a link code → send "link <code>" to the bot in Slack (a direct message).`,
    modelKey
      ? '  3. Ask the bot "how many days can I carry over?" — the answer quotes its source (a model key was found).'
      : '  3. For answers in chat, DSH needs a model key: stop (Ctrl+C), set DEEPSEEK_API_KEY, and run this again.',
    '',
    `Logs: ${rel(join(home, 'dsh.log'))} and ${rel(join(home, 'pilot.log'))}. Ctrl+C here stops the pilot and DSH.`,
  ]
}

const portFree = (port) => new Promise((done) => {
  const probe = createServer()
  probe.once('error', () => done(false))
  probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)))
})

const tail = (file, n = 25) => (existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-n).map((l) => `    ${l}`).join('\n') : '    (no output)')

let shutdown = async () => {}

function option(name, fallback) {
  const i = process.argv.indexOf(name)
  return i === -1 ? fallback : process.argv[i + 1]
}

async function main() {
  const home = resolve(option('--home', join(repo, '.dsh-home-pilot')))
  const port = Number(option('--port', '3280'))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port: a port number, e.g. --port 3281')
  const pilot = `http://127.0.0.1:${PILOT_PORT}`
  const say = (s) => console.log(s)

  for (const [p, what] of [[PILOT_PORT, 'the pilot'], [port, 'DSH']]) {
    if (!(await portFree(p))) throw new Error(`port ${p} (${what}) is in use: is try:chat (or the pilot) already running in another terminal? Stop it first${p === port ? ', or pass --port <another port>' : ''}.`)
  }

  say('1/4 DSH CLI')
  const dsh = pickDshBin({ framework: repo, log: (s) => say(`    ${s.replace(/^•\s*/, '')}`) })
  say(`    ${dsh.source === 'DSH_BIN' ? 'DSH_BIN' : 'local copy'}: DSH ${dsh.version ?? '?'} (${relative(repo, dsh.bin)})`)

  say(`2/4 the pilot's DSH profile in ${relative(repo, home)} (isolated; ~/.dsh is not touched)`)
  if (existsSync(join(home, 'profiles', PROFILE, 'node_modules')) && !process.argv.includes('--reinstall')) {
    say('    already installed (--reinstall installs it again)')
  } else {
    say('    installing (first run only, about a minute) …')
    const r = spawnSync(process.execPath, [join(repo, 'profile', 'scripts', 'install.mjs'), '--source', join(repo, 'examples', 'leave-requests-knowledge', 'dsh-profile'), '--home', home, '--profile', PROFILE], {
      cwd: repo, env: { ...process.env, DSH_BIN: dsh.bin }, encoding: 'utf8', windowsHide: true,
    })
    if (r.status !== 0) throw new Error(`the profile install failed (exit ${r.status}):\n${`${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd().split(/\r?\n/).slice(-25).join('\n')}`)
    say('    installed')
  }

  const children = []
  let stopping = false
  const startChild = (args, { cwd, env, log }) => {
    const out = createWriteStream(log)
    // Not windowsHide: on Windows that detaches the child from this console and Ctrl+C never reaches it (the pilot and DSH were
    // only killed after the timeout). Sharing the console, both get Ctrl+C and stop by themselves.
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.pipe(out, { end: false })
    child.stderr.pipe(out, { end: false })
    child.exited = new Promise((done) => child.once('exit', (code) => { out.end(); done(code) }))
    children.push(child)
    return child
  }
  const stopAll = async ({ ctrlC = false } = {}) => {
    if (stopping) return
    stopping = true
    // Ctrl+C reaches the children too (same console / process group): let them stop by themselves first
    if (!ctrlC) for (const c of children) if (c.exitCode === null) c.kill('SIGINT')
    const timeout = new Promise((done) => setTimeout(done, 8000))
    await Promise.race([Promise.all(children.map((c) => c.exited)), timeout])
    for (const c of children) if (c.exitCode === null) c.kill('SIGKILL')
  }
  shutdown = stopAll
  process.on('SIGINT', () => { void stopAll({ ctrlC: true }).then(() => { say('\nStopped the pilot and DSH.'); process.exit(0) }) })

  const dshLog = join(home, 'dsh.log')
  say(`3/4 the pilot on ${pilot} (employees admin, admin2, manager, staff1, staff2; password leave-dev — development only)`)
  const pilotLog = join(home, 'pilot.log')
  const pilotProc = startChild([join(repo, 'examples', 'leave-requests-knowledge', 'src', 'server.mjs')], {
    cwd: repo,
    env: { ...process.env, LEAVE_PORT: String(PILOT_PORT), DSH_URL: `http://127.0.0.1:${port}`, DSH_LAUNCH_LOG: dshLog },
    log: pilotLog,
  })
  for (let i = 0; ; i += 1) {
    // its "leave-requests on …" line comes after the employees exist
    if (existsSync(pilotLog) && readFileSync(pilotLog, 'utf8').includes('leave-requests on ')) break
    if (pilotProc.exitCode !== null) throw new Error(`the pilot stopped (exit ${pilotProc.exitCode}):\n${tail(pilotLog)}`)
    if (i > 300) throw new Error(`the pilot did not start in 30 s:\n${tail(pilotLog)}`)
    await new Promise((r) => setTimeout(r, 100))
  }

  say(`4/4 DSH on http://127.0.0.1:${port}, reached through the pilot at ${pilot}/dsh (the first start takes a minute or two)`)
  const dshProc = startChild([dsh.bin, '--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', String(port), '--public-url', `${pilot}/dsh/`], {
    cwd: home, // never the repository root: DSH also reads .env in its working directory
    env: {
      ...process.env,
      DSH_HOME: home,
      DSH_AGENTS_HOME: join(home, 'agents'),
      BRIDGE_DSH_WORKSPACE: join(home, 'workspace'),
      LEAVE_SERVICE_TOKEN: process.env.LEAVE_SERVICE_TOKEN || DEV_SERVICE_TOKEN,
      BRIDGE_WEB_PUBLIC_URL: pilot,
    },
    log: dshLog,
  })
  await new Promise((done, fail) => {
    let buffer = ''
    const timer = setTimeout(() => fail(new Error(`DSH did not print its launch line in 5 minutes:\n${tail(dshLog)}`)), 5 * 60_000)
    dshProc.stdout.on('data', (chunk) => {
      buffer = (buffer + chunk).slice(-4096)
      if (launchUrl(buffer)) { clearTimeout(timer); done() }
    })
    dshProc.exited.then((code) => { clearTimeout(timer); fail(new Error(`DSH stopped (exit ${code}):\n${tail(dshLog)}`)) })
  })
  for (const line of nextSteps({ pilot, home, modelKey: hasModelKey({ home }) })) say(line)

  const first = await Promise.race(children.map((c, i) => c.exited.then((code) => ({ i, code }))))
  if (!stopping) {
    const [what, log] = first.i === 0 ? ['the pilot', pilotLog] : ['DSH', dshLog]
    await stopAll()
    throw new Error(`${what} stopped (exit ${first.code}); stopped the other one too:\n${tail(log)}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (error) => {
    console.error(`\n${error.message}`)
    await shutdown()
    process.exit(1)
  })
}
