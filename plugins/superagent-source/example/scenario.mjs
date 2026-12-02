// The example: examples/purchase-requests (a real Bridge v1 business system, in memory) wakes the `bridge` Source.
//
// dsh-superagent itself is played by a recording host (test/fakes.mjs fakeOrchestrator): it stores Triggers the way
// superagent's Engine does (once per id, filtered by the kind's scope) and gives the strength its gate would give. What a
// real superagent would then decide and write is played by one reply this script sends through the Source's Channel.
import { randomBytes } from 'node:crypto'
import { createApplicationRegistry } from '@dsh-bridge/dsh-core'
import { startServer } from '@dsh-bridge/example-purchase-requests/src/app.mjs'
import { attach } from '../src/index.js'
import { fakeOrchestrator, quietLogger, until } from '../test/fakes.mjs'

export const SYSTEM = 'purchase-requests'

/** Runs the whole story; `say(line)` narrates. Returns what happened, for the test. */
export async function runScenario({ say = () => {}, locale = 'en' } = {}) {
  const serviceToken = `example-${randomBytes(16).toString('hex')}`
  const password = `pw-${randomBytes(9).toString('hex')}`
  const server = await startServer({ locale, serviceToken, bffSecret: randomBytes(24).toString('hex') })
  const { app } = server
  const stops = [() => server.stop()]
  try {
    // fictional employees: approver1 decides for staff1; one request of staff1 has waited 3 days
    const approver = await app.createUser({ loginId: 'approver1', password, role: 'manager', displayName: 'Morgan Approver' })
    const staff = await app.createUser({ loginId: 'staff1', password, role: 'staff', displayName: 'Sam Staff', approverId: approver.id })
    const { purchaseRequest } = await app.requestPurchase(staff, { item: 'Laptop stand', quantity: 2, amount: 12800 })
    app.data.requests.get(purchaseRequest.id).createdAt = new Date(Date.now() - 3 * 86_400_000)
    say(`purchase-requests is up on ${server.base} (in memory, fictional employees)`)

    // 1. the business system speaks first: its scheduled scan writes purchase.unanswered (and the internal approval.requested)
    const [scanned] = await app.scanUnanswered()
    say(`${scanned.requestNo} has waited 3 days: the system wrote purchase.unanswered (+ approval.requested, internal to the approval cards)`)

    // 2. the DSH side: the application registry holds the URL and the service token (never superagent's settings)
    const registry = createApplicationRegistry({
      applications: [{ id: SYSTEM, apiUrl: server.base, serviceToken, manifestUrl: '/bridge/v1/manifest' }], logger: quietLogger(),
    })
    // 3. superagent (recorded): the Source lists purchase-requests and receives every event; nobody is on the allowed list,
    //    and the admission table makes a system event an inferred candidate for the assessment
    const host = fakeOrchestrator({
      settings: { bridge: { enabled: true, config: { systems: [{ id: SYSTEM, listen: 'all' }], pollSeconds: 5 } } },
      policy: { bridge: { allowed: [] } },
      admission: { [SYSTEM]: { unlistedUnaddressed: 'inferred' } },
    })
    const dispose = attach(host, { registry: () => registry, log: { info: (f, k) => say(f.replace('%s', k).replace('[superagent-bridge-source] ', '')), error: (...a) => say(a.join(' ')) } })
    stops.unshift(dispose)
    await until(() => host.health.get('bridge')?.state === 'ready', 10_000)
    const triggers = [...host.triggers.values()]
    for (const t of triggers) {
      const result = host.results.find((r) => r.id === t.id)?.result
      say(`Trigger ${t.id.slice(0, 8)}… ${t.meta.type} → ${result}${result === 'stored' ? `, strength ${host.gate(t)}` : ''}`)
      say(`  Thread ${t.threads[0].source}:${t.threads[0].id}; actor ${t.actor.id || '(none: a system event)'}`)
      say(`  ${t.text.replace(/\n/g, '\n  ')}`)
    }
    say(`health: ${JSON.stringify(host.health.get('bridge'))}`)

    // 4. what the agent sends back (here written by this script): a note on the request, into the business system
    const trigger = triggers.find((t) => t.meta.type === 'purchase.unanswered')
    const reply = { id: `reply-${trigger.id}`, kind: 'reply', ticketId: 'example-ticket',
      text: 'This request has waited 3 days. Suggest: decide today, or ask the requester whether 2 units are still needed.',
      channel: trigger.channel }
    const first = await host.sources.send(reply)
    const repeat = await host.sources.send(reply)
    say(`reply through the Channel: ${first}; sent again (Outbox retry): ${repeat} — recorded once`)

    // 5. people decide: the approver sees the note pending review in purchase-requests
    const login = await fetch(`${server.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ loginId: 'approver1', password }) })
    const cookie = login.headers.get('set-cookie').split(';')[0]
    const listed = await (await fetch(`${server.base}/bridge/v1/proposals?kind=agent_note`, { headers: { cookie } })).json()
    for (const p of listed.proposals) say(`approver1 sees proposal ${p.kind} (${p.status}) on ${p.payload?.subjectType} ${p.payload?.subjectId}`)

    // what superagent's gate makes of each Trigger, read while the kind is still registered
    const strengths = Object.fromEntries(triggers.map((t) => [t.id, host.gate(t)]))
    const health = host.health.get('bridge')
    await dispose()
    stops.shift()
    return { strengths, triggers, results: host.results, health, first, repeat, proposals: listed.proposals, cursor: host.state.get(`bridge-cursor:${SYSTEM}`), host, purchaseRequest }
  } finally {
    for (const stop of stops) await stop()
  }
}
