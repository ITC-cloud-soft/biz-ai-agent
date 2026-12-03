// The pinned local DSH CLI of pnpm demo / pnpm e2e (src/dsh-cli.mjs). No network: the CLI is a fake bin.js + package.json.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshVersionAt, ensureLocalDsh, expectedDshVersion, localDshBin, pickDshBin, removeStaleInstalls, renameWithRetry } from '../src/index.mjs'

const FRAMEWORK = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

function fakeFramework(expectedDsh) {
  const root = mkdtempSync(join(tmpdir(), 'fw-dsh-cli-'))
  mkdirSync(join(root, 'profile', 'template'), { recursive: true })
  writeFileSync(join(root, 'profile', 'template', 'package.json'), JSON.stringify({ dshBridge: { expectedDsh } }))
  return root
}
/** A fake installed CLI: <dir>/node_modules/@deepseek-ai/dsh/{package.json, lib/bin.js}. */
function fakeCli(dir, version) {
  const pkg = join(dir, 'node_modules', '@deepseek-ai', 'dsh')
  mkdirSync(join(pkg, 'lib'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  writeFileSync(join(pkg, 'lib', 'bin.js'), '')
  return join(pkg, 'lib', 'bin.js')
}

test('expectedDshVersion: the profile template pin (and it is the version the framework is tested with)', () => {
  const pinned = JSON.parse(readFileSync(join(FRAMEWORK, 'profile', 'template', 'package.json'), 'utf8')).dshBridge.expectedDsh
  assert.equal(expectedDshVersion(FRAMEWORK), pinned)
  assert.match(pinned, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
  const bad = fakeFramework('latest')
  try {
    assert.throws(() => expectedDshVersion(bad), /not a version/)
  } finally {
    rmSync(bad, { recursive: true, force: true })
  }
})

test('localDshBin: only a complete copy of exactly that version', () => {
  const root = fakeFramework('0.2.2-rc.1')
  try {
    assert.equal(localDshBin(root, '0.2.2-rc.1'), undefined)
    const bin = fakeCli(join(root, '.dsh-cli', '0.2.2-rc.1'), '0.2.2-rc.1')
    assert.equal(localDshBin(root, '0.2.2-rc.1'), bin)
    assert.equal(dshVersionAt(bin), '0.2.2-rc.1')
    // a folder named for one version holding another is not used
    fakeCli(join(root, '.dsh-cli', '0.2.2-rc.3'), '0.2.1-rc.2')
    assert.equal(localDshBin(root, '0.2.2-rc.3'), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ensureLocalDsh: an existing local copy is reused (no install); a non-version is refused before npm runs', () => {
  const root = fakeFramework('0.2.2-rc.1')
  try {
    const bin = fakeCli(join(root, '.dsh-cli', '0.2.2-rc.1'), '0.2.2-rc.1')
    const logs = []
    assert.equal(ensureLocalDsh({ framework: root, version: '0.2.2-rc.1', log: (m) => logs.push(m) }), bin)
    assert.deepEqual(logs, [])
    assert.throws(() => ensureLocalDsh({ framework: root, version: '0.2.2 && echo x' }), /not a DSH version/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pickDshBin: DSH_BIN wins (a warning when it is not the pinned version); otherwise the local copy, exported as DSH_BIN', () => {
  const root = fakeFramework('0.2.2-rc.1')
  try {
    const other = fakeCli(join(root, 'elsewhere'), '0.2.1-rc.2')
    const warnings = []
    const viaEnv = pickDshBin({ framework: root, env: { DSH_BIN: other }, warn: (m) => warnings.push(m) })
    assert.deepEqual(viaEnv, { bin: other, version: '0.2.1-rc.2', expected: '0.2.2-rc.1', source: 'DSH_BIN' })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /DSH 0\.2\.1-rc\.2.*tested with 0\.2\.2-rc\.1/)

    assert.throws(() => pickDshBin({ framework: root, env: { DSH_BIN: join(root, 'missing.js') } }), /DSH_BIN does not exist/)

    const local = fakeCli(join(root, '.dsh-cli', '0.2.2-rc.1'), '0.2.2-rc.1')
    const env = {}
    const picked = pickDshBin({ framework: root, env, log: () => {} })
    assert.deepEqual(picked, { bin: local, version: '0.2.2-rc.1', expected: '0.2.2-rc.1', source: 'local' })
    assert.equal(env.DSH_BIN, local, 'child processes (install.mjs) get the same CLI')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const fsError = (code) => Object.assign(new Error(`${code}: operation not permitted`), { code })

test('renameWithRetry: EPERM / EBUSY / EACCES are retried with backoff; other errors and the last attempt throw', () => {
  const waits = []
  const outcomes = [fsError('EPERM'), fsError('EBUSY'), fsError('EACCES'), null]
  let calls = 0
  const attempts = renameWithRetry('a', 'b', {
    rename: () => { const e = outcomes[calls++]; if (e) throw e },
    sleep: (ms) => waits.push(ms),
  })
  assert.equal(attempts, 4)
  assert.deepEqual(waits, [250, 500, 1000], 'exponential backoff')

  const capped = []
  assert.throws(() => renameWithRetry('a', 'b', { attempts: 8, rename: () => { throw fsError('EPERM') }, sleep: (ms) => capped.push(ms) }), { code: 'EPERM' })
  assert.deepEqual(capped, [250, 500, 1000, 2000, 4000, 4000, 4000], '8 attempts, the wait capped at 4 s')

  let tries = 0
  assert.throws(() => renameWithRetry('a', 'b', { rename: () => { tries++; throw fsError('ENOENT') }, sleep: () => assert.fail('no wait') }), { code: 'ENOENT' })
  assert.equal(tries, 1, 'not a transient error: no retry')
})

test('removeStaleInstalls: unfinished installs of earlier, finished runs are removed; this run, running installers and newer folders are kept', () => {
  const root = mkdtempSync(join(tmpdir(), 'fw-dsh-stale-'))
  try {
    const old = Date.now() / 1000 - 3600
    const make = (name, { aged = true } = {}) => {
      mkdirSync(join(root, name, 'node_modules'), { recursive: true })
      if (aged) utimesSync(join(root, name), old, old)
    }
    make('0.2.2-rc.1.installing-111') // crashed earlier run → removed
    make('0.2.1-rc.2.installing-222') // another version, crashed → removed
    make('0.2.2-rc.1.installing-333') // its installer is still running → kept
    make('0.2.2-rc.1.installing-444', { aged: false }) // created after this process started → kept
    make(`0.2.2-rc.1.installing-${process.pid}`) // this process → kept (ensureLocalDsh recreates it)
    make('0.2.2-rc.1') // a finished install → kept
    const logs = []
    const removed = removeStaleInstalls(root, { startedAt: Date.now() - 60_000, running: (pid) => pid === 333, log: (m) => logs.push(m) })
    assert.deepEqual(removed.sort(), ['0.2.1-rc.2.installing-222', '0.2.2-rc.1.installing-111'])
    assert.deepEqual(readdirSync(root).sort(), ['0.2.2-rc.1', '0.2.2-rc.1.installing-333', '0.2.2-rc.1.installing-444', `0.2.2-rc.1.installing-${process.pid}`].sort())
    assert.equal(logs.length, 1)
    assert.match(logs[0], /removed 2 unfinished DSH CLI install/)
    assert.deepEqual(removeStaleInstalls(join(root, 'missing')), [], 'no .dsh-cli folder yet')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ensureLocalDsh: notice before the download, stale installs removed, a busy rename retried; a failed rename leaves no orphan', () => {
  const root = fakeFramework('0.2.2-rc.1')
  try {
    const stale = join(root, '.dsh-cli', '0.2.2-rc.1.installing-999999')
    mkdirSync(join(stale, 'node_modules'), { recursive: true })
    const old = Date.now() / 1000 - 3600
    utimesSync(stale, old, old)
    const logs = []
    const fakeInstall = ({ cwd, version }) => { logs.push(`install ${version}`); fakeCli(cwd, version); return 0 }
    let busy = 2
    const bin = ensureLocalDsh({
      framework: root, version: '0.2.2-rc.1', log: (m) => logs.push(m), install: fakeInstall,
      retry: { sleep: () => {}, rename: (from, to) => { if (busy-- > 0) throw fsError('EBUSY'); renameSync(from, to) } },
    })
    assert.equal(bin, localDshBin(root, '0.2.2-rc.1'))
    assert.ok(!existsSync(stale), 'the stale install was removed')
    assert.deepEqual(readdirSync(join(root, '.dsh-cli')), ['0.2.2-rc.1'], 'no temporary folder left')
    const notice = logs.findIndex((m) => /about 900 MB/.test(m) && /few minutes/.test(m))
    assert.ok(notice >= 0 && notice < logs.indexOf('install 0.2.2-rc.1'), 'the size notice comes before the download')
    assert.equal(logs.filter((m) => /EBUSY .*retrying/.test(m)).length, 2)

    // the rename never succeeds: a clear error, and the ~900 MB temporary folder is not left behind
    rmSync(join(root, '.dsh-cli'), { recursive: true, force: true })
    assert.throws(() => ensureLocalDsh({
      framework: root, version: '0.2.2-rc.1', log: () => {}, install: fakeInstall,
      retry: { sleep: () => {}, rename: () => { throw fsError('EPERM') } },
    }), /could not move the DSH CLI.*EPERM.*Antivirus/s)
    assert.deepEqual(readdirSync(join(root, '.dsh-cli')), [])

    // npm fails: the temporary folder is removed as well
    assert.throws(() => ensureLocalDsh({ framework: root, version: '0.2.2-rc.1', log: () => {}, install: () => 1 }), /npm install @deepseek-ai\/dsh@0\.2\.2-rc\.1 failed \(exit 1\)/)
    assert.deepEqual(readdirSync(join(root, '.dsh-cli')), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
