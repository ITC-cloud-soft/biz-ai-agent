// dsh-profile/: the DSH product profile of this example (docs/QUICKSTART_DSH.md) stays a filled-in copy of profile/template.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { checkProfilePatch } from '../../../profile/scripts/check.mjs'
import { buildManifest, loadConfig } from '../src/index.mjs'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const PROFILE = '../dsh-profile/'
const TEMPLATE = '../../../profile/template/'
const patch = read(`${PROFILE}cordis.patch.yml`)
const topLevelIds = (text) => [...text.matchAll(/^- id: (\S+)$/gm)].map((m) => m[1]).sort()

test('dsh-profile: closed product values, no placeholder, a link-guard URL (profile/scripts/check.mjs)', () => {
  const r = checkProfilePatch(patch)
  assert.deepEqual(r.findings, [])
  assert.equal(r.ok, true)
})

test('dsh-profile: the same bundles, pinned DSH and boilerplate as profile/template', () => {
  const mine = JSON.parse(read(`${PROFILE}package.json`))
  const template = JSON.parse(read(`${TEMPLATE}package.json`))
  assert.deepEqual(mine.dependencies, template.dependencies)
  assert.deepEqual(mine.dsh, template.dsh)
  assert.deepEqual(mine.dshBridge, template.dshBridge)
  for (const file of ['cordis.yml', 'pnpm-workspace.yaml']) assert.equal(read(`${PROFILE}${file}`), read(`${TEMPLATE}${file}`), file)
  assert.deepEqual(topLevelIds(patch), topLevelIds(read(`${TEMPLATE}cordis.patch.yml`)))
})

test('dsh-profile: the registry entry matches the example configuration (id, namespace of the generated tools)', () => {
  const config = loadConfig({ file: fileURLToPath(new URL('../examples/requests.table-bridge.yaml', import.meta.url)) }, {
    env: { TABLE_BRIDGE_SERVICE_TOKEN: 'a'.repeat(32), TABLE_BRIDGE_BFF_SECRET: 'b'.repeat(32) },
  })
  const manifest = buildManifest(config)
  const id = /^ {6}- id: (\S+)/m.exec(patch)?.[1]
  const namespace = /^ {8}namespace: (\S+)/m.exec(patch)?.[1]
  assert.equal(id, manifest.system.id)
  const readTools = manifest.tools.filter((t) => t.access !== 'propose').map((t) => t.name)
  assert.ok(readTools.length > 0)
  for (const name of readTools) assert.ok(name.startsWith(`${namespace}_`), `${name} is in namespace ${namespace}_`)
  assert.match(patch, /^ {8}serviceTokenEnv: TABLE_BRIDGE_SERVICE_TOKEN\b/m)
  assert.match(patch, new RegExp(`^ {8}apiUrl: http://127\\.0\\.0\\.1:${config.server.port}\\b`, 'm'))
})
