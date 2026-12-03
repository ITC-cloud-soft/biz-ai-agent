// Conformance fixtures for table-bridge (the BRIDGE_FIXTURES module of the generic HTTP adapter of @dsh-bridge/protocol).
// The instance runs in this process (globalThis.__tableBridge = { app, table }): people are created through the system's own
// admin API; rows are written by "your app" (a connection of its own to the table), and the poller turns them into events.
import { randomBytes, randomUUID } from 'node:crypto'
import { createEventWriter, EventRejected, sha256 } from '@dsh-bridge/server-kit'

class Rollback extends Error {}

export default async function createFixtures({ baseUrl }) {
  const ctx = globalThis.__tableBridge
  if (!ctx) throw new Error('start the instance in this process first (test/conformance.test.mjs)')
  const { app, table } = ctx
  const emitEvent = createEventWriter(app.manifest)
  const rnd = () => randomBytes(4).toString('hex')
  const probes = []

  const http = async (method, path, headers = {}, body) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers }
  }
  const expect = (r, status, what) => {
    if (r.status !== status) throw new Error(`${what}: expected ${status}, got ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const cookieOf = async (loginId, password) => {
    const r = await http('POST', '/api/auth/login', {}, { loginId, password })
    expect(r, 200, `login ${loginId}`)
    return r.headers.get('set-cookie').split(';')[0]
  }

  const rootPassword = `pw-${randomBytes(12).toString('hex')}`
  const rootUser = await app.createUser({ loginId: `cf-root-${rnd()}`, password: rootPassword, role: 'admin', displayName: `Test Root ${rnd()}` })
  const root = { id: rootUser.id, role: 'admin', headers: { cookie: await cookieOf(rootUser.loginId, rootPassword) } }

  async function newEmployee(role) {
    const real = { admin: 'admin', manager: 'manager', staff: 'staff', billing: 'staff' }[role]
    if (!real) throw new Error(`no role mapping for "${role}"`)
    const loginId = `cf-${real}-${rnd()}`
    const password = `pw-${randomBytes(12).toString('hex')}`
    const displayName = `Test ${real} ${rnd()}`
    const created = expect(await http('POST', '/api/admin/users', root.headers, { loginId, password, role: real, displayName }), 201, 'create employee')
    probes.push(displayName)
    return { id: created.user.id, role: real, ref: created.user.ref, headers: { cookie: await cookieOf(loginId, password) } }
  }

  /** Your app writes a row; the poller turns it into events. */
  async function rowEvents(row, change) {
    const id = await table.insert(row)
    let created = await app.poll()
    if (change) {
      await table.setStatus(id, change)
      created = await app.poll()
    }
    return { id, created }
  }

  const employees = { admin: await newEmployee('admin'), manager: await newEmployee('manager'), staff: await newEmployee('staff') }
  let requester = null

  return {
    platform: `t${rnd()}`,
    personalBotPlatform: 'weixin',
    capabilities: { personalBots: true, approvals: true },
    roles: Object.keys(app.manifest.roles),
    employees,
    newEmployee,
    probes: async () => [...probes],
    hooks: {
      latestEventCursor: () => app.store.latestEventId(),
      expireLinkCode: (emp) => app.store.expireLinkCodes(emp.id),
      expireDelegation: (token) => app.store.expireDelegation(sha256(token)),
      revokeSession: async (emp) => { expect(await http('POST', '/api/auth/logout', emp.headers), 200, 'logout') },
      deactivateEmployee: async (emp) => { expect(await http('PATCH', `/api/admin/users/${emp.id}`, root.headers, { active: false }), 200, 'deactivate') },
      // request.open is told to the row's assignee
      emitNotifiableEvent: async ({ employee }) => {
        const ref = employee.ref ?? (await app.users.get(employee.id)).ref
        const { created } = await rowEvents({ title: 'Conformance row', status: 'open', assignee: ref })
        const hit = created.find((c) => c.type === 'request.open')
        if (!hit) throw new Error('the poller did not emit request.open for the new row')
        return { eventId: hit.eventId, type: 'request.open' }
      },
      createPendingApproval: async () => {
        requester ??= await newEmployee('staff')
        const { created } = await rowEvents({ title: 'Conformance approval', status: 'pending_approval', requester: requester.ref })
        const hit = created.find((c) => c.type === 'approval.requested')
        if (!hit) throw new Error('the poller did not open an approval')
        return { approvalId: hit.approvalId, approverRole: 'manager' }
      },
      produceEvents: async () => {
        requester ??= await newEmployee('staff')
        await rowEvents({ title: 'Conformance events', status: 'open', assignee: requester.ref }, 'done')
        await rowEvents({ title: 'Conformance events', status: 'pending_approval', requester: requester.ref })
      },
      // never leaves an event behind: an accepted write is rolled back
      tryEmitEvent: async ({ type, payload }) => {
        try {
          await app.store.tx(async (t) => {
            await emitEvent(t, { type, aggregateType: 'conformance', aggregateId: randomUUID(), payload })
            throw new Rollback()
          })
          return { accepted: true }
        } catch (error) {
          if (error instanceof Rollback) return { accepted: true }
          if (error instanceof EventRejected) return { accepted: false, reason: error.reason }
          throw error
        }
      },
      proposalSample: async () => {
        const staff = await newEmployee('staff')
        const id = await table.insert({ title: 'Conformance proposal', status: 'open', assignee: staff.ref })
        return { role: 'manager', reviewerRole: 'manager', kind: 'request_status', payload: { recordId: id, status: 'done' } }
      },
      proposalForbiddenSample: async () => {
        const id = await table.insert({ title: 'Conformance forbidden', status: 'open' })
        return { role: 'staff', kind: 'agent_note', payload: { subjectType: 'request', subjectId: id, eventId: 1, messageId: `m-${rnd()}`, messageKind: 'note', text: 'probe' } }
      },
      writeProbes: [
        { method: 'POST', path: '/api/approvals/{id}/decision', body: { action: 'approve' } },
        { method: 'POST', path: '/api/admin/users', body: { loginId: 'probe-user', password: 'probe-password', role: 'admin', displayName: 'x' } },
        { method: 'PATCH', path: '/api/admin/users/{id}', body: { active: false } },
        { method: 'PUT', path: '/bridge/v1/me/notification-preferences', body: { types: {} } },
      ],
    },
    stop: async () => {},
  }
}

export const knownGaps = {}
