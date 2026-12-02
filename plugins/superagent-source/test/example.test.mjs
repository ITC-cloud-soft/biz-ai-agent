// The example end to end against a real Bridge v1 business system (examples/purchase-requests, in memory, fictional data).
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { runScenario, SYSTEM } from '../example/scenario.mjs'

it('purchase-requests speaks first: its event wakes the Source, and the reply lands as a proposal a person reviews', async () => {
  const r = await runScenario()
  const unanswered = r.triggers.find((t) => t.meta.type === 'purchase.unanswered')
  assert.ok(unanswered, 'purchase.unanswered became a Trigger')
  assert.equal(r.results.find((x) => x.id === unanswered.id).result, 'stored')
  assert.equal(unanswered.threads[0].id, `${SYSTEM}:purchase_request:${r.purchaseRequest.id}`)
  assert.equal(unanswered.actor.id, '', 'a scheduled scan names no actor')
  assert.equal(r.strengths[unanswered.id], 'inferred', 'admitted as an inferred candidate by the admission table')
  assert.match(unanswered.text, /^Purchase request waiting \(purchase\.unanswered\)/, 'labels come from the served manifest')
  assert.match(unanswered.url, /\/purchase-requests\//)
  // the framework's own approval events are not the agent's business
  const internal = r.triggers.find((t) => t.meta.type === 'approval.requested')
  assert.equal(r.results.find((x) => x.id === internal.id).result, 'filtered')
  assert.equal(r.cursor, 2)
  assert.equal(r.health.state, 'ready')
  // the reply: once, pending review, on the right object; a resend is the same note
  assert.equal(r.first, 'sent')
  assert.equal(r.repeat, 'sent')
  assert.equal(r.proposals.length, 1)
  assert.equal(r.proposals[0].status, 'pending_review')
  assert.equal(r.proposals[0].payload.subjectId, r.purchaseRequest.id)
})
