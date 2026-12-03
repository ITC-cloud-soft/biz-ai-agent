// The store contract on SQLite (node:sqlite, a file in a temporary directory: nothing to install).
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteStore, openSqlite, StoreConflict } from '../src/index.mjs'
import { storeContract } from './store-contract.mjs'

const dir = mkdtempSync(join(tmpdir(), 'fw-sqlite-store-'))
const store = createSqliteStore({ db: await openSqlite(join(dir, 'bridge.db')) })
store.migrate()
store.migrate() // idempotent
after(async () => {
  await store.close()
  rmSync(dir, { recursive: true, force: true })
})
storeContract('sqlite store', () => store)

test('sqlite store: transactions are serialised; calls from outside wait; a failure rolls back the business rows too', async () => {
  const s = createSqliteStore({ db: await openSqlite(':memory:') })
  s.migrate()
  s.db.exec('create table thing (id integer primary key, name text)')
  const order = []
  const slow = s.tx(async (t) => {
    order.push('tx:start')
    await new Promise((r) => setTimeout(r, 20))
    await t.addHit('b', 'k')
    order.push('tx:end')
  })
  const outside = s.addHit('b', 'k2').then(() => order.push('outside'))
  await Promise.all([slow, outside])
  assert.deepEqual(order, ['tx:start', 'tx:end', 'outside'])
  await assert.rejects(s.tx(async (t) => {
    t.db.prepare('insert into thing (name) values (?)').run('x')
    await t.insertEvent({ type: 'thing.created', aggregateType: 'thing', aggregateId: 1, payload: {} })
    throw new Error('rollback')
  }), /rollback/)
  assert.equal(s.db.prepare('select count(*) as n from thing').get().n, 0)
  assert.equal(await s.latestEventId(), 0)
  await s.tx(async () => { await s.addHit('d', '1') }) // store.x inside the transaction joins it (no deadlock)
  assert.equal(await s.countBucket('d', 10), 1)
  assert.equal(await s.exclusive((db) => db.prepare('select count(*) as n from bridge_throttle_hit').get().n), 3)
  await s.close()
})

test('sqlite store: an injected clock drives expiry; unique violations keep the index names of the other stores', async () => {
  let now = new Date('2026-10-27T00:00:00Z')
  const s = createSqliteStore({ db: await openSqlite(':memory:'), now: () => now })
  s.migrate()
  await s.insertDelegation({ tokenHash: 'h', userId: 'u', expiresAt: new Date('2026-10-27T00:05:00Z') })
  assert.ok(await s.findLiveDelegation('h'))
  now = new Date('2026-10-27T00:06:00Z')
  assert.equal(await s.findLiveDelegation('h'), null)
  await s.insertIdentity({ userId: 'a', platform: 'slack', teamId: 'T', externalId: 'E' })
  await assert.rejects(s.insertIdentity({ userId: 'b', platform: 'slack', teamId: 'T', externalId: 'E' }), (e) => e instanceof StoreConflict && e.constraint === 'bridge_identity_active')
  await s.close()
})
