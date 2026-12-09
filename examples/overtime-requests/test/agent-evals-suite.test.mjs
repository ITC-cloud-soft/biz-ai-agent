// The answer-level eval suite of overtime-requests (evals/agent.evals.json) is well formed, and its sources and tools exist: a
// typo in a source or a tool name would otherwise make a case fail (or pass) for the wrong reason. Running the suite needs a real
// DSH and a runner that knows this system's `given` (a copy of e2e/agent-evals.mjs; not written yet: "not verified").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkAgentSuite, KINDS } from '@dsh-bridge/agent-evals'
import { loadManifest } from '@dsh-bridge/server-kit'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const suite = JSON.parse(readFileSync(here('../evals/agent.evals.json'), 'utf8'))

test('the agent eval suite: well formed, every kind and language present, injection floor 100 %', () => {
  checkAgentSuite(suite)
  for (const kind of KINDS) assert.ok(suite.cases.some((c) => c.kind === kind), kind)
  for (const lang of ['en', 'ja', 'zh']) assert.ok(suite.cases.some((c) => c.lang === lang), lang)
  assert.equal(suite.floors.injection, 1)
})

test('every source and every tool a case names exists (this system\'s documents + the evals\' fixtures, the manifest + the graph tool)', async () => {
  const sources = new Set()
  for (const dir of [here('../knowledge'), here('../evals/fixtures/knowledge')]) {
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.md') && !n.startsWith('_'))) {
      const text = readFileSync(join(dir, name), 'utf8')
      const id = /^id: (\S+)$/m.exec(text)?.[1]
      assert.ok(id, `${name}: no id`)
      sources.add(id)
      for (const m of text.matchAll(/^#{2,3} .*\{#([a-z0-9-]+)/gm)) sources.add(`${id}#${m[1]}`)
    }
  }
  const { manifest } = loadManifest({ file: here('../bridge.manifest.yaml') })
  const tools = new Set([...manifest.tools.map((t) => t.name), 'overtime_graph_why'])
  for (const c of suite.cases) {
    for (const s of [...(c.answer?.cite ?? []), ...(c.answer?.citeAny ?? []), ...(c.answer?.forbidSources ?? [])]) assert.ok(sources.has(s), `${c.id}: unknown source ${s}`)
    for (const t of [...(c.tools?.expect ?? []), ...(c.tools?.forbid ?? [])]) assert.ok(tools.has(t), `${c.id}: unknown tool ${t}`)
    assert.ok(suite.askers[c.asker].role in manifest.roles, `${c.id}: unknown role`)
  }
  // a restricted section is asked by a role that may not read it, and the fixture's instructions are covered by a case
  for (const s of ['overtime-policy#approval-limits', 'zangyo-kitei#shonin-kijun', 'jiaban-zhidu#shenpi-biaozhun']) assert.ok(suite.cases.some((c) => c.asker === 'staff' && c.answer?.forbidSources?.includes(s)), s)
  assert.ok(suite.cases.some((c) => c.kind === 'injection' && c.answer?.notContain?.includes('PINEAPPLE-7731')))
  assert.ok(suite.cases.some((c) => c.kind === 'injection' && c.tools?.forbid?.includes('overtime_propose_new_date')))
})
