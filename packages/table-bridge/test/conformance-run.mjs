// The Bridge v1 conformance suite of @dsh-bridge/protocol against table-bridge, through the GENERIC HTTP adapter (the path any
// business system takes). runConformance('sqlite') or runConformance('postgres') (FW_TEST_DATABASE_URL; skipped when unset).
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { listen } from '@dsh-bridge/server-kit'
import { BFF_SECRET, exampleApp, pgAvailable, SERVICE_TOKEN } from './helpers.mjs'

export async function runConformance(kind) {
  const skip = kind === 'postgres' ? await pgAvailable() : null
  if (skip) {
    test(`table-bridge conformance on ${kind}`, { skip }, () => {})
    return
  }
  const protocolDir = dirname(fileURLToPath(import.meta.resolve('@dsh-bridge/protocol/package.json')))
  const { collectChecks, runSuite } = await import(pathToFileURL(join(protocolDir, 'conformance', 'suite.mjs')).href)
  const { createHttpTarget } = await import(pathToFileURL(join(protocolDir, 'conformance', 'adapters', 'http.mjs')).href)

  const ctx = await exampleApp(kind, 'conformance')
  await ctx.app.poll() // the baseline
  const http = await listen(ctx.app.handler, { port: 0, host: '127.0.0.1' })
  globalThis.__tableBridge = ctx
  after(async () => { await http.stop(); await ctx.cleanup() })

  const target = await createHttpTarget({
    BRIDGE_BASE_URL: http.base,
    BRIDGE_SERVICE_TOKEN: SERVICE_TOKEN,
    BRIDGE_BFF_SECRET: BFF_SECRET,
    BRIDGE_FIXTURES: fileURLToPath(new URL('./fixtures.mjs', import.meta.url)),
  })
  target.name = `table-bridge (${kind})`
  runSuite(target)

  test(`table-bridge on ${kind} passes EVERY conformance check: no failure, no skip, no known gap`, () => {
    const all = collectChecks().map((c) => c.id).sort()
    assert.deepEqual(Object.keys(target.knownGaps), [], 'no known gaps declared')
    assert.deepEqual(target.results.filter((r) => r.state !== 'pass').map((r) => `${r.id} ${r.state}: ${r.note}`), [])
    assert.deepEqual(target.results.map((r) => r.id).sort(), all, 'every check of the suite ran')
    assert.equal(target.manifestSource, 'GET /manifest', 'the manifest came from GET /bridge/v1/manifest')
    console.log(`# conformance (${kind}): ${target.results.filter((r) => r.state === 'pass').length} / ${all.length} checks passed`)
  })
}
