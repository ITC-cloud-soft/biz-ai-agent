// `npm run demo` runs end to end: a status change in the table comes out as events; the approval is written back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

test('npm run demo: one changed row → events; the approver\'s decision is written back to the row', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../demo/run.mjs', import.meta.url))], { encoding: 'utf8', timeout: 60_000 })
  assert.equal(r.status, 0, r.stderr)
  const out = r.stdout
  for (const needle of ['request.pending_approval', 'approval.requested', '→ 200 approved', '{"id":2,"status":"approved"}', 'approval.decided', 'request.approved']) {
    assert.ok(out.includes(needle), `demo output has ${needle}`)
  }
  assert.ok(!/#\d+ \S+\s+\{[^\n]*Renew the design tool/.test(out), 'no event carries the row\'s title')
})
