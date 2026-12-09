// dsh-profile/: the DSH product profile of overtime-requests (SKILL §7) stays a filled-in copy of profile/template that matches the manifest and the app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadManifest } from '@dsh-bridge/server-kit'
import { checkProfilePatch } from '../../../profile/scripts/check.mjs'
import { knowledgeRules } from '../../../plugins/knowledge/src/rules.js'
import { feedbackRules, groundingRules } from '../../../plugins/grounding/src/rules.js'
import { manifestProposeTools } from '../../../plugins/tools/src/manifest-proposals.js'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const PROFILE = '../dsh-profile/'
const TEMPLATE = '../../../profile/template/'
const patch = read(`${PROFILE}cordis.patch.yml`)
const { manifest } = loadManifest({ file: fileURLToPath(new URL('../bridge.manifest.yaml', import.meta.url)) })
const topLevelIds = (text) => [...text.matchAll(/^- id: (\S+)$/gm)].map((m) => m[1]).sort()
const line = (re) => re.exec(patch)?.[1]

test('dsh-profile: closed product values, no placeholder, a link-guard URL (profile/scripts/check.mjs)', () => {
  const r = checkProfilePatch(patch)
  assert.deepEqual(r.findings, [])
  assert.equal(r.ok, true)
})

test('dsh-profile: the template\'s bundles and pinned DSH, plus plugin-knowledge and plugin-grounding right after plugin-identity', () => {
  const mine = JSON.parse(read(`${PROFILE}package.json`))
  const template = JSON.parse(read(`${TEMPLATE}package.json`))
  assert.deepEqual(mine.dependencies, { ...template.dependencies, '@dsh-bridge/plugin-knowledge': 'file:{{FRAMEWORK_ROOT}}/plugins/knowledge', '@dsh-bridge/plugin-grounding': 'file:{{FRAMEWORK_ROOT}}/plugins/grounding' })
  const bundles = [...template.dsh.profile.bundles]
  bundles.splice(bundles.indexOf('@dsh-bridge/plugin-identity') + 1, 0, '@dsh-bridge/plugin-knowledge', '@dsh-bridge/plugin-grounding')
  assert.deepEqual(mine.dsh.profile.bundles, bundles, 'the citation guard and the number check are inserted after the link guard')
  assert.deepEqual(mine.dshBridge, template.dshBridge)
  for (const file of ['cordis.yml', 'pnpm-workspace.yaml']) assert.equal(read(`${PROFILE}${file}`), read(`${TEMPLATE}${file}`), file)
  assert.deepEqual(topLevelIds(patch), topLevelIds(read(`${TEMPLATE}cordis.patch.yml`)))
})

test('dsh-profile: the registry entry matches the manifest and the app (id, namespace, port, token variable, no generated clash)', () => {
  assert.equal(line(/^ {6}- id: (\S+)/m), manifest.system.id)
  assert.equal(line(/^ {8}name: (.+?)\s{2,}#/m), manifest.system.name)
  const ns = line(/^ {8}namespace: (\S+)/m)
  for (const t of manifest.tools) assert.ok(t.name.startsWith(`${ns}_`), `${t.name} is in namespace ${ns}_`)
  assert.equal(line(/^ {8}generateTools: (\S+)/m), 'false', 'bridge-tools generates the read tools after the knowledge module')
  assert.equal(line(/^ {8}serviceTokenEnv: (\S+)/m), 'OVERTIME_SERVICE_TOKEN')
  assert.equal(line(/^ {8}apiUrlEnv: (\S+)/m), 'OVERTIME_API_URL')
  const server = read('../src/server.mjs')
  const port = /env\.OVERTIME_PORT \|\| (\d+)/.exec(server)?.[1]
  assert.equal(line(/^ {8}apiUrl: (\S+)/m), `http://127.0.0.1:${port}`)
  for (const m of patch.matchAll(/'http:\/\/127\.0\.0\.1:(\d+)'/g)) assert.equal(m[1], port, 'every web URL default is this example')
  assert.match(patch, /^ {6}- \{ module: '@dsh-bridge\/plugin-knowledge', application: overtime-requests \}$/m)
  for (const route of ['/overtime-requests']) assert.ok(manifest.web.routes.includes(route), `the approval card links ${route}, a manifest route`)
})

test('dsh-profile: the propose tool comes from the manifest (generateProposals) with a kind the app accepts', async () => {
  assert.match(patch, /^ {4}generateProposals: true\b/m)
  const sent = []
  const { tools, skipped } = manifestProposeTools({ namespace: 'overtime', name: manifest.system.name, manifest: () => manifest }, {
    requestJson: async (_n, _p, _q, o) => { sent.push(o.body); return { proposal: { id: 'p1', kind: o.body.kind, status: 'pending' } } },
  })
  assert.deepEqual(skipped, [])
  assert.deepEqual(tools.map((t) => t.name), ['overtime_propose_new_date', 'overtime_propose_answer_feedback'])
  await assert.rejects(tools[0].execute({ overtimeRequestId: 'ot-1', workDate: '2026-02-30' }), /real date/)
  await assert.rejects(tools[0].execute({ overtimeRequestId: 'ot-1', workDate: '2026-12-21', hours: 8 }), 'the hours are not the AI to change')
  await tools[0].execute({ overtimeRequestId: 'ot-1', workDate: '2026-12-21' })
  // answer feedback: flat arguments (the tools and sources as strings); the business system checks them again
  await tools[1].execute({ reason: 'wrong_fact', tools: 'overtime_knowledge_search', sources: 'https://overtime.example/handbook/overtime-policy#monthly-cap', lang: 'en' })
  await assert.rejects(tools[1].execute({ reason: 'angry' }))
  assert.deepEqual(sent, [
    { kind: 'overtime_new_date', payload: { overtimeRequestId: 'ot-1', workDate: '2026-12-21' } },
    { kind: 'overtime_answer_feedback', payload: { reason: 'wrong_fact', tools: 'overtime_knowledge_search', sources: 'https://overtime.example/handbook/overtime-policy#monthly-cap', lang: 'en' } },
  ])
  assert.match(read('../src/app.mjs'), /proposalKinds: \{\s*overtime_new_date: \{/, 'the app registers that kind')
  assert.match(read('../src/app.mjs'), /hooks\.proposalKinds\.overtime_answer_feedback = feedbackProposalKind\(/, '… and the feedback kind')
})

test('dsh-profile: the presets carry the knowledge rules; every playbook agent has a preset', () => {
  for (const ruleLine of knowledgeRules('overtime_knowledge_search').split('\n')) assert.ok(patch.includes(ruleLine.trim()), `rule: ${ruleLine}`)
  // … and the figure rules of the number check, in both presets
  for (const ruleLine of groundingRules('en').split('\n')) assert.equal(patch.split(ruleLine.trim()).length - 1, 2, `figure rule: ${ruleLine}`)
  // … and the rules of the statistics tool and answer feedback
  for (const ruleLine of feedbackRules({ stats: 'overtime_request_stats', feedback: 'overtime_propose_answer_feedback' }).split('\n')) assert.equal(patch.split(ruleLine.trim()).length - 1, 2, `statistics / feedback rule: ${ruleLine}`)
  const presets = [...patch.matchAll(/^ {8}id: (\S+)$/gm)].map((m) => m[1])
  for (const [id, pb] of Object.entries(manifest.playbooks ?? {})) assert.ok(presets.includes(pb.agent), `playbook ${id}: preset ${pb.agent}`)
  assert.ok(!/tool-(bash|pwsh|fs|web|subagent)/.test(patch.replace(/^\s*#.*$/gm, '')), 'business tools only')
})
