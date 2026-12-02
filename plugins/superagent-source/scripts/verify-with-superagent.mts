// Verifies the bridge kind against dsh-superagent's REAL SourceRegistry, HealthBoard, Engine, Store and settingsPolicy
// (the host of docs/008-cookbook.md section 11), with the real examples/purchase-requests as the Bridge v1 system.
// usage (from the framework root, after `pnpm install`):
//   git clone https://github.com/deepseek-ai/dsh-superagent-prototype <dir> && (cd <dir> && pnpm install --ignore-scripts)
//   node --experimental-transform-types plugins/superagent-source/scripts/verify-with-superagent.mts <dir>
// Not part of `pnpm test` (it needs the superagent checkout); it prints each step and ends with OK.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const [sa] = process.argv.slice(2)
if (!sa) throw new Error('usage: verify-with-superagent.mts <dsh-superagent-prototype checkout>')
const fw = fileURLToPath(new URL('../../..', import.meta.url))
const u = (root: string, p: string) => pathToFileURL(join(root, p)).href
const { Engine } = await import(u(sa, 'src/core/index.ts'))
const { SourceRegistry } = await import(u(sa, 'src/sources/registry.ts'))
const { HealthBoard } = await import(u(sa, 'src/infra/health.ts'))
const { Store } = await import(u(sa, 'src/app/store.ts'))
const { Commands } = await import(u(sa, 'src/infra/commands.ts'))
const { SettingsSchema, settingsPolicy } = await import(u(sa, 'src/policy.ts'))
const { sourceContextOf } = await import(u(sa, 'src/app/source-context.ts'))
const { testDeployment } = await import(u(sa, 'tests/fixtures/deployment.ts'))
const plugin = await import(u(fw, 'plugins/superagent-source/src/index.js'))
const { createApplicationRegistry } = await import(u(fw, 'packages/dsh-core/src/index.js'))
const { startServer } = await import(u(fw, 'examples/purchase-requests/src/app.mjs'))

const serviceToken = 'verify-service-token-00000000'
const server = await startServer({ serviceToken, bffSecret: 'verify-bff-secret-0000000000000000' })
const { app } = server
const approver = await app.createUser({ loginId: 'approver1', password: 'pw-verify-1', role: 'manager', displayName: 'A' })
const staff = await app.createUser({ loginId: 'staff1', password: 'pw-verify-2', role: 'staff', displayName: 'S', approverId: approver.id })
const { purchaseRequest } = await app.requestPurchase(staff, { item: 'Stand', quantity: 2, amount: 12800 })
app.data.requests.get(purchaseRequest.id).createdAt = new Date(Date.now() - 3 * 86_400_000)
await app.scanUnanswered()

const registry = createApplicationRegistry({ applications: [{ id: 'purchase-requests', apiUrl: server.base, serviceToken, manifestUrl: '/bridge/v1/manifest' }], logger: { info() {}, warn() {}, error() {} } })
const store = new Store(join(mkdtempSync(join(tmpdir(), 'bridge-verify-')), 'db.sqlite'))
store.saveSettings(SettingsSchema.parse({
  sources: { bridge: { enabled: true, config: { systems: [{ id: 'purchase-requests', listen: 'all', addressed: 'purchase.decided', actor: 'requesterUserId' }] } } },
  policy: { sources: { bridge: { allowed: [{ id: `purchase-requests:${staff.id}` }], admission: { 'purchase-requests': { unlistedUnaddressed: 'inferred' } } } } },
}))
const board = new HealthBoard()
const sources = new SourceRegistry(() => store.settings(), board)
const kind = plugin.createBridgeKind({ registry: () => registry, config: () => sources.instance('bridge')?.config })
const unregister = sources.register(kind)
const requests: unknown[] = []
const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources),
  assessor: { request: (r: unknown) => { requests.push(r) } }, executor: { start() {}, deliver() {}, stop() {} },
  outbox: { send() {}, status: () => undefined, withdraw() {} } })
const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
const received: Record<string, unknown> = {}
const seen: Record<string, any> = {}
const receive = async (trigger: any) => { const result = await engine.receive(trigger); engine.evaluateDue(); received[trigger.meta.type + '#' + trigger.meta.eventId] = result; seen[trigger.meta.eventId] = trigger; return result }
const ctx = sourceContextOf({ store, engine, outbox: { send: (m: any) => { store.receipts.add(m) } }, commands, sources,
  deployment: testDeployment(), ready: Promise.resolve(), configured: () => true, receive } as any, kind)
const config = () => sources.instance('bridge').config
const idOf = (eventId: number) => plugin.key('bridge', 'purchase-requests', String(eventId))

assert.equal(sources.instance('bridge')?.enabled, true)
assert.deepEqual(sources.policyPart('bridge')?.allowed, [{ id: `purchase-requests:${staff.id}` }])
assert.deepEqual(sources.declarations().map((d: any) => d.kind), ['bridge'])
console.log('1 registry: kind registered; config, policy part, admission and environment accepted by the real SourceRegistry')

const r = await plugin.pollSystem(ctx, { registry: () => registry, config: config(), system: 'purchase-requests' })
console.log('2 round 1:', JSON.stringify(r), 'cursor', store.get(plugin.cursorKey('purchase-requests')), 'receive results', JSON.stringify(received))
console.log('  purchase.unanswered candidate strength:', engine.candidate(idOf(1))?.strength)
assert.equal(engine.candidate(idOf(1))?.strength, 'inferred')
assert.equal(received['approval.requested#2'], 'filtered')

const login = await fetch(`${server.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ loginId: 'approver1', password: 'pw-verify-1' }) })
const cookie = login.headers.get('set-cookie')!.split(';')[0]
const decided = await fetch(`${server.base}/api/approvals/${purchaseRequest.approvalId ?? app.data.requests.get(purchaseRequest.id).approvalId}/decision`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve' }) })
console.log('3 decide via web:', decided.status, decided.status >= 300 ? await decided.text() : '')
const r2 = await plugin.pollSystem(ctx, { registry: () => registry, config: config(), system: 'purchase-requests' })
console.log('  round 2:', JSON.stringify(r2), 'cursor', store.get(plugin.cursorKey('purchase-requests')), 'receive results', JSON.stringify(received))
for (const id of [3, 4]) console.log(`  event ${id} candidate:`, engine.candidate(idOf(id))?.strength ?? '(none: filtered, or queued behind the Eval of event 1 on the same Thread)')
const gate = settingsPolicy(store.settings(), sources).gate
const freshThread = { key: 'x', subscriptions: [], pending: [] }
console.log('  real gate, purchase.decided (requester on the allowed list, type marked addressed):', JSON.stringify(gate(seen[4], freshThread, [])))
assert.equal(gate(seen[4], freshThread, []).strength, 'explicit')
const unlisted = { ...seen[4], actor: { source: 'bridge', id: 'purchase-requests:someone-else' } }
console.log('  real gate, same event by someone not on the list:', JSON.stringify(gate(unlisted, freshThread, [])))
const bot = { ...seen[1], human: false, actor: { source: 'bridge', id: 'purchase-requests:svc' } }
console.log('  real gate, a non-person sender that names an actor:', JSON.stringify(gate(bot, freshThread, [])))

ctx.state.set(plugin.cursorKey('purchase-requests'), undefined)
const before = requests.length
for (const k of Object.keys(received)) delete received[k]
const replay = await plugin.pollSystem(ctx, { registry: () => registry, config: config(), system: 'purchase-requests' })
console.log('4 replay:', JSON.stringify(replay), JSON.stringify(received), 'new assessments requested:', requests.length - before)

const message = { id: 'verify-msg-1', kind: 'reply', text: 'Noted: decide today.', ticketId: 't', channel: { source: 'bridge', thread: `bridge:purchase-requests:purchase_request:${purchaseRequest.id}`, address: { system: 'purchase-requests', aggregateType: 'purchase_request', aggregateId: purchaseRequest.id, eventId: '1' } } }
console.log('5 channelAllowed:', sources.channelAllowed(message.channel), 'send:', await sources.send(message, commands), 'again:', await sources.send(message, commands))
console.log('  link:', JSON.stringify(sources.link(message.channel, {})))
console.log('  find:', JSON.stringify(sources.find(`purchase-requests:purchase_request:${purchaseRequest.id}`)))
console.log('  scope (unlisted):', JSON.stringify(sources.scope({ source: 'bridge', meta: { system: 'hr' } })))
ctx.report('bridge', { state: 'ready', detail: 'verify' })
try { ctx.report('github', { state: 'ready', detail: 'x' }); console.log('  report on an undeclared entry: allowed?!') } catch { console.log('  report on an undeclared entry: refused') }
unregister()
console.log('6 unregistered; scope now:', JSON.stringify(sources.scope({ source: 'bridge', meta: { system: 'purchase-requests' } })))
store.close()
await server.stop()
console.log('OK')
