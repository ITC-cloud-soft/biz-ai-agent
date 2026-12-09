// table-bridge — one table + one configuration file = a business system that speaks Bridge v1.
//
// The table stays the developer's own (a SQLite file, a PostgreSQL table or a Feishu Bitable); their app keeps writing it as
// before. table-bridge watches it: when a row's status changes to one the configuration names, it writes an event to the
// Bridge outbox (ids and status values only, never the row's text), so the DSH plugins (bridge-events, notify, approvals,
// reader, tools) and plugins/superagent-source pick it up. When the status is the one that waits for an approval, the
// approvers get a card in chat; their decision is written back to the row. The AI reads only the configured columns of the
// rows the asker may see, and never writes: it proposes, a person accepts.
//
// Everything Bridge v1 needs comes from @dsh-bridge/server-kit; this file holds the hooks that know "a table".
import { randomUUID } from 'node:crypto'
import {
  createBridgeApp, createPool, createPostgresStore, createSqliteStore, DUMMY_PASSWORD_HASH, fail, hashPassword, header, listen, newToken,
  openSqlite, POLICY, sha256, strictKeys, UUID_RE, verifyPassword, defineAggregate, registerAggregate,
} from '@dsh-bridge/server-kit'
import { loadConfig, ROLES } from './config.mjs'
import { MAX_STATS_ROWS, buildManifest, rolesWithAccess, statsAggregateName } from './manifest.mjs'
import { createSqlSource } from './sources/sql.mjs'
import { createBitableSource } from './sources/bitable.mjs'
import { migrateState, q } from './sql.mjs'
import { rowMatches } from './access.mjs'
import { findPiiInString } from '@dsh-bridge/protocol'

const SESSION_COOKIE = 'tb_session'
const SESSION_TTL_MS = 12 * 3600_000
const LOGIN_FAILURES = 5
const MANAGERS = ['admin', 'manager']
const LOGIN_RE = /^[A-Za-z0-9._@-]{2,64}$/
const DAY_MS = 86_400_000
const POLL_LOCK_KEY = 1972_0002

/**
 * createTableBridge({ config | configFile, serviceToken, bffSecret, now?, log?, fetch?, env? })
 *   -> { handler, kit, router, store, config, manifest, poll, start, stop, createUser, users, source, withDb }
 */
export async function createTableBridge(options) {
  const { now = () => new Date(), log = () => {}, fetch: fetchFn = globalThis.fetch } = options
  const config = options.config?.table && options.config?.statuses ? options.config
    : loadConfig(options.configFile ? { file: options.configFile } : { config: options.config, baseDir: options.baseDir }, { env: options.env ?? process.env })
  const serviceToken = options.serviceToken ?? config.server.serviceToken
  const bffSecret = options.bffSecret ?? config.server.bffSecret
  if (!serviceToken || serviceToken.length < 24) throw new Error('table-bridge: a service token of at least 24 characters (server.serviceToken: ${TABLE_BRIDGE_SERVICE_TOKEN})')
  if (!bffSecret || bffSecret.length < 24) throw new Error('table-bridge: a BFF secret of at least 24 characters (server.bffSecret: ${TABLE_BRIDGE_BFF_SECRET})')
  const { table, approval } = config
  const entity = table.entity

  // ── the state database (the Bridge tables + table-bridge's own; for a SQL source also the table itself) ──────────────
  let store
  let pool = null
  if (config.database.kind === 'sqlite') {
    store = createSqliteStore({ db: await openSqlite(config.database.file), now })
  } else {
    pool = await createPool(config.database.url, { max: config.database.max })
    store = createPostgresStore({ pool })
  }
  await store.migrate()
  /** fn(db) on the caller's transaction when there is one, else on its own (SQLite: between this process's transactions). */
  const withDb = (ctx, fn) => (ctx?.t?.db ? fn(ctx.t.db) : store.kind === 'sqlite' ? store.exclusive(fn) : fn(pool))
  await withDb(null, migrateState)

  const source = table.source === 'bitable' ? createBitableSource(config, { fetch: fetchFn, now }) : createSqlSource(config)
  const manifest = buildManifest(config)
  const numbered = table.keyType === 'integer'
  const recordNumber = (id) => (numbered ? Number(id) : null)
  const linkOf = (id) => table.link.replace('{id}', encodeURIComponent(String(id)))
  // the event writer refuses values that look like personal data (a key of 10+ digits looks like a phone number): such rows get no events
  const unsafeKey = (id) => findPiiInString(String(id), { allow: ['free_text'] }).length > 0 || String(id).length > 128
  const warned = new Set()

  // ── people (table-bridge's own roster; `ref` is how the table's people columns name them) ───────────────────────────
  const userRow = (r) => r && ({
    id: r.id, loginId: r.login_id, ref: r.ref, displayName: r.display_name, role: r.role, active: Boolean(Number(r.active)), passwordHash: r.password_hash,
  })
  // ref: the person's value in the table's person columns (assignee, requester …); the identity lookup passes it on (UserRef.ref)
  const employee = (u) => u && { id: u.id, role: u.role, active: u.active, ref: u.ref }
  const users = {
    get: (id, ctx) => withDb(ctx, async (db) => userRow((await q(db, 'select * from table_bridge_user where id = $1', [String(id)])).rows[0])),
    byLogin: (loginId, ctx) => withDb(ctx, async (db) => userRow((await q(db, 'select * from table_bridge_user where login_id = $1', [loginId])).rows[0])),
    byRef: (ref, ctx) => (ref === null || ref === undefined ? null
      : withDb(ctx, async (db) => userRow((await q(db, 'select * from table_bridge_user where ref = $1', [String(ref)])).rows[0]))),
    list: (ctx) => withDb(ctx, async (db) => (await q(db, 'select * from table_bridge_user order by created_at, id')).rows.map(userRow)),
    setActive: (id, active, ctx) => withDb(ctx, async (db) => (await q(db, 'update table_bridge_user set active = $1 where id = $2', [active ? 1 : 0, String(id)])).count > 0),
  }
  async function createUser({ loginId, password, role, displayName, ref = loginId }, ctx) {
    if (!LOGIN_RE.test(String(loginId ?? ''))) throw new TypeError('createUser: loginId [A-Za-z0-9._@-]{2,64}')
    if (!ROLES.includes(role)) throw new TypeError(`createUser: role ${ROLES.join(' / ')}`)
    const u = { id: randomUUID(), loginId, ref: String(ref), displayName: displayName || loginId, role, active: true, passwordHash: await hashPassword(password) }
    await withDb(ctx, (db) => q(db, 'insert into table_bridge_user (id, login_id, ref, display_name, role, active, password_hash, created_at) values ($1, $2, $3, $4, $5, 1, $6, $7)',
      [u.id, u.loginId, u.ref, u.displayName, u.role, u.passwordHash, now().getTime()]))
    return u
  }

  // ── who sees which row ──────────────────────────────────────────────────────────────────────────────────────────
  const ruleOf = (user) => (user && user.active !== false ? config.access[user.role] ?? { none: true } : { none: true })
  const canSee = (row, user) => Boolean(user && user.active !== false) && rowMatches(ruleOf(user), row, user.ref)
  const project = (row) => Object.fromEntries(config.read.columns.map((c) => [c, row[c] ?? null]))
  const ownerRef = (row) => (table.requester ? row[table.requester] : null) ?? (table.assignee ? row[table.assignee] : null)

  // ── approvals ───────────────────────────────────────────────────────────────────────────────────────────────────
  const approvalRow = (r) => r && ({
    id: r.id, recordId: r.record_id, subjectType: entity, subjectId: r.record_id, status: r.status, requestedBy: r.requested_by ?? null,
    requiredRole: r.required_role, expiresAt: new Date(Number(r.expires_at)), decidedBy: r.decided_by ?? null, channel: r.channel ?? null,
    createdAt: new Date(Number(r.created_at)),
  })
  const approvalJson = (a) => ({ id: a.id, subjectType: a.subjectType, subjectId: a.subjectId, status: a.status, expiresAt: a.expiresAt.toISOString(), decidedBy: a.decidedBy, channel: a.channel })
  const getApproval = (id, ctx) => withDb(ctx, async (db) => approvalRow((await q(db, 'select * from table_bridge_approval where id = $1', [String(id)])).rows[0]))
  const isApprover = (u, a) => Boolean(u && u.active && approval?.roles.includes(u.role) && String(u.id) !== String(a.requestedBy))
  async function approversOf(a, ctx) {
    const row = await source.get(ctx?.t?.db ?? null, a.recordId)
    if (!row) return []
    return (await users.list(ctx)).filter((u) => isApprover(u, a) && canSee(row, u))
  }
  async function mayDecide(a, user, ctx) {
    const u = await users.get(user.id, ctx)
    if (!isApprover(u, a)) return false
    return canSee(await source.get(ctx?.t?.db ?? null, a.recordId), u)
  }

  /** A person's decision (web or chat card), inside the caller's transaction: written back to the row, then approval.decided. */
  async function decide(t, a, { action, actor, channel }) {
    if (a.status !== 'pending') fail(409, 'already_decided')
    if (a.expiresAt <= now()) fail(409, 'approval_expired')
    const target = action === 'approve' ? approval.approve : approval.reject
    const written = await source.setStatus(t.db, a.recordId, target, { now: now(), expect: approval.status })
    if (!written) fail(409, 'record_not_waiting') // the row left the waiting status (or was deleted) in the meantime
    const status = action === 'approve' ? 'approved' : 'rejected'
    await q(t.db, 'update table_bridge_approval set status = $1, decided_by = $2, channel = $3, decided_at = $4 where id = $5', [status, String(actor.id), channel, now().getTime(), a.id])
    await kit.emitEvent(t, {
      type: 'approval.decided', aggregateType: 'approval', aggregateId: a.id,
      payload: { approvalId: a.id, subjectType: entity, subjectId: a.recordId, decision: action, status, channel, decidedByUserId: actor.id },
    })
    schedulePoll() // the new status becomes its own event (e.g. "approved" → the requester is told)
    return approvalJson({ ...a, status, decidedBy: actor.id, channel })
  }

  // ── the poller: the table's changes become events ───────────────────────────────────────────────────────────────
  const rules = config.events
  async function onStatus(t, row, from, to, created) {
    if (unsafeKey(row.id)) {
      if (!warned.has(row.id)) { warned.add(row.id); log(`table-bridge: a row's key looks like personal data to the event guard (10+ digits?): its status changes are not sent as events`) }
      return
    }
    const assigneeUser = table.assignee ? await users.byRef(row.assignee, { t }) : null
    const requesterUser = table.requester ? await users.byRef(row.requester, { t }) : null
    for (const r of rules) {
      if (r.to !== to || (r.from && !r.from.includes(from))) continue
      const payload = { recordId: row.id, status: to }
      if (from !== null) payload.previousStatus = from
      if (assigneeUser) payload.assigneeUserId = assigneeUser.id
      if (requesterUser) payload.requesterUserId = requesterUser.id
      const eventId = await kit.emitEvent(t, { type: r.type, aggregateType: entity, aggregateId: row.id, payload })
      created.push({ eventId, type: r.type, recordId: row.id })
    }
    if (!approval) return
    if (to === approval.status) {
      const open = (await q(t.db, `select id from table_bridge_approval where record_id = $1 and status = 'pending'`, [row.id])).rows
      if (open.length) return
      const requester = await users.byRef(table.requester ? row.requester : row.assignee, { t })
      const a = { id: randomUUID(), expiresAt: new Date(now().getTime() + approval.ttlDays * DAY_MS) }
      await q(t.db, `insert into table_bridge_approval (id, record_id, status, requested_by, required_role, expires_at, created_at) values ($1, $2, 'pending', $3, $4, $5, $6)`,
        [a.id, row.id, requester?.id ?? null, approval.roles.includes('manager') ? 'manager' : 'admin', a.expiresAt.getTime(), now().getTime()])
      const eventId = await kit.emitEvent(t, {
        type: 'approval.requested', aggregateType: 'approval', aggregateId: a.id,
        payload: { approvalId: a.id, subjectType: entity, subjectId: row.id, requiredRole: approval.roles.includes('manager') ? 'manager' : 'admin', expiresAt: a.expiresAt.toISOString() },
      })
      created.push({ eventId, type: 'approval.requested', recordId: row.id, approvalId: a.id })
    } else if (from === approval.status) {
      // the row left the waiting status without a decision here: the approval is withdrawn and its chat cards stop working
      const open = (await q(t.db, `select id from table_bridge_approval where record_id = $1 and status = 'pending'`, [row.id])).rows
      for (const { id } of open) {
        await q(t.db, `update table_bridge_approval set status = 'withdrawn', decided_at = $1 where id = $2`, [now().getTime(), id])
        await t.revokeApprovalDeliveries({ approvalId: id })
      }
    }
  }

  let polling = null
  /** One pass: compare the table with what was seen last time. The first pass only records the baseline (no events). */
  async function pollOnce() {
    const remote = source.kind === 'sql' ? null : await source.snapshot()
    return kit.tx(async (t) => {
      if (store.kind === 'postgres') await q(t.db, 'select pg_advisory_xact_lock($1)', [POLL_LOCK_KEY])
      const rows = remote ?? await source.snapshot(t.db)
      const seen = new Map((await q(t.db, 'select * from table_bridge_row')).rows.map((r) => [r.record_id, r]))
      const baseline = !(await q(t.db, `select value from table_bridge_meta where key = 'baseline'`)).rows.length
      const created = []
      const at = now().getTime()
      for (const row of rows) {
        const prev = seen.get(row.id)
        if (!prev) {
          await q(t.db, 'insert into table_bridge_row (record_id, status, assignee, requester, updated, seen_at) values ($1, $2, $3, $4, $5, $6)',
            [row.id, row.status, row.assignee, row.requester, row.updated, at])
          if (!baseline && row.status !== null) await onStatus(t, row, null, row.status, created)
          continue
        }
        const moved = (prev.status ?? null) !== row.status
        if (moved || (prev.assignee ?? null) !== row.assignee || (prev.requester ?? null) !== row.requester || (prev.updated ?? null) !== row.updated) {
          await q(t.db, 'update table_bridge_row set status = $1, assignee = $2, requester = $3, updated = $4, seen_at = $5 where record_id = $6',
            [row.status, row.assignee, row.requester, row.updated, at, row.id])
        }
        if (moved && row.status !== null) await onStatus(t, row, prev.status ?? null, row.status, created)
      }
      if (baseline) await q(t.db, `insert into table_bridge_meta (key, value) values ('baseline', $1)`, [new Date(at).toISOString()])
      return created
    })
  }
  /** Runs a pass (a pass already running is joined, then one more runs so nothing written meanwhile is missed). */
  async function poll() {
    while (polling) await polling.catch(() => {})
    polling = pollOnce()
    try { return await polling } finally { polling = null }
  }
  let soon = null
  function schedulePoll() {
    if (soon || !timer) return
    soon = setTimeout(() => { soon = null; poll().catch((e) => log(`table-bridge: poll failed: ${e.message}`)) }, 50)
  }
  let timer = null
  function start() {
    if (timer) return
    timer = setInterval(() => { if (!polling) poll().catch((e) => log(`table-bridge: poll failed: ${e.message}`)) }, config.poll.intervalMs)
    timer.unref?.()
  }

  // ── the hooks: the only Bridge code that knows this table ───────────────────────────────────────────────────────
  const hooks = {
    employees: {
      get: async (id, ctx) => employee(await users.get(id, ctx)),
      getMany: async (ids, ctx) => (await users.list(ctx)).filter((u) => ids.map(String).includes(u.id)).map(employee),
      list: async ({ roles } = {}, ctx) => (await users.list(ctx)).filter((u) => u.active && (!roles || roles.includes(u.role))).map(employee),
    },
    authenticate: async (req) => {
      const s = await sessionOf(req)
      const u = s && await users.get(s.user_id)
      return u?.active ? { user: { id: u.id, role: u.role }, sessionId: s.session_id } : null
    },
    isSessionLive: async (sessionId, ctx) => withDb(ctx, async (db) => (await q(db, 'select 1 from table_bridge_session where session_id = $1 and revoked = 0 and expires_at > $2',
      [String(sessionId), now().getTime()])).rows.length > 0),

    /** Who is told: the people the event's rule names, among those who may see the row. Never the AI's choice. */
    recipientsFor: async (event, ctx) => {
      const r = rules.find((x) => x.type === event.type)
      if (!r?.notify) return null
      const row = await source.get(ctx?.t?.db ?? null, event.payload.recordId)
      if (!row) return { stale: 'deleted' }
      if (String(row[table.status]) !== r.to) return { stale: 'changed' }
      const people = new Map()
      const add = (u) => { if (u?.active && canSee(row, u)) people.set(u.id, u) }
      if (r.notify.assignee) add(await users.byRef(row[table.assignee], ctx))
      if (r.notify.requester) add(await users.byRef(row[table.requester], ctx))
      if (r.notify.roles.length) for (const u of await users.list(ctx)) if (r.notify.roles.includes(u.role)) add(u)
      return {
        users: [...people.values()].map(employee),
        dedupeKey: `${event.type}:${event.id}`,
        link: linkOf(event.payload.recordId),
        paramsFor: () => (numbered ? { recordNumber: recordNumber(event.payload.recordId) } : {}),
      }
    },

    ...(approval ? {
      approvals: {
        get: (id, ctx) => getApproval(id, ctx),
        approvers: async (a, ctx) => (await approversOf(a, ctx)).map(employee),
        /** The chat card: the record's key, the status it waits in and since when — no text from the row. */
        card: async (a) => ({
          title: approval.title,
          fields: [
            { label: table.label, value: numbered ? `#${a.recordId}` : String(a.recordId) },
            { label: 'Waiting since', value: a.createdAt.toISOString().slice(0, 10) },
            { label: 'Decide by', value: a.expiresAt.toISOString().slice(0, 10) },
          ],
          body: `Approve: the ${table.status} becomes ${approval.approve}. Reject: it becomes ${approval.reject}.`,
        }),
        mayDecide: (a, user, ctx) => mayDecide(a, user, ctx),
        decide: (a, d, ctx) => decide(ctx.t, a, d),
      },
    } : {}),

    /** What the AI may propose (a person accepts or rejects every proposal; apply runs only then). */
    proposalKinds: {
      ...(config.proposals.statuses.length ? {
        [`${entity}_status`]: {
          roles: config.proposals.roles.filter((r) => !config.access[r].none),
          async validate(p, ctx, principal) {
            strictKeys(p, ['recordId', 'status', 'reason'], 'invalid_payload')
            if (!source.validKey(p.recordId) || !config.proposals.statuses.includes(p.status)) fail(400, 'invalid_payload')
            if (p.reason !== undefined && (typeof p.reason !== 'string' || p.reason.length > 500)) fail(400, 'invalid_payload')
            const row = await source.get(ctx.t?.db ?? null, p.recordId)
            const asker = principal?.user ? await users.get(principal.user.id, ctx) : null
            if (!row || (principal?.kind === 'delegated' && !canSee(row, asker))) fail(422, 'record_not_found') // another person's row is "not found"
            if (approval && String(row[table.status]) === approval.status) fail(422, 'record_waiting_for_approval')
          },
          async apply(p, actor, ctx) {
            if (!(await source.setStatus(ctx.t.db, p.recordId, p.status, { now: now() }))) fail(422, 'record_not_found')
            schedulePoll()
          },
        },
      } : {}),
      // A note an AI agent leaves on a row (for example DeepSeek's dsh-superagent through plugins/superagent-source): a
      // reviewer marks it read (accept) or dismisses it (reject); it changes nothing. One note per messageId: a repeat is 409.
      ...(config.proposals.notes ? {
        agent_note: {
          roles: MANAGERS,
          async validate(p, ctx) {
            strictKeys(p, ['subjectType', 'subjectId', 'eventId', 'messageId', 'messageKind', 'text'], 'invalid_payload')
            if (p.subjectType !== entity || !source.validKey(p.subjectId)) fail(400, 'invalid_payload')
            if (typeof p.messageId !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(p.messageId)) fail(400, 'invalid_payload')
            if (typeof p.text !== 'string' || !p.text.trim() || p.text.length > 4000) fail(400, 'invalid_payload')
            if (!(await source.get(ctx.t?.db ?? null, p.subjectId))) fail(422, 'record_not_found')
            const dup = await withDb(ctx, async (db) => (await q(db, 'select 1 from table_bridge_note where message_id = $1', [p.messageId])).rows.length > 0)
            if (dup) fail(409, 'duplicate_message')
            await withDb(ctx, (db) => q(db, 'insert into table_bridge_note (message_id, record_id, created_at) values ($1, $2, $3)', [p.messageId, String(p.subjectId), now().getTime()]))
          },
          async apply() {},
        },
      } : {}),
    },

    /** The daily report: how many rows per status, among the rows the reader may see (counts only). */
    reports: {
      compute: async (viewer, ctx) => {
        const u = viewer.id ? await users.get(viewer.id, ctx) : { role: viewer.role, ref: null, active: true }
        const counts = await source.counts(ctx?.t?.db ?? null, ruleOf(u), { ref: u?.ref ?? null })
        const sections = Object.fromEntries(config.statuses.map((s) => [s, { count: counts[s] ?? 0 }]))
        return { sections, attention: approval ? counts[approval.status] ?? 0 : 0 }
      },
    },

    /** Names live only in the roster: a text that contains one is refused by long-term memory. */
    piiScan: async (text, ctx) => {
      const hay = String(text).normalize('NFKC').toLowerCase()
      const hit = (await users.list(ctx)).some((u) => u.displayName.length >= 2 && hay.includes(u.displayName.normalize('NFKC').toLowerCase()))
      return { kinds: hit ? ['staff_name'] : [] }
    },
  }

  // a SQL source reads on the transaction's connection, or on its own (SQLite: between transactions)
  if (source.kind === 'sql') {
    for (const m of ['get', 'list', 'counts']) {
      const raw = source[m]
      source[m] = (db, ...args) => (db ? raw(db, ...args) : withDb(null, (d) => raw(d, ...args)))
    }
  }

  const bridge = await createBridgeApp({
    manifest: { manifest }, store, serviceToken, bffSecret, orgId: config.system.orgId, service: config.system.id, version: '0.1.0', hooks, now, log,
    roles: { reportReaders: MANAGERS, reportRunners: ['admin'], proposalReviewers: MANAGERS, admins: ['admin'] },
  })
  const { kit, router } = bridge

  // ── the business's own login (the kit never sees passwords) ─────────────────────────────────────────────────────
  async function sessionOf(req) {
    const auth = header(req, 'authorization')
    let token = auth && /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : null
    for (const part of String(header(req, 'cookie') ?? '').split(';')) {
      const [k, ...v] = part.trim().split('=')
      if (!token && k === SESSION_COOKIE) token = decodeURIComponent(v.join('='))
    }
    if (!token) return null
    return withDb(null, async (db) => (await q(db, 'select * from table_bridge_session where token_hash = $1 and revoked = 0 and expires_at > $2', [sha256(token), now().getTime()])).rows[0] ?? null)
  }
  const sessionCookie = (token, maxAge) => `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`
  const HUMAN = { allow: ['user'] }
  const HUMAN_MANAGERS = { allow: ['user'], roles: MANAGERS }
  const ADMIN = { allow: ['user'], roles: ['admin'] }

  router.add('POST', '/api/auth/login', POLICY.PUBLIC, async ({ body }) => {
    const b = body ?? {}
    strictKeys(b, ['loginId', 'password'])
    if (typeof b.loginId !== 'string' || !b.loginId || b.loginId.length > 64 || typeof b.password !== 'string' || b.password.length > 200) fail(400, 'invalid_credentials')
    if (await store.countHits('login_failure', b.loginId, 10) >= LOGIN_FAILURES) fail(429, 'too_many_attempts')
    const u = await users.byLogin(b.loginId)
    const ok = await verifyPassword(b.password, u?.passwordHash ?? DUMMY_PASSWORD_HASH) // same work whether or not the id exists
    if (!u || !ok || !u.active) {
      await store.addHit('login_failure', b.loginId)
      fail(401, 'invalid_credentials')
    }
    const token = newToken('tbs')
    await withDb(null, (db) => q(db, 'insert into table_bridge_session (token_hash, session_id, user_id, expires_at) values ($1, $2, $3, $4)',
      [sha256(token), randomUUID(), u.id, now().getTime() + SESSION_TTL_MS]))
    return { status: 200, body: { ok: true, user: { id: u.id, role: u.role } }, headers: { 'set-cookie': sessionCookie(token, SESSION_TTL_MS / 1000) } }
  })
  router.add('POST', '/api/auth/logout', HUMAN, async ({ principal }) => {
    await withDb(null, (db) => q(db, 'update table_bridge_session set revoked = 1 where session_id = $1', [String(principal.sessionId)]))
    await store.revokeTicketsBySession(principal.sessionId)
    return { status: 200, body: { ok: true }, headers: { 'set-cookie': sessionCookie('', 0) } }
  })
  router.add('GET', '/api/me', HUMAN, async ({ principal }) => {
    const u = await users.get(principal.user.id)
    return { status: 200, body: { ok: true, user: { id: u.id, loginId: u.loginId, ref: u.ref, displayName: u.displayName, role: u.role } } }
  })

  // the AI's read tools (manifest tools; kit.readToolPolicy) — the asker's own rights, the configured columns only
  const readers = rolesWithAccess(config)
  if (readers.length) {
    router.add('GET', '/api/records', kit.readToolPolicy('GET /api/records', readers), async ({ principal, query }) => {
      const status = query.get('status') ?? 'all'
      if (status !== 'all' && !config.statuses.includes(status)) fail(400, 'invalid_status')
      const limit = query.get('limit') === null ? 50 : Number(query.get('limit'))
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail(400, 'invalid_limit')
      const u = await users.get(principal.user.id)
      const rows = await source.list(null, ruleOf(u), { ref: u.ref }, { status: status === 'all' ? null : status, limit })
      return { status: 200, body: { ok: true, records: rows.filter((r) => canSee(r, u)).map(project) } }
    })
    router.add('GET', '/api/records/:recordId', kit.readToolPolicy('GET /api/records/{recordId}', readers), async ({ principal, params }) => {
      if (!source.validKey(params.recordId)) fail(400, 'invalid_record_id')
      const u = await users.get(principal.user.id)
      const row = await source.get(null, params.recordId)
      if (!row || !canSee(row, u)) fail(404, 'record_not_found') // another person's row: its existence is not disclosed
      return { status: 200, body: { ok: true, record: project(row) } }
    })
    // the AI's count tool (manifest <entity>_stats): how many rows per status, over the rows THIS asker may see — so the model
    // never counts a list (the list tool returns 200 rows at most)
    registerAggregate({ router, kit }, defineAggregate({
      name: statsAggregateName(config),
      rows: async (asker) => {
        const u = await users.get(asker.id)
        const rows = await source.list(null, ruleOf(u), { ref: u?.ref }, { status: null, limit: MAX_STATS_ROWS + 1 })
        if (rows.length > MAX_STATS_ROWS) fail(413, 'too_many_rows', `more than ${MAX_STATS_ROWS} rows: count them in the table's own reports`)
        return rows.filter((r) => canSee(r, u)).map((r) => ({ status: String(r[table.status] ?? '') }))
      },
      measures: { count: { kind: 'count' } },
      dimensions: { status: { field: 'status' } },
      filters: { status: { field: 'status', values: [...config.statuses] } },
    }))
  }

  // approvals on the web (the same rule as the chat card)
  if (approval) {
    router.add('GET', '/api/approvals', HUMAN_MANAGERS, async ({ principal }) => {
      const rows = await withDb(null, async (db) => (await q(db, `select * from table_bridge_approval where status = 'pending' order by created_at`)).rows.map(approvalRow))
      const mine = []
      for (const a of rows) if (await mayDecide(a, principal.user)) mine.push(approvalJson(a))
      return { status: 200, body: { ok: true, approvals: mine } }
    })
    router.add('POST', '/api/approvals/:approvalId/decision', HUMAN_MANAGERS, async ({ principal, params, body }) => {
      const b = body ?? {}
      strictKeys(b, ['action'])
      if (!['approve', 'reject'].includes(b.action)) fail(400, 'invalid_action')
      if (!UUID_RE.test(params.approvalId)) fail(404, 'approval_not_found')
      const out = await kit.tx(async (t) => {
        const a = await getApproval(params.approvalId, { t })
        if (!a) fail(404, 'approval_not_found')
        if (!(await mayDecide(a, principal.user, { t }))) fail(403, 'role_not_permitted')
        const decided = await decide(t, a, { action: b.action, actor: principal.user, channel: 'web' })
        await t.revokeApprovalDeliveries({ approvalId: a.id }) // the chat cards of this approval stop working
        return decided
      })
      return { status: 200, body: { ok: true, approval: out } }
    })
  }

  // the roster (administrators)
  router.add('GET', '/api/admin/users', ADMIN, async () => ({
    status: 200, body: { ok: true, users: (await users.list()).map((u) => ({ id: u.id, loginId: u.loginId, ref: u.ref, role: u.role, active: u.active })) },
  }))
  router.add('POST', '/api/admin/users', ADMIN, async ({ body }) => {
    const b = body ?? {}
    strictKeys(b, ['loginId', 'password', 'role', 'displayName', 'ref'])
    if (typeof b.loginId !== 'string' || !LOGIN_RE.test(b.loginId)) fail(400, 'invalid_login_id')
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200) fail(400, 'invalid_password')
    if (!ROLES.includes(b.role)) fail(400, 'invalid_role')
    if (b.displayName !== undefined && (typeof b.displayName !== 'string' || !b.displayName.trim() || b.displayName.length > 60)) fail(400, 'invalid_display_name')
    if (b.ref !== undefined && (typeof b.ref !== 'string' || !b.ref || b.ref.length > 200)) fail(400, 'invalid_ref')
    if (await users.byLogin(b.loginId)) fail(409, 'login_id_taken')
    if (await users.byRef(b.ref ?? b.loginId)) fail(409, 'ref_taken')
    const u = await createUser(b)
    return { status: 201, body: { ok: true, user: { id: u.id, loginId: u.loginId, ref: u.ref, role: u.role, active: true } } }
  })
  router.add('PATCH', '/api/admin/users/:userId', ADMIN, async ({ principal, params, body }) => {
    const b = body ?? {}
    strictKeys(b, ['active'])
    if (typeof b.active !== 'boolean') fail(400, 'invalid_active')
    if (!UUID_RE.test(params.userId) || !(await users.get(params.userId))) fail(404, 'user_not_found')
    if (params.userId === principal.user.id && b.active === false) fail(422, 'cannot_deactivate_self')
    await users.setActive(params.userId, b.active)
    // deactivation ends the person's sessions and delegations at once (the kit re-checks hooks.employees on every use)
    if (!b.active) {
      await withDb(null, (db) => q(db, 'update table_bridge_session set revoked = 1 where user_id = $1', [params.userId]))
      await store.revokeDelegationsByUser(params.userId)
    }
    return { status: 200, body: { ok: true, user: employee(await users.get(params.userId)) } }
  })

  // people declared in the configuration (created once; the password is only set on creation)
  for (const p of config.users) {
    if (!(await users.byLogin(p.loginId))) await createUser({ loginId: p.loginId, password: p.password, role: p.role, displayName: p.displayName ?? p.loginId, ref: p.ref ?? p.loginId })
  }

  async function stop() {
    if (timer) clearInterval(timer)
    if (soon) clearTimeout(soon)
    timer = null
    while (polling) await polling.catch(() => {})
    await store.close()
  }

  return { ...bridge, kit, router, store, config, manifest, source, users, createUser, poll, start, stop, withDb, sql: (text, args) => withDb(null, (db) => q(db, text, args)) }
}

/** A running instance: createTableBridge + the HTTP listener + the poller. */
export async function startTableBridge({ port, host, ...options }) {
  const app = await createTableBridge(options)
  await app.poll() // the baseline (or the changes made while it was stopped)
  app.start()
  const http = await listen(app.handler, { port: port ?? app.config.server.port, host: host ?? app.config.server.host })
  return { app, base: http.base, stop: async () => { await http.stop(); await app.stop() } }
}
