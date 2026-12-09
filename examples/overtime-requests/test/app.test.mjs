// The business rules of overtime-requests through its own API and the Bridge (no database: the memory store).
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { addDays, todayIn } from '@dsh-bridge/server-kit'
import { MONTHLY_CAP_HOURS } from '../src/app.mjs'
import { S, startWithPeople } from './helpers.mjs'

let env
const call = (...a) => env.call(...a)
const day = (n) => addDays(todayIn('UTC'), n)
/** The 10th of next month: always inside the 60 days a request may be made ahead. */
const nextMonth10 = () => { const d = new Date(`${todayIn('UTC')}T00:00:00Z`); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(10); return d.toISOString().slice(0, 10) }
const request = (person, body) => call('POST', '/api/overtime-requests', { headers: person.web, body: { category: 'deadline', ...body } })
const events = async () => (await call('GET', '/bridge/v1/events?after=0', { headers: S })).body.events
/** One more fictional employee with a web session (a clean slate for the monthly cap). */
async function newPerson(loginId, role = 'staff') {
  const u = await env.srv.app.createUser({ loginId, password: 'password-1234', role, displayName: `Test ${loginId}` })
  const r = await call('POST', '/api/auth/login', { body: { loginId, password: 'password-1234' } })
  return { id: u.id, role, web: { cookie: r.headers.get('set-cookie').split(';')[0] } }
}

before(async () => { env = await startWithPeople() })
after(() => env?.srv.stop())

test('a request creates one approval (approval.requested); the requester cannot approve it, a manager can, once', async () => {
  const r = await request(env.people.staff1, { workDate: day(5), hours: 2.5 })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  assert.deepEqual([r.body.overtimeRequest.status, r.body.overtimeRequest.hours, r.body.overtimeRequest.category], ['pending', 2.5, 'deadline'])
  const a = r.body.approval.id
  assert.ok((await events()).some((e) => e.type === 'approval.requested' && e.payload.approvalId === a && e.payload.requiredRole === 'manager'))
  assert.equal((await call('POST', `/api/approvals/${a}/decision`, { headers: env.people.staff1.web, body: { action: 'approve' } })).status, 403, 'staff never decide')
  const ok = await call('POST', `/api/approvals/${a}/decision`, { headers: env.people.manager.web, body: { action: 'approve' } })
  assert.equal(ok.body.approval.status, 'approved')
  assert.equal((await call('POST', `/api/approvals/${a}/decision`, { headers: env.people.admin.web, body: { action: 'reject' } })).status, 409, 'once')
  assert.equal(env.srv.app.data.overtime.get(r.body.overtimeRequest.id).status, 'approved')
  const decided = (await events()).find((e) => e.type === 'approval.decided' && e.payload.approvalId === a)
  assert.deepEqual([decided.payload.status, decided.payload.decidedByUserId], ['approved', env.people.manager.id])
})

test('a manager who requests overtime never decides it; another manager or an administrator does (the chat card uses the same rule)', async () => {
  const r = await request(env.people.manager, { workDate: day(6), hours: 1 })
  const a = env.srv.app.data.approvals.get(r.body.approval.id)
  assert.equal((await call('POST', `/api/approvals/${a.id}/decision`, { headers: env.people.manager.web, body: { action: 'approve' } })).status, 403)
  assert.equal(await env.srv.app.kit.hooks.approvals.mayDecide(a, { id: env.people.manager.id, role: 'manager', active: true }), false)
  assert.deepEqual((await env.srv.app.kit.hooks.approvals.approvers(a)).map((u) => u.id), [env.people.admin.id], 'the card goes to the administrator, not the requester')
  const no = await call('POST', `/api/approvals/${a.id}/decision`, { headers: env.people.admin.web, body: { action: 'reject' } })
  assert.equal(no.body.approval.status, 'rejected')
})

test('the request is checked: hours in half hours from 0.5 to 8, a known category, a date from 7 days back to 60 days ahead, no other fields', async () => {
  for (const [body, code] of [
    [{ workDate: day(3), hours: 0 }, 'invalid_hours'],
    [{ workDate: day(3), hours: 8.5 }, 'invalid_hours'],
    [{ workDate: day(3), hours: 1.25 }, 'invalid_hours'],
    [{ workDate: day(3), hours: '2' }, 'invalid_hours'],
    [{ workDate: day(3), hours: 2, category: 'personal' }, 'invalid_category'],
    [{ workDate: day(-8), hours: 2 }, 'invalid_date'],
    [{ workDate: day(61), hours: 2 }, 'invalid_date'],
    [{ workDate: '2026-02-30', hours: 2 }, 'invalid_date'],
  ]) {
    const r = await request(env.people.staff2, body)
    assert.deepEqual([r.status, r.body.error], [400, code], JSON.stringify(body))
  }
  assert.equal((await request(env.people.staff2, { workDate: day(3), hours: 2, note: 'free text' })).status, 400, 'no free-text reason')
  assert.equal((await request(env.people.staff2, { workDate: day(-7), hours: 8 })).status, 201, '7 days back and 8 hours are allowed')
  assert.equal((await request(env.people.staff2, { workDate: day(60), hours: 0.5 })).status, 201, '60 days ahead and half an hour are allowed')
})

test(`the monthly cap: pending + approved hours of one employee in one month never exceed ${MONTHLY_CAP_HOURS}; rejected ones free their hours`, async () => {
  const p = await newPerson('cap1')
  const m = nextMonth10()
  const ids = []
  for (let i = 0; i < 5; i++) {
    const r = await request(p, { workDate: m, hours: 8 })
    assert.equal(r.status, 201, `request ${i + 1}`)
    ids.push(r.body)
  }
  const over = await request(p, { workDate: m, hours: 5.5 }) // 40 + 5.5
  assert.deepEqual([over.status, over.body.error], [422, 'monthly_cap_exceeded'])
  assert.equal((await request(p, { workDate: m, hours: 5 })).status, 201, 'exactly the cap is allowed')
  assert.equal((await request(env.people.staff1, { workDate: m, hours: 5.5 })).status, 201, 'another employee has their own cap')
  const no = await call('POST', `/api/approvals/${ids[0].approval.id}/decision`, { headers: env.people.manager.web, body: { action: 'reject' } })
  assert.equal(no.status, 200)
  assert.equal((await request(p, { workDate: m, hours: 8 })).status, 201, 'a rejected request no longer counts')
})

test('staff see their own requests only; managers see all', async () => {
  const mine = (await call('GET', '/api/overtime-requests', { headers: env.people.staff2.web })).body.overtimeRequests
  assert.ok(mine.length >= 1)
  assert.ok(mine.every((o) => o.requesterUserId === env.people.staff2.id))
  const all = (await call('GET', '/api/overtime-requests', { headers: env.people.manager.web })).body.overtimeRequests
  assert.ok(all.some((o) => o.requesterUserId === env.people.staff1.id) && all.some((o) => o.requesterUserId === env.people.staff2.id))
  assert.equal((await call('GET', '/api/overtime-requests?status=lost', { headers: env.people.manager.web })).status, 400)
})

test('the unanswered scan tells the requester and the managers, once, with numbers and dates only', async () => {
  const r = await request(env.people.staff1, { workDate: day(15), hours: 2 })
  env.srv.app.data.overtime.get(r.body.overtimeRequest.id).createdAt = new Date(Date.now() - 3 * 86_400_000)
  const scan = await call('POST', '/api/admin/unanswered-scan', { headers: env.people.manager.web, body: {} })
  const hit = scan.body.created.find((x) => x.overtimeRequestId === r.body.overtimeRequest.id)
  assert.ok(hit)
  assert.equal((await call('POST', '/api/admin/unanswered-scan', { headers: env.people.manager.web, body: {} })).body.created.length, 0, 'once per request')
  const event = (await events()).find((e) => String(e.id) === String(hit.eventId))
  assert.deepEqual(Object.keys(event.payload).sort(), ['daysWaiting', 'overtimeRequestId', 'requesterUserId', 'workDate'])
  assert.equal(event.payload.daysWaiting, 3)
  const who = await env.srv.app.kit.hooks.recipientsFor(event)
  assert.deepEqual(who.users.map((u) => u.id).sort(), [env.people.admin.id, env.people.manager.id, env.people.staff1.id].sort(), 'requester + managers, not the other staff')
  for (const u of who.users) assert.deepEqual(Object.keys(who.paramsFor(u)).sort(), ['count', 'daysWaiting', 'workDate'])
  assert.equal(who.link, `/overtime-requests/${r.body.overtimeRequest.id}`)
  const waiting = await call('GET', '/api/overtime-requests/unanswered', { headers: env.people.manager.web })
  assert.ok(waiting.body.overtimeRequests.some((o) => o.id === r.body.overtimeRequest.id && o.daysWaiting === 3))
  assert.equal((await call('GET', '/api/overtime-requests/unanswered', { headers: env.people.staff1.web })).status, 403, 'the waiting list is for managers')
  assert.equal((await call('POST', '/api/admin/unanswered-scan', { headers: env.people.staff1.web, body: {} })).status, 403, 'staff cannot run the scan')
  // decided since: the notification is stale
  await call('POST', `/api/approvals/${r.body.approval.id}/decision`, { headers: env.people.manager.web, body: { action: 'approve' } })
  assert.deepEqual(await env.srv.app.kit.hooks.recipientsFor(event), { stale: 'decided' })
})

test('proposals: the AI proposes a corrected date for a pending request (staff: their own only); cancelling is for managers', async () => {
  const pending = await request(env.people.staff1, { workDate: day(20), hours: 3 })
  const other = await request(env.people.staff2, { workDate: day(20), hours: 3 })
  const propose = async (person, kind, payload) => call('POST', '/bridge/v1/proposals', { headers: await env.delegated(person), body: { kind, payload } })
  const ok = await propose(env.people.staff1, 'overtime_new_date', { overtimeRequestId: pending.body.overtimeRequest.id, workDate: day(21) })
  assert.equal(ok.status, 201, JSON.stringify(ok.body))
  assert.equal(ok.body.proposal.status, 'pending_review')
  assert.equal((await propose(env.people.staff1, 'overtime_new_date', { overtimeRequestId: other.body.overtimeRequest.id, workDate: day(21) })).status, 422, 'not someone else\'s request')
  assert.equal((await propose(env.people.staff1, 'overtime_new_date', { overtimeRequestId: pending.body.overtimeRequest.id, workDate: day(90) })).status, 400, 'the date rules hold for proposals too')
  assert.equal((await propose(env.people.staff1, 'overtime_new_date', { overtimeRequestId: pending.body.overtimeRequest.id, workDate: day(20) })).status, 422, 'the same date is no correction')
  assert.equal((await propose(env.people.staff1, 'overtime_new_date', { overtimeRequestId: pending.body.overtimeRequest.id, workDate: day(21), hours: 8 })).status, 400, 'the hours are not the AI\'s to change')
  assert.equal((await propose(env.people.staff1, 'overtime_cancel', { overtimeRequestId: pending.body.overtimeRequest.id })).status, 403)
  // nothing changed yet; a person accepts: only then the date changes, and the request still waits for its approval
  assert.equal(env.srv.app.data.overtime.get(pending.body.overtimeRequest.id).workDate, day(20))
  assert.equal((await call('POST', `/bridge/v1/proposals/${ok.body.proposal.id}/accept`, { headers: env.people.staff1.web, body: {} })).status, 403, 'staff do not review proposals')
  const accepted = await call('POST', `/bridge/v1/proposals/${ok.body.proposal.id}/accept`, { headers: env.people.manager.web, body: {} })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  const o = env.srv.app.data.overtime.get(pending.body.overtimeRequest.id)
  assert.deepEqual([o.workDate, o.hours, o.status], [day(21), 3, 'pending'])
  // a manager's AI may propose cancelling; a person accepts
  const cancel = await propose(env.people.manager, 'overtime_cancel', { overtimeRequestId: other.body.overtimeRequest.id })
  assert.equal(cancel.status, 201)
  assert.equal((await call('POST', `/bridge/v1/proposals/${cancel.body.proposal.id}/accept`, { headers: env.people.admin.web, body: {} })).status, 200)
  assert.equal(env.srv.app.data.overtime.get(other.body.overtimeRequest.id).status, 'cancelled')
  assert.equal((await call('POST', `/api/approvals/${other.body.approval.id}/decision`, { headers: env.people.manager.web, body: { action: 'approve' } })).status, 409, 'a cancelled request is not decided any more')
})

test('a corrected date respects the monthly cap of the new month', async () => {
  const p = await newPerson('cap2')
  const m = nextMonth10()
  for (let i = 0; i < 5; i++) assert.equal((await request(p, { workDate: m, hours: 8 })).status, 201)
  const r = await request(p, { workDate: day(-7), hours: 8 }) // always another month than the 10th of next month
  assert.equal(r.status, 201)
  const ai = await env.delegated(p)
  const x = await call('POST', '/bridge/v1/proposals', { headers: ai, body: { kind: 'overtime_new_date', payload: { overtimeRequestId: r.body.overtimeRequest.id, workDate: m } } })
  assert.deepEqual([x.status, x.body.error], [422, 'monthly_cap_exceeded'])
})

test('every write is people only: a delegation never reaches a business write endpoint', async () => {
  const ai = await env.delegated(env.people.manager)
  assert.equal((await call('POST', '/api/overtime-requests', { headers: ai, body: { workDate: day(4), hours: 1, category: 'deadline' } })).status, 403)
  const r = await request(env.people.staff2, { workDate: day(4), hours: 1 })
  assert.equal((await call('POST', `/api/approvals/${r.body.approval.id}/decision`, { headers: ai, body: { action: 'approve' } })).status, 403)
  assert.equal((await call('POST', '/api/admin/unanswered-scan', { headers: ai, body: {} })).status, 403)
})

test('the daily report counts by role: staff see their own pending requests only', async () => {
  const staff = await env.srv.app.kit.hooks.reports.compute({ id: env.people.staff2.id, role: 'staff' })
  const all = await env.srv.app.kit.hooks.reports.compute({ id: env.people.manager.id, role: 'manager' })
  assert.deepEqual(Object.keys(all.sections).sort(), ['approved_upcoming', 'pending'])
  const mine = (await call('GET', '/api/overtime-requests?status=pending', { headers: env.people.staff2.web })).body.overtimeRequests.length
  assert.equal(staff.sections.pending.count, mine)
  assert.ok(staff.sections.pending.count < all.sections.pending.count)
})
