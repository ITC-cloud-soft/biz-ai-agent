// demo/try.mjs (docs/QUICKSTART_DSH, a second terminal): the token line, a link code, a new row and an approval wait — with nothing copied by hand.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig, startTableBridge } from '../src/index.mjs'
import { readState, run } from '../demo/try.mjs'

test('try.mjs: env / link / add / pending against a running demo; clear errors otherwise', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-try-'))
  const file = join(dir, 'requests.db')
  const db = new DatabaseSync(file)
  db.exec('pragma journal_mode = wal; create table requests (id integer primary key, title text not null, status text not null, assignee text, requester text, updated_at text not null)')
  db.prepare('insert into requests (title, status, assignee, requester, updated_at) values (?, ?, ?, ?, ?)').run('First', 'open', 'amy', 'sam', new Date().toISOString())
  const serviceToken = randomBytes(18).toString('hex')
  const password = 'demo-password'
  const config = loadConfig({ file: fileURLToPath(new URL('../examples/requests.table-bridge.yaml', import.meta.url)) }, {
    env: { TABLE_BRIDGE_SERVICE_TOKEN: serviceToken, TABLE_BRIDGE_BFF_SECRET: randomBytes(18).toString('hex') },
  })
  config.database.file = file
  config.poll.intervalMs = 200
  config.users = ['alex', 'morgan', 'amy', 'sam'].map((loginId, i) => ({ loginId, password, role: ['admin', 'manager', 'staff', 'staff'][i], displayName: loginId, ref: loginId }))
  const server = await startTableBridge({ config, port: 0, host: '127.0.0.1' })
  const state = { base: server.base, serviceToken, file, password }
  try {
    assert.deepEqual(await run(['env'], { state }), [`export TABLE_BRIDGE_SERVICE_TOKEN=${serviceToken}`])
    assert.deepEqual(await run(['env', '--ps'], { state }), [`$env:TABLE_BRIDGE_SERVICE_TOKEN = "${serviceToken}"`])
    const link = await run(['link', 'amy'], { state })
    assert.match(link[1], /^In your chat with the bot, send: {2}link \d{6}$/)
    assert.match((await run(['add', 'amy'], { state }))[0], /^Request #2 added \(open, assigned to amy\)/)
    assert.deepEqual({ ...db.prepare('select status, assignee from requests where id = 2').get() }, { status: 'open', assignee: 'amy' })
    assert.match((await run(['pending', '1'], { state }))[0], /^Request #1 now waits for approval/)
    assert.equal(db.prepare('select status from requests where id = 1').get().status, 'pending_approval')
    await assert.rejects(run(['pending', '99'], { state }), /no request #99/)
    // the AI's proposals (made here with the service token, as the AI would) are decided by a reviewer without a web screen
    assert.match((await run(['proposals'], { state }))[0], /^No proposal is waiting/)
    const propose = async (recordId, status) => (await (await fetch(`${server.base}/bridge/v1/proposals`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-service-token': serviceToken }, body: JSON.stringify({ kind: 'request_status', payload: { recordId, status } }),
    })).json()).proposal.id
    const p1 = await propose(2, 'done')
    const p2 = await propose(2, 'open')
    const listed = await run(['proposals'], { state })
    assert.match(listed[0], /^2 proposal\(s\) waiting for a reviewer \(morgan\):/)
    assert.ok(listed.some((l) => l.includes(p1) && l.includes('request_status')))
    assert.match((await run(['accept', p1], { state }))[0], /^Accepted by morgan: table-bridge wrote the proposed change/)
    assert.equal(db.prepare('select status from requests where id = 2').get().status, 'done')
    assert.match((await run(['reject', p2], { state }))[0], /^Rejected by morgan: nothing changed/)
    assert.equal(db.prepare('select status from requests where id = 2').get().status, 'done')
    await assert.rejects(run(['accept', p1], { state }), /could not accept it \(HTTP 4/)
    await assert.rejects(run(['accept', 'x'], { state }), /which proposal\?/)
    await assert.rejects(run(['link', 'bob'], { state }), /one of alex, morgan, amy, sam/)
    await assert.rejects(run(['link', 'amy'], { state: { ...state, password: 'wrong' } }), /could not sign in as amy/)
    await assert.rejects(run([], { state }), /^Error: usage:/)
    assert.throws(() => readState(join(dir, 'none.json')), /the demo is not running: start it first/)
  } finally {
    await server.stop()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
