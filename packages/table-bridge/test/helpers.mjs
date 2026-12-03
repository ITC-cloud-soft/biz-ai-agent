// Test helpers: the example configuration on a fresh SQLite file or a fresh PostgreSQL database, and "your app" writing rows.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dropDatabase, ensureDatabase, createPool } from '@dsh-bridge/server-kit'
import { createTableBridge, loadConfig } from '../src/index.mjs'
import { startFakeFeishu } from './fake-feishu.mjs'

export const EXAMPLE = fileURLToPath(new URL('../examples/requests.table-bridge.yaml', import.meta.url))
export const SERVICE_TOKEN = 'table-bridge-test-service-token-0000'
export const BFF_SECRET = 'table-bridge-test-bff-secret-00000000'
const ENV = { TABLE_BRIDGE_SERVICE_TOKEN: SERVICE_TOKEN, TABLE_BRIDGE_BFF_SECRET: BFF_SECRET }

export const TABLE_SQL = {
  sqlite: 'create table if not exists requests (id integer primary key, title text not null, status text not null, assignee text, requester text, updated_at text not null)',
  postgres: 'create table if not exists requests (id serial primary key, title text not null, status text not null, assignee text, requester text, updated_at text not null)',
}

/** The example config on `kind` (sqlite: a temp file; postgres: database tb_<name>_test on FW_TEST_DATABASE_URL's server). */
export async function exampleConfig(kind, name = 'conf', overrides = {}) {
  const base = loadConfig({ file: EXAMPLE }, { env: ENV })
  let cleanup = async () => {}
  if (kind === 'sqlite') {
    const dir = mkdtempSync(join(tmpdir(), 'table-bridge-'))
    base.database = { kind: 'sqlite', file: join(dir, 'requests.db') }
    cleanup = async () => rmSync(dir, { recursive: true, force: true })
  } else {
    const url = Object.assign(new URL(process.env.FW_TEST_DATABASE_URL), { pathname: `/tb_${name}_test` }).toString()
    await dropDatabase(url).catch(() => {})
    await ensureDatabase(url)
    base.database = { kind: 'postgres', url, max: 5 }
    cleanup = async () => { await dropDatabase(url).catch(() => {}) }
  }
  return { config: { ...base, ...overrides }, cleanup }
}

/** "Your app": a connection of its own to the same table (another process in real life). */
export async function yourApp(config) {
  let db
  let close
  if (config.database.kind === 'sqlite') {
    const { DatabaseSync } = await import('node:sqlite')
    db = new DatabaseSync(config.database.file)
    db.exec('pragma busy_timeout = 5000')
    db.exec(TABLE_SQL.sqlite)
    close = async () => db.close()
  } else {
    db = await createPool(config.database.url, { max: 2 })
    await db.query(TABLE_SQL.postgres)
    close = async () => db.end()
  }
  const run = async (sql, args) => {
    if (config.database.kind === 'sqlite') {
      const text = sql.replace(/\$\d+/g, '?')
      return /^\s*(select|insert.*returning)/is.test(text) ? db.prepare(text).all(...args) : db.prepare(text).run(...args)
    }
    return (await db.query(sql, args)).rows
  }
  const stamp = () => new Date().toISOString()
  return {
    db,
    async insert({ title = 'A request', status = 'open', assignee = null, requester = null }) {
      const rows = await run('insert into requests (title, status, assignee, requester, updated_at) values ($1, $2, $3, $4, $5) returning id', [title, status, assignee, requester, stamp()])
      return Number(rows[0].id)
    },
    async setStatus(id, status) { await run('update requests set status = $1, updated_at = $2 where id = $3', [status, stamp(), id]) },
    async get(id) { return (await run('select * from requests where id = $1', [id]))[0] ?? null },
    close,
  }
}

export const BITABLE_EXAMPLE = fileURLToPath(new URL('../examples/bitable.table-bridge.yaml', import.meta.url))

/** The Bitable example on a fake Feishu open API (test/fake-feishu.mjs); the Bridge state in a temp SQLite file. */
export async function bitableApp(extra = {}) {
  const feishu = await startFakeFeishu({ textFields: ['标题'], personFields: ['负责人', '申请人'] })
  const config = loadConfig({ file: BITABLE_EXAMPLE }, {
    env: { ...ENV, FEISHU_APP_ID: feishu.appId, FEISHU_APP_SECRET: feishu.appSecret, BITABLE_APP_TOKEN: feishu.appToken, BITABLE_TABLE_ID: feishu.tableId },
  })
  const dir = mkdtempSync(join(tmpdir(), 'table-bridge-bitable-'))
  config.database = { kind: 'sqlite', file: join(dir, 'state.db') }
  config.bitable.baseUrl = feishu.base
  const app = await createTableBridge({ config, serviceToken: SERVICE_TOKEN, bffSecret: BFF_SECRET, ...extra })
  const table = {
    async insert({ title = 'A request', status = 'open', assignee = null, requester = null }) {
      return feishu.insert({ 标题: title, 状态: status, ...(assignee ? { 负责人: assignee } : {}), ...(requester ? { 申请人: requester } : {}) })
    },
    async setStatus(id, status) { feishu.update(id, { 状态: status }) },
    async get(id) { return feishu.get(id) },
    close: async () => {},
  }
  return { app, config, table, feishu, cleanup: async () => { await app.stop().catch(() => {}); await feishu.stop(); rmSync(dir, { recursive: true, force: true }) } }
}

/** A running app on the example config (the table created first, as your app would have). */
export async function exampleApp(kind, name, extra = {}) {
  if (kind === 'bitable') return bitableApp(extra)
  const { config, cleanup } = await exampleConfig(kind, name)
  const app0 = await yourApp(config)
  const app = await createTableBridge({ config, serviceToken: SERVICE_TOKEN, bffSecret: BFF_SECRET, ...extra })
  return { app, config, table: app0, cleanup: async () => { await app.stop().catch(() => {}); await app0.close(); await cleanup() } }
}

export const pgAvailable = async () => {
  if (!process.env.FW_TEST_DATABASE_URL) return 'FW_TEST_DATABASE_URL is not set (postgres://<user>:<password>@<host>:5432/<db>): PostgreSQL tests skipped'
  try {
    const pool = await createPool(process.env.FW_TEST_DATABASE_URL, { max: 1 })
    await pool.query('select 1')
    await pool.end()
    return null
  } catch (error) {
    return `PostgreSQL not reachable (${String(error.message).split('\n')[0]})`
  }
}
