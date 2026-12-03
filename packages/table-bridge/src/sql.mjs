// SQL with $1, $2 … placeholders on either dialect: a pg client / pool (async) or a node:sqlite DatabaseSync (sync).
// Identifiers come from the configuration (checked there) and are always quoted.

/** q(db, sql, args) -> { rows, count }. */
export async function q(db, sql, args = []) {
  if (typeof db.prepare === 'function') {
    const order = []
    const text = sql.replace(/\$(\d+)/g, (_, n) => { order.push(Number(n) - 1); return '?' })
    const params = order.map((i) => sqliteValue(args[i]))
    const stmt = db.prepare(text)
    if (/^\s*(select|with)\b/i.test(text) || /\breturning\b/i.test(text)) {
      const rows = stmt.all(...params)
      return { rows, count: rows.length }
    }
    return { rows: [], count: Number(stmt.run(...params).changes) }
  }
  const res = await db.query(sql, args)
  return { rows: res.rows, count: res.rowCount ?? res.rows.length }
}

const sqliteValue = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v instanceof Date ? v.toISOString() : v)

/** "name" or "schema"."name" */
export const quote = (name) => String(name).split('.').map((p) => `"${p.replace(/"/g, '""')}"`).join('.')

/** The table-bridge's own tables (people, sessions, approvals, the last seen state of each row). Same SQL on both. */
export const STATE_SCHEMA = [
  `create table if not exists table_bridge_user (
    id text primary key, login_id text not null unique, ref text not null unique, display_name text not null, role text not null,
    active integer not null default 1, password_hash text not null, created_at bigint not null)`,
  `create table if not exists table_bridge_session (
    token_hash text primary key, session_id text not null, user_id text not null, expires_at bigint not null, revoked integer not null default 0)`,
  `create table if not exists table_bridge_approval (
    id text primary key, record_id text not null, status text not null, requested_by text, required_role text not null,
    expires_at bigint not null, decided_by text, channel text, created_at bigint not null, decided_at bigint)`,
  'create index if not exists table_bridge_approval_record on table_bridge_approval (record_id, status)',
  `create table if not exists table_bridge_row (
    record_id text primary key, status text, assignee text, requester text, updated text, seen_at bigint not null)`,
  'create table if not exists table_bridge_meta (key text primary key, value text not null)',
  'create table if not exists table_bridge_note (message_id text primary key, record_id text not null, created_at bigint not null)',
]

export async function migrateState(db) {
  for (const sql of STATE_SCHEMA) await q(db, sql)
}
