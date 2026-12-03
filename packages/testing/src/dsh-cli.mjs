// The DSH CLI that the demo (`pnpm demo`) and the end-to-end run (`pnpm e2e`) start: a local, version-pinned copy in
// <framework>/.dsh-cli/<version>/ (git-ignored), installed with npm on first use and reused afterwards.
// The user's global DSH (npm -g / pnpm -g) is never installed, upgraded or downgraded.
//
//   DSH_BIN=<path to @deepseek-ai/dsh/lib/bin.js>  use that CLI instead (a warning when its version is not the pinned one)
//
// The pinned version is profile/template/package.json dshBridge.expectedDsh.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
const BIN = ['node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js']

/** The DSH version the framework is tested with (profile/template/package.json dshBridge.expectedDsh). */
export function expectedDshVersion(framework) {
  const manifest = JSON.parse(readFileSync(join(framework, 'profile', 'template', 'package.json'), 'utf8'))
  const version = manifest.dshBridge?.expectedDsh
  if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new Error(`profile/template/package.json dshBridge.expectedDsh is not a version: ${JSON.stringify(version)}`)
  return version
}

/** Version of the CLI at `bin` (`.../@deepseek-ai/dsh/lib/bin.js`), read from its package.json; undefined if unreadable. */
export function dshVersionAt(bin) {
  try {
    return JSON.parse(readFileSync(join(bin, '..', '..', 'package.json'), 'utf8')).version
  } catch {
    return undefined
  }
}

/** The local copy's bin.js for `version`, or undefined when it is not installed (completely) yet. */
export function localDshBin(framework, version) {
  const bin = join(framework, '.dsh-cli', version, ...BIN)
  return existsSync(bin) && dshVersionAt(bin) === version ? bin : undefined
}

/** Errors of a rename / delete that a moment later usually succeeds on Windows (antivirus, the search indexer, a shell window). */
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const INSTALLING_RE = /^(.+)\.installing-(\d+)$/

/** Block the (synchronous) installer for `ms` milliseconds without spinning the CPU. */
function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * renameSync with retries: EPERM / EBUSY / EACCES (a scanner holding a file of the fresh install for a moment) are retried
 * with exponential backoff (250 ms, 500 ms, 1 s, 2 s, then 4 s; about 16 s over 8 attempts); any other error, or the last attempt, throws.
 */
export function renameWithRetry(from, to, { attempts = 8, baseMs = 250, maxMs = 4000, rename = renameSync, sleep = sleepSync, warn = () => {} } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to)
      return attempt
    } catch (error) {
      if (!TRANSIENT_FS_CODES.has(error?.code) || attempt >= attempts) throw error
      const wait = Math.min(maxMs, baseMs * 2 ** (attempt - 1))
      warn(`  (${error.code} while moving the DSH CLI into place; retrying in ${wait} ms — antivirus or the search indexer may be scanning it)`)
      sleep(wait)
    }
  }
}

const isRunning = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM' // exists, owned by someone else
  }
}

/**
 * Delete the leftovers of interrupted installs: `<version>.installing-<pid>` folders in <framework>/.dsh-cli/ created before
 * this process started whose installer is no longer running (a failed rename, Ctrl+C, a crash). Each is ~900 MB.
 * @returns {string[]} the folders removed
 */
export function removeStaleInstalls(root, { pid = process.pid, startedAt = Date.now() - process.uptime() * 1000, running = isRunning, log = () => {} } = {}) {
  let names = []
  try { names = readdirSync(root) } catch { return [] }
  const removed = []
  for (const name of names) {
    const m = INSTALLING_RE.exec(name)
    if (!m || Number(m[2]) === pid) continue
    const path = join(root, name)
    let stat
    try { stat = statSync(path) } catch { continue }
    if (!stat.isDirectory() || stat.mtimeMs >= startedAt || running(Number(m[2]))) continue
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      removed.push(name)
    } catch (error) {
      log(`  (could not remove the unfinished install .dsh-cli/${name}: ${error.code ?? error.message}; delete it by hand)`)
    }
  }
  if (removed.length) log(`• removed ${removed.length} unfinished DSH CLI install(s) from an earlier run: ${removed.map((n) => `.dsh-cli/${n}`).join(', ')}`)
  return removed
}

/** npm install of the pinned CLI into `cwd` (the default installer of ensureLocalDsh). */
function npmInstall({ cwd, version }) {
  // Fixed command (the version is validated by the caller); a shell is needed for the Windows npm.cmd shim.
  // npm-install-progress.mjs runs `npm install --no-audit --no-fund --loglevel=error @deepseek-ai/dsh@<version>` and prints a
  // progress line every 15 s (npm itself is silent for the ~900 MB download). Its output goes to stderr (stdout may carry JSON).
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./npm-install-progress.mjs', import.meta.url)), version], {
    cwd, stdio: ['ignore', 2, 2], windowsHide: true,
  })
  return r.status
}

/**
 * Install `@deepseek-ai/dsh@<version>` into <framework>/.dsh-cli/<version>/ unless it is there already.
 * npm installs into a temporary folder `<version>.installing-<pid>` that is renamed only after a complete install, so an
 * interrupted install is never mistaken for a finished one. The rename is retried on EPERM / EBUSY / EACCES (Windows: antivirus,
 * indexer); the temporary folder is removed when the install fails, and leftovers of earlier runs are removed first.
 * @param {object} opts
 * @param {(o: {cwd: string, version: string}) => number|null} [opts.install]  the installer (exit status); npm by default (tests pass a fake)
 * @param {object} [opts.retry]  renameWithRetry options (tests: rename / sleep)
 * @returns {string} the bin.js path
 */
export function ensureLocalDsh({ framework, version, log = console.log, install = npmInstall, retry = {} }) {
  if (!VERSION_RE.test(version)) throw new Error(`not a DSH version: ${JSON.stringify(version)}`)
  const found = localDshBin(framework, version)
  if (found) return found
  const root = join(framework, '.dsh-cli')
  const dir = join(root, version)
  const tmp = join(root, `${version}.installing-${process.pid}`)
  const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  removeStaleInstalls(root, { log })
  remove(tmp)
  mkdirSync(tmp, { recursive: true })
  writeFileSync(join(tmp, 'package.json'), JSON.stringify({ private: true, description: `local DSH CLI ${version} for pnpm demo / pnpm e2e` }, null, 2) + '\n')
  log(`• DSH ${version}: first run only — downloading a local copy into .dsh-cli/${version} (about 900 MB; this takes a few minutes). Your global DSH is not touched.`)
  const status = install({ cwd: tmp, version })
  const bin = join(tmp, ...BIN)
  if (status !== 0 || dshVersionAt(bin) !== version) {
    try { remove(tmp) } catch { /* removed by the next run (removeStaleInstalls) */ }
    throw new Error(`npm install @deepseek-ai/dsh@${version} failed (exit ${status}); check the network / npm registry and run again`)
  }
  try {
    remove(dir)
    renameWithRetry(tmp, dir, { warn: log, ...retry })
  } catch (error) {
    try { remove(tmp) } catch { /* removed by the next run (removeStaleInstalls) */ }
    throw new Error(`could not move the DSH CLI into .dsh-cli/${version} (${error.code ?? error.message}). Antivirus or the search indexer may be holding the files: `
      + 'wait a moment and run again (or exclude the .dsh-cli folder from real-time scanning).')
  }
  return join(dir, ...BIN)
}

/**
 * The CLI to run: $DSH_BIN when it exists (a warning when it is not the pinned version), else the local copy
 * (installed on first use). Sets process.env.DSH_BIN so child processes (profile/scripts/install.mjs) use the same CLI.
 * @returns {{ bin: string, version: string | undefined, expected: string, source: 'DSH_BIN' | 'local' }}
 */
export function pickDshBin({ framework, env = process.env, log = console.log, warn = console.warn } = {}) {
  const expected = expectedDshVersion(framework)
  if (env.DSH_BIN) {
    if (!existsSync(env.DSH_BIN)) throw new Error(`DSH_BIN does not exist: ${env.DSH_BIN}`)
    const version = dshVersionAt(env.DSH_BIN)
    if (version !== expected) warn(`! DSH_BIN is DSH ${version ?? '(version unknown)'}; this framework is tested with ${expected} (unset DSH_BIN to use a local ${expected})`)
    return { bin: env.DSH_BIN, version, expected, source: 'DSH_BIN' }
  }
  const bin = ensureLocalDsh({ framework, version: expected, log })
  env.DSH_BIN = bin
  return { bin, version: expected, expected, source: 'local' }
}
