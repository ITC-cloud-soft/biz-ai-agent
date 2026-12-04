#!/usr/bin/env node
// pnpm try:chat — docs/QUICKSTART_DSH in one command: the table-bridge demo system and a DSH with the Biz AI plugins, together.
//
//   1. the pinned DSH CLI: $DSH_BIN, or the local copy in .dsh-cli/<version>/ (downloaded on first use, about 900 MB)
//   2. the example's profile (packages/table-bridge/dsh-profile) installed into an isolated home (.dsh-home-quickstart),
//      only when it is not installed yet (--reinstall installs it again). Your personal ~/.dsh is never touched.
//   3. the demo business system: demo/run.mjs --keep on http://127.0.0.1:8787 (its output: <home>/table-bridge.log)
//   4. DSH on http://127.0.0.1:3280 with that system's service token (its output: <home>/dsh.log); prints the DSH URL
//
//   node packages/table-bridge/demo/chat.mjs [--home <dir>] [--port <dsh port>] [--reinstall]
//
// Ctrl+C stops both. Then demo/try.mjs (another terminal) links your chat account and adds rows: QUICKSTART_DSH steps 4-7.
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pickDshBin } from '../../testing/src/dsh-cli.mjs'
import { STATE_FILE } from './try.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const framework = resolve(here, '..', '..', '..')
const DEMO_PORT = 8787
const PROFILE = 'bridge'

/** The owner URL in DSH's launch line (`dsh web: http://127.0.0.1:3280/?token=…`), or undefined. */
export function launchUrl(line) {
  return /dsh web:\s*(\S+)/.exec(line)?.[1]
}

/** True when a model key is where DSH looks for it (QUICKSTART_DSH step 3). Never reads the key's value out. */
export function hasModelKey({ home, env = process.env, cwd = home }) {
  if (env.DEEPSEEK_API_KEY) return true
  const mentions = (file) => existsSync(file) && /DEEPSEEK_API_KEY\s*[:=]\s*\S/.test(readFileSync(file, 'utf8'))
  return mentions(join(home, '.credentials.yaml')) || mentions(join(cwd, '.env')) || mentions(join(home, '.env'))
}

/** What to do next, printed under the DSH URL. */
export function nextSteps({ url, home, modelKey, repo = framework }) {
  const rel = (p) => relative(repo, p) || '.'
  return [
    '',
    'DSH is ready. Open this in your browser (the token is the owner key of this DSH: do not share it):',
    `  ${url}`,
    '',
    'Next (docs/QUICKSTART_DSH.md):',
    '  4. Connect Slack: in that page, IM bots → Slack → Start setup → Copy manifest → Open Slack app creation;',
    '     then in Slack: Create New App → Paste a manifest (YAML tab) → Create → Install App, and paste its Bot Token (xoxb-)',
    '     and App Token (xapp-, connections:write). Slack asks you to sign in first? Sign in in that browser, then open the link again.',
    '     Telegram, Feishu / Lark, Discord, DingTalk … are on the same page.',
    '  5. In a second terminal, in this folder:',
    '       node packages/table-bridge/demo/try.mjs link amy    → send "link <code>" to the bot in Slack',
    '       node packages/table-bridge/demo/try.mjs add amy     → the notice arrives within about 10 seconds',
    modelKey
      ? '  6. Ask the bot "Which requests are mine?" (a model key was found).'
      : '  6. For AI answers, add a model key: Settings → Models → DeepSeek → API key → Apply (or DEEPSEEK_API_KEY, then restart).',
    '',
    `Logs: ${rel(join(home, 'dsh.log'))} and ${rel(join(home, 'table-bridge.log'))}. Ctrl+C here stops the demo system and DSH.`,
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
  const home = resolve(option('--home', join(framework, '.dsh-home-quickstart')))
  const port = Number(option('--port', '3280'))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port: a port number, e.g. --port 3281')
  const say = (s) => console.log(s)

  for (const [p, what] of [[DEMO_PORT, 'the demo system'], [port, 'DSH']]) {
    if (!(await portFree(p))) throw new Error(`port ${p} (${what}) is in use: is try:chat already running in another terminal? Stop it first${p === port ? ', or pass --port <another port>' : ''}.`)
  }

  say('1/4 DSH CLI')
  const dsh = pickDshBin({ framework, log: (s) => say(`    ${s.replace(/^•\s*/, '')}`) })
  say(`    ${dsh.source === 'DSH_BIN' ? 'DSH_BIN' : 'local copy'}: DSH ${dsh.version ?? '?'} (${relative(framework, dsh.bin)})`)

  say(`2/4 the example's DSH profile in ${relative(framework, home)} (isolated; ~/.dsh is not touched)`)
  const installed = existsSync(join(home, 'profiles', PROFILE, 'node_modules'))
  if (installed && !process.argv.includes('--reinstall')) {
    say('    already installed (--reinstall installs it again)')
  } else {
    say('    installing (first run only, about a minute) …')
    const r = spawnSync(process.execPath, [join(framework, 'profile', 'scripts', 'install.mjs'), '--source', join(framework, 'packages', 'table-bridge', 'dsh-profile'), '--home', home, '--profile', PROFILE], {
      cwd: framework, env: { ...process.env, DSH_BIN: dsh.bin }, encoding: 'utf8', windowsHide: true,
    })
    if (r.status !== 0) throw new Error(`the profile install failed (exit ${r.status}):\n${`${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd().split(/\r?\n/).slice(-25).join('\n')}`)
    say('    installed')
  }

  const children = []
  let stopping = false
  const startChild = (args, { cwd, env, log }) => {
    const out = createWriteStream(log)
    // Not windowsHide: on Windows that detaches the child from this console, so Ctrl+C never reached it (found in a real
    // trial: the demo and DSH were killed after the timeout and the SQLite file stayed locked). Sharing the console, both get
    // Ctrl+C and stop by themselves.
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.pipe(out, { end: false })
    child.stderr.pipe(out, { end: false })
    child.exited = new Promise((done) => child.once('exit', (code) => { out.end(); done(code) }))
    children.push(child)
    return child
  }
  let state
  const stopAll = async ({ ctrlC = false } = {}) => {
    if (stopping) return
    stopping = true
    // Ctrl+C reaches the children too (same console / process group): give them time to clean up first (demo/run.mjs removes
    // its SQLite file and state). Signalling them here would end them at once on Windows, before that clean-up.
    if (!ctrlC) for (const c of children) if (c.exitCode === null) c.kill('SIGINT')
    const timeout = new Promise((done) => setTimeout(done, 8000))
    await Promise.race([Promise.all(children.map((c) => c.exited)), timeout])
    for (const c of children) if (c.exitCode === null) c.kill('SIGKILL')
    // Windows may hold the SQLite files for a moment after the process ends: retry, and say so instead of failing silently
    const remove = (path, opts = {}) => {
      try { rmSync(path, { force: true, maxRetries: 20, retryDelay: 250, ...opts }) } catch (error) { say(`  (could not remove ${path}: ${error.code ?? error.message}; delete it by hand)`) }
    }
    remove(STATE_FILE)
    if (state?.file) remove(dirname(state.file), { recursive: true })
  }
  shutdown = stopAll
  process.on('SIGINT', () => {
    void stopAll({ ctrlC: true }).finally(() => { say('\nStopped the demo system and DSH.'); process.exit(0) })
  })

  say(`3/4 the demo business system (table-bridge) on http://127.0.0.1:${DEMO_PORT}`)
  rmSync(STATE_FILE, { force: true })
  const demoLog = join(home, 'table-bridge.log')
  const demo = startChild([join(here, 'run.mjs'), '--keep'], { cwd: framework, env: process.env, log: demoLog })
  for (let i = 0; i < 300 && !state; i += 1) {
    if (demo.exitCode !== null) throw new Error(`the demo system stopped (exit ${demo.exitCode}):\n${tail(demoLog)}`)
    if (existsSync(STATE_FILE)) state = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    else await new Promise((r) => setTimeout(r, 100))
  }
  if (!state) throw new Error(`the demo system did not start in 30 s:\n${tail(demoLog)}`)
  say('    running: people alex (admin), morgan (approver), amy and sam (staff); password demo-password (demo only)')

  say(`4/4 DSH on http://127.0.0.1:${port} (the first start takes a minute or two)`)
  const dshLog = join(home, 'dsh.log')
  const dshProc = startChild([dsh.bin, '--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', String(port), '--public-url', `http://127.0.0.1:${port}/`], {
    cwd: home, // never the repository root: DSH also reads .env in its working directory
    env: {
      ...process.env,
      DSH_HOME: home,
      DSH_AGENTS_HOME: join(home, 'agents'),
      BRIDGE_DSH_WORKSPACE: join(home, 'workspace'),
      TABLE_BRIDGE_SERVICE_TOKEN: state.serviceToken,
    },
    log: dshLog,
  })
  const url = await new Promise((done, fail) => {
    let buffer = ''
    const timer = setTimeout(() => fail(new Error(`DSH did not print its URL in 5 minutes:\n${tail(dshLog)}`)), 5 * 60_000)
    dshProc.stdout.on('data', (chunk) => {
      buffer = (buffer + chunk).slice(-4096)
      const found = launchUrl(buffer)
      if (found) { clearTimeout(timer); done(found) }
    })
    dshProc.exited.then((code) => { clearTimeout(timer); fail(new Error(`DSH stopped (exit ${code}):\n${tail(dshLog)}`)) })
  })
  for (const line of nextSteps({ url, home, modelKey: hasModelKey({ home }) })) say(line)

  const first = await Promise.race(children.map((c, i) => c.exited.then((code) => ({ i, code }))))
  if (!stopping) {
    const [what, log] = first.i === 0 ? ['the demo system', demoLog] : ['DSH', dshLog]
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
