// SQLite store: the Bridge tables in one local file, through Node's built-in `node:sqlite` (no install, no server).
// Same interface and invariants as the memory and PostgreSQL stores (errors.mjs STORE_METHODS, test/store-contract.mjs).
//
//   const db = await openSqlite('./bridge.db')          // or new DatabaseSync(file) of the business's own
//   const store = createSqliteStore({ db })
//   store.migrate()                                      // the bridge_* tables (idempotent)
//
// One connection, one process: transactions are serialised in the process (BEGIN IMMEDIATE … COMMIT), and a call made
// outside a transaction waits for the running one, as in the memory store. Inside `store.tx(fn)`, `t.db` is the
// `DatabaseSync` itself: the business's own rows and its events commit together (outbox). Times are kept as epoch
// milliseconds and taken from the injectable clock `now` (tests). Another process may write the same file (WAL mode).
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { newServerKey } from '../crypto.mjs'
import { StoreConflict, triggerRef } from './errors.mjs'

const LIVE_CARD = `('issued', 'locked')`

/** Opens (creates) a SQLite file with WAL, foreign keys and a busy timeout. `node:sqlite` is loaded only here. */
export async function openSqlite(file, { timeoutMs = 5000 } = {}) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)
  db.exec(`pragma busy_timeout = ${Number(timeoutMs) | 0}`)
  if (file !== ':memory:') db.exec('pragma journal_mode = wal')
  db.exec('pragma foreign_keys = on')
  return db
}

export const SQLITE_BRIDGE_SCHEMA = `
create table if not exists bridge_setting (key text primary key, value text not null);
create table if not exists bridge_throttle_hit (id integer primary key autoincrement, bucket text not null, key text not null, at integer not null);
create index if not exists bridge_throttle_hit_lookup on bridge_throttle_hit (bucket, key, at);
create index if not exists bridge_throttle_hit_bucket on bridge_throttle_hit (bucket, at);
create table if not exists bridge_audit_log (id integer primary key autoincrement, at integer not null, actor text not null, action text not null, target text, detail text not null default '{}');
create index if not exists bridge_audit_log_action on bridge_audit_log (action, at);
create table if not exists bridge_identity (
  id text primary key, user_id text not null, platform text not null, team_id text not null default '', external_id text not null, bot_id text,
  method text not null default 'link_code', verified_at integer not null, created_at integer not null, unlinked_at integer);
create unique index if not exists bridge_identity_active on bridge_identity (platform, team_id, external_id) where unlinked_at is null;
create index if not exists bridge_identity_user on bridge_identity (user_id) where unlinked_at is null;
create table if not exists bridge_link_code (
  id text primary key, user_id text not null, code_hash text not null, created_at integer not null, expires_at integer not null, used_at integer, revoked_at integer);
create unique index if not exists bridge_link_code_live on bridge_link_code (code_hash) where used_at is null and revoked_at is null;
create table if not exists bridge_personal_bot (
  id text primary key, user_id text not null, platform text not null, bot_id text not null, created_at integer not null, revoked_at integer, unique (platform, bot_id));
create table if not exists bridge_assistant_ticket (
  id text primary key, token_hash text not null unique, user_id text not null, session_id text not null, created_at integer not null, expires_at integer not null, revoked_at integer);
create table if not exists bridge_event (
  id integer primary key autoincrement, event_type text not null, aggregate_type text not null, aggregate_id text not null, payload text not null, created_at integer not null);
create table if not exists bridge_delegation (
  id text primary key, token_hash text not null unique, user_id text not null, identity_id text references bridge_identity(id), session_id text,
  ticket_id text references bridge_assistant_ticket(id), source_event_id integer references bridge_event(id), created_at integer not null, expires_at integer not null, revoked_at integer);
create index if not exists bridge_delegation_identity on bridge_delegation (identity_id) where revoked_at is null;
create table if not exists bridge_notification_pref (user_id text primary key, types text not null default '{}', quiet_hours text, updated_at integer not null);
create table if not exists bridge_delivery (
  event_id integer not null references bridge_event(id), user_id text not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped', 'undeliverable')),
  channel text, message_ref text, error_code text, resolved_at integer not null, updated_at integer not null, primary key (event_id, user_id));
create table if not exists bridge_approval_delivery (
  id text primary key, approval_id text not null, user_id text not null, identity_id text not null references bridge_identity(id), token_hash text not null unique,
  status text not null default 'issued' check (status in ('issued', 'used', 'revoked', 'locked')), wrong_attempts integer not null default 0,
  message_ref text, sent_at integer, expires_at integer not null, created_at integer not null);
create unique index if not exists bridge_approval_delivery_live on bridge_approval_delivery (approval_id, user_id) where status in ('issued', 'locked');
create table if not exists bridge_report (
  id text primary key, kind text not null, report_date text not null, slot text not null, sections text not null, attention integer not null default 0,
  test integer not null default 0, created_by text, generated_at integer not null);
create unique index if not exists bridge_report_scheduled on bridge_report (kind, report_date, slot) where test = 0;
create table if not exists bridge_proposal (
  id text primary key, kind text not null, payload text not null,
  status text not null default 'pending_review' check (status in ('pending_review', 'accepted', 'rejected')), confidence real, for_user_id text,
  created_via text not null check (created_via in ('service', 'delegation')), created_at integer not null, decided_by text, decided_at integer, comment text);
create table if not exists bridge_ai_profile_version (version integer primary key check (version > 0), profile text not null, updated_by text, reason text, created_at integer not null);
create table if not exists bridge_assistant_attachment_settings (id integer primary key default 1 check (id = 1), roles text not null, types text not null, updated_by text, updated_at integer not null);
create table if not exists bridge_connector (id text primary key, definition text not null, secret_sealed text, secret_hint text, updated_by text, updated_at integer not null);
create table if not exists bridge_connector_rule (id text primary key, definition text not null, updated_by text, updated_at integer not null);
create table if not exists bridge_connector_run (
  id integer primary key autoincrement, rule_id text, connector_id text not null, operation_id text not null, trigger_kind text not null, trigger_ref text,
  actor text, status text not null, code text, http_status integer, duration_ms integer, proposal_id text, created_at integer not null);
create index if not exists bridge_connector_run_created on bridge_connector_run (created_at desc, id desc);
create table if not exists bridge_connector_state (
  id integer primary key default 1 check (id = 1), stopped integer not null default 0, stopped_by text, stopped_at integer, event_cursor integer not null default 0, cron_minute text);
`

// SQLite names the columns of a violated unique index, not the index: map them back to the names the other stores use.
const CONSTRAINTS = {
  'bridge_identity.platform, bridge_identity.team_id, bridge_identity.external_id': 'bridge_identity_active',
  'bridge_link_code.code_hash': 'bridge_link_code_live',
  'bridge_personal_bot.platform, bridge_personal_bot.bot_id': 'bridge_personal_bot_platform_bot_id_key',
  'bridge_assistant_ticket.token_hash': 'bridge_assistant_ticket_token_hash_key',
  'bridge_delegation.token_hash': 'bridge_delegation_token_hash_key',
  'bridge_approval_delivery.approval_id, bridge_approval_delivery.user_id': 'bridge_approval_delivery_live',
  'bridge_approval_delivery.token_hash': 'bridge_approval_delivery_token_hash_key',
  'bridge_ai_profile_version.version': 'bridge_ai_profile_version_pkey',
}

const ts = (v) => (v === null || v === undefined ? null : new Date(Number(v)))
const ms = (d) => (d === null || d === undefined ? null : new Date(d).getTime())
const json = (v) => (v === null || v === undefined ? null : JSON.parse(v))
const str = (v) => (v === null || v === undefined ? null : String(v))

const identityRow = (r) => r && ({
  id: r.id, userId: r.user_id, platform: r.platform, teamId: r.team_id, externalId: r.external_id, botId: r.bot_id ?? null,
  method: r.method, verifiedAt: ts(r.verified_at), createdAt: ts(r.created_at), unlinkedAt: ts(r.unlinked_at),
})
const linkCodeRow = (r) => r && ({ id: r.id, userId: r.user_id, codeHash: r.code_hash, createdAt: ts(r.created_at), expiresAt: ts(r.expires_at), usedAt: ts(r.used_at), revokedAt: ts(r.revoked_at) })
const botRow = (r) => r && ({ id: r.id, userId: r.user_id, platform: r.platform, botId: r.bot_id, createdAt: ts(r.created_at), revokedAt: ts(r.revoked_at) })
const ticketRow = (r) => r && ({ id: r.id, tokenHash: r.token_hash, userId: r.user_id, sessionId: r.session_id, createdAt: ts(r.created_at), expiresAt: ts(r.expires_at), revokedAt: ts(r.revoked_at) })
const delegationRow = (r) => r && ({
  id: r.id, tokenHash: r.token_hash, userId: r.user_id, identityId: r.identity_id ?? null, sessionId: r.session_id ?? null, ticketId: r.ticket_id ?? null,
  sourceEventId: r.source_event_id === null || r.source_event_id === undefined ? null : Number(r.source_event_id), createdAt: ts(r.created_at), expiresAt: ts(r.expires_at), revokedAt: ts(r.revoked_at),
})
const eventRow = (r) => r && ({ id: Number(r.id), type: r.event_type, aggregateType: r.aggregate_type, aggregateId: r.aggregate_id, payload: json(r.payload), createdAt: ts(r.created_at) })
const deliveryRow = (r) => r && ({
  eventId: Number(r.event_id), userId: r.user_id, status: r.status, channel: r.channel, messageRef: r.message_ref, errorCode: r.error_code,
  resolvedAt: ts(r.resolved_at), updatedAt: ts(r.updated_at),
})
const cardRow = (r) => r && ({
  id: r.id, approvalId: r.approval_id, userId: r.user_id, identityId: r.identity_id, tokenHash: r.token_hash, status: r.status,
  wrongAttempts: Number(r.wrong_attempts), messageRef: r.message_ref, sentAt: ts(r.sent_at), expiresAt: ts(r.expires_at), createdAt: ts(r.created_at),
})
const reportRow = (r) => r && ({
  id: r.id, kind: r.kind, date: r.report_date, slot: r.slot, sections: json(r.sections), attention: Number(r.attention), test: Boolean(r.test),
  createdBy: r.created_by, generatedAt: ts(r.generated_at),
})
const proposalRow = (r) => r && ({
  id: r.id, kind: r.kind, payload: json(r.payload), status: r.status, confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence),
  forUserId: r.for_user_id ?? null, createdVia: r.created_via, createdAt: ts(r.created_at), decidedBy: r.decided_by ?? null, decidedAt: ts(r.decided_at), comment: r.comment ?? null,
})
const attachmentSettingsRow = (r) => r && ({ roles: json(r.roles), types: json(r.types), updatedBy: r.updated_by ?? null, updatedAt: ts(r.updated_at) })
const aiProfileRow = (r) => r && ({ version: Number(r.version), profile: json(r.profile), updatedBy: r.updated_by ?? null, reason: r.reason ?? null, createdAt: ts(r.created_at) })
const connectorRow = (r) => r && ({
  id: r.id, connector: json(r.definition), hasSecret: Boolean(r.secret_sealed), secretHint: r.secret_sealed ? r.secret_hint : null, updatedBy: r.updated_by ?? null, updatedAt: ts(r.updated_at),
})
const ruleRow = (r) => r && ({ id: r.id, rule: json(r.definition), updatedBy: r.updated_by ?? null, updatedAt: ts(r.updated_at) })
const runRow = (r) => r && ({
  id: Number(r.id), ruleId: r.rule_id ?? null, connectorId: r.connector_id, operationId: r.operation_id, triggerKind: r.trigger_kind, triggerRef: r.trigger_ref ?? null,
  actor: r.actor ?? null, status: r.status, code: r.code ?? null, httpStatus: r.http_status ?? null, durationMs: r.duration_ms ?? null, proposalId: r.proposal_id ?? null,
  createdAt: ts(r.created_at),
})
const stateRow = (r) => ({
  stopped: Boolean(r?.stopped), stoppedBy: r?.stopped_by ?? null, stoppedAt: ts(r?.stopped_at), eventCursor: r ? Number(r.event_cursor) : 0, cronMinute: r?.cron_minute ?? null,
})

function conflictOf(error) {
  const m = /UNIQUE constraint failed: (.+)$/.exec(String(error?.message ?? ''))
  return m ? new StoreConflict(CONSTRAINTS[m[1].trim()] ?? 'unique') : null
}

function methods(db, now) {
  const t = () => now().getTime()
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const get = (sql, ...args) => db.prepare(sql).get(...args) ?? null
  const run = (sql, ...args) => {
    try { return db.prepare(sql).run(...args) } catch (error) { throw conflictOf(error) ?? error }
  }
  const getW = (sql, ...args) => { // a write with `returning *`
    try { return db.prepare(sql).get(...args) ?? null } catch (error) { throw conflictOf(error) ?? error }
  }

  return {
    async getServerKey() {
      run(`insert into bridge_setting (key, value) values ('server_key', ?) on conflict (key) do nothing`, newServerKey())
      return Buffer.from(get(`select value from bridge_setting where key = 'server_key'`).value, 'hex')
    },

    // ------------------------------------------------------------ throttles / audit
    async countHits(bucket, key, minutes) {
      return Number(get('select count(*) as n from bridge_throttle_hit where bucket = ? and key = ? and at > ?', bucket, String(key), t() - minutes * 60_000).n)
    },
    async countBucket(bucket, minutes) {
      return Number(get('select count(*) as n from bridge_throttle_hit where bucket = ? and at > ?', bucket, t() - minutes * 60_000).n)
    },
    async addHit(bucket, key) { run('insert into bridge_throttle_hit (bucket, key, at) values (?, ?, ?)', bucket, String(key), t()) },
    async pruneHits(olderThanMinutes = 1440) { run('delete from bridge_throttle_hit where at < ?', t() - olderThanMinutes * 60_000) },
    async audit({ actor, action, target = null, detail = {} }) {
      run('insert into bridge_audit_log (at, actor, action, target, detail) values (?, ?, ?, ?, ?)', t(), String(actor), action, target, JSON.stringify(detail))
    },
    async listAudit({ action, limit = 1000 } = {}) {
      const rows = action
        ? all('select * from bridge_audit_log where action = ? order by id desc limit ?', action, limit)
        : all('select * from bridge_audit_log order by id desc limit ?', limit)
      return rows.reverse().map((r) => ({ id: Number(r.id), at: ts(r.at), actor: r.actor, action: r.action, target: r.target, detail: json(r.detail) }))
    },

    // ------------------------------------------------------------ identities
    async findActiveIdentity({ platform, teamId = '', externalId }) {
      return identityRow(get('select * from bridge_identity where platform = ? and team_id = ? and external_id = ? and unlinked_at is null', platform, teamId ?? '', externalId))
    },
    async getIdentity(id) { return identityRow(get('select * from bridge_identity where id = ?', String(id))) },
    async listIdentities(userId, { platforms = null } = {}) {
      const rows = all('select * from bridge_identity where user_id = ? and unlinked_at is null order by created_at, rowid', String(userId))
      return rows.filter((r) => !platforms || platforms.includes(r.platform)).map(identityRow)
    },
    async listActiveIdentities() { return all('select * from bridge_identity where unlinked_at is null order by created_at, rowid').map(identityRow) },
    async insertIdentity({ userId, platform, teamId = '', externalId, botId = null, method = 'link_code' }) {
      return identityRow(getW('insert into bridge_identity (id, user_id, platform, team_id, external_id, bot_id, method, verified_at, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?) returning *',
        randomUUID(), String(userId), platform, teamId ?? '', externalId, botId, method, t(), t()))
    },
    async unlinkIdentity(id) { return run('update bridge_identity set unlinked_at = ? where id = ? and unlinked_at is null', t(), String(id)).changes > 0 },

    // ------------------------------------------------------------ link codes
    async insertLinkCode({ userId, codeHash, expiresAt }) {
      return linkCodeRow(getW('insert into bridge_link_code (id, user_id, code_hash, created_at, expires_at) values (?, ?, ?, ?, ?) returning *', randomUUID(), String(userId), codeHash, t(), ms(expiresAt)))
    },
    async revokeLiveLinkCodes(userId) { run('update bridge_link_code set revoked_at = ? where user_id = ? and used_at is null and revoked_at is null', t(), String(userId)) },
    async findLiveLinkCode(codeHash) { return linkCodeRow(get('select * from bridge_link_code where code_hash = ? and used_at is null and revoked_at is null', codeHash)) },
    async markLinkCodeUsed(id) { run('update bridge_link_code set used_at = ? where id = ?', t(), String(id)) },
    async revokeLinkCode(id) { run('update bridge_link_code set revoked_at = ? where id = ? and revoked_at is null', t(), String(id)) },

    // ------------------------------------------------------------ personal bots
    async getPersonalBot(platform, botId) { return botRow(get('select * from bridge_personal_bot where platform = ? and bot_id = ?', platform, botId)) },
    async insertPersonalBot({ userId, platform, botId }) {
      return botRow(getW('insert into bridge_personal_bot (id, user_id, platform, bot_id, created_at) values (?, ?, ?, ?, ?) returning *', randomUUID(), String(userId), platform, botId, t()))
    },
    async listPersonalBots(userId) { return all('select * from bridge_personal_bot where user_id = ? and revoked_at is null order by created_at, rowid', String(userId)).map(botRow) },
    async revokePersonalBot({ platform, botId, userId }) {
      return run('update bridge_personal_bot set revoked_at = ? where platform = ? and bot_id = ? and user_id = ? and revoked_at is null', t(), platform, botId, String(userId)).changes > 0
    },

    // ------------------------------------------------------------ assistant tickets / delegations
    async insertTicket({ tokenHash, userId, sessionId, expiresAt }) {
      return ticketRow(getW('insert into bridge_assistant_ticket (id, token_hash, user_id, session_id, created_at, expires_at) values (?, ?, ?, ?, ?, ?) returning *',
        randomUUID(), tokenHash, String(userId), String(sessionId), t(), ms(expiresAt)))
    },
    async findLiveTicket(tokenHash) { return ticketRow(get('select * from bridge_assistant_ticket where token_hash = ? and revoked_at is null and expires_at > ?', tokenHash, t())) },
    async getTicket(id) { return ticketRow(get('select * from bridge_assistant_ticket where id = ?', String(id))) },
    async revokeTicketsBySession(sessionId) { run('update bridge_assistant_ticket set revoked_at = ? where session_id = ? and revoked_at is null', t(), String(sessionId)) },
    async insertDelegation({ tokenHash, userId, identityId = null, sessionId = null, ticketId = null, sourceEventId = null, expiresAt }) {
      return delegationRow(getW(
        'insert into bridge_delegation (id, token_hash, user_id, identity_id, session_id, ticket_id, source_event_id, created_at, expires_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?) returning *',
        randomUUID(), tokenHash, String(userId), identityId, str(sessionId), ticketId, sourceEventId === null ? null : Number(sourceEventId), t(), ms(expiresAt)))
    },
    async findLiveDelegation(tokenHash) { return delegationRow(get('select * from bridge_delegation where token_hash = ? and revoked_at is null and expires_at > ?', tokenHash, t())) },
    async revokeDelegationsByIdentity(identityId) { run('update bridge_delegation set revoked_at = ? where identity_id = ? and revoked_at is null', t(), String(identityId)) },
    async revokeDelegationsByUser(userId) { run('update bridge_delegation set revoked_at = ? where user_id = ? and revoked_at is null', t(), String(userId)) },

    // ------------------------------------------------------------ events (outbox; transactions are serialised, so ids commit in order)
    async insertEvent({ type, aggregateType, aggregateId, payload }) {
      return Number(run('insert into bridge_event (event_type, aggregate_type, aggregate_id, payload, created_at) values (?, ?, ?, ?, ?)',
        type, aggregateType, String(aggregateId), JSON.stringify(payload), t()).lastInsertRowid)
    },
    async listEvents(after = 0, limit = 100) { return all('select * from bridge_event where id > ? order by id limit ?', Number(after), Number(limit)).map(eventRow) },
    async getEvent(id) { return eventRow(get('select * from bridge_event where id = ?', Number(id))) },
    async latestEventId() { return Number(get('select coalesce(max(id), 0) as id from bridge_event').id) },

    // ------------------------------------------------------------ notification preferences / deliveries
    async getPrefs(userId) {
      const r = get('select * from bridge_notification_pref where user_id = ?', String(userId))
      return r && { userId: r.user_id, types: json(r.types), quietHours: json(r.quiet_hours), updatedAt: ts(r.updated_at) }
    },
    async putPrefs(userId, { types, quietHours }) {
      const r = getW(`insert into bridge_notification_pref (user_id, types, quiet_hours, updated_at) values (?, ?, ?, ?)
        on conflict (user_id) do update set types = excluded.types, quiet_hours = excluded.quiet_hours, updated_at = excluded.updated_at returning *`,
      String(userId), JSON.stringify(types), JSON.stringify(quietHours ?? null), t())
      return { userId: r.user_id, types: json(r.types), quietHours: json(r.quiet_hours), updatedAt: ts(r.updated_at) }
    },
    async getDelivery(eventId, userId) { return deliveryRow(get('select * from bridge_delivery where event_id = ? and user_id = ?', Number(eventId), String(userId))) },
    async insertDeliveryIfAbsent({ eventId, userId, channel = null }) {
      return run('insert into bridge_delivery (event_id, user_id, channel, resolved_at, updated_at) values (?, ?, ?, ?, ?) on conflict (event_id, user_id) do nothing',
        Number(eventId), String(userId), channel, t(), t()).changes > 0
    },
    async updateDelivery(eventId, userId, { status, messageRef = null, errorCode = null, channel = null }) {
      return run(`update bridge_delivery set status = ?, message_ref = coalesce(?, message_ref), error_code = ?, channel = coalesce(?, channel), updated_at = ?
        where event_id = ? and user_id = ?`, status, messageRef, errorCode, channel, t(), Number(eventId), String(userId)).changes > 0
    },

    // ------------------------------------------------------------ approval card deliveries
    async findLiveApprovalDelivery(approvalId, userId) {
      return cardRow(get(`select * from bridge_approval_delivery where approval_id = ? and user_id = ? and status in ${LIVE_CARD}`, String(approvalId), String(userId)))
    },
    async insertApprovalDelivery({ id, approvalId, userId, identityId, tokenHash, expiresAt }) {
      return cardRow(getW('insert into bridge_approval_delivery (id, approval_id, user_id, identity_id, token_hash, expires_at, created_at) values (?, ?, ?, ?, ?, ?, ?) returning *',
        String(id), String(approvalId), String(userId), identityId, tokenHash, ms(expiresAt), t()))
    },
    async markApprovalDeliverySent(id, approvalId, messageRef) {
      return cardRow(getW('update bridge_approval_delivery set message_ref = ?, sent_at = ? where id = ? and approval_id = ? returning *', messageRef, t(), String(id), String(approvalId)))
    },
    async findApprovalDeliveryByToken(approvalId, tokenHash) {
      return cardRow(get('select * from bridge_approval_delivery where approval_id = ? and token_hash = ?', String(approvalId), tokenHash))
    },
    async latestApprovalDeliveryFor(approvalId, userId) {
      return cardRow(get('select * from bridge_approval_delivery where approval_id = ? and user_id = ? order by created_at desc, rowid desc limit 1', String(approvalId), String(userId)))
    },
    async getApprovalDelivery(id) { return cardRow(get('select * from bridge_approval_delivery where id = ?', String(id))) },
    async listIssuedApprovalDeliveriesOfUser(userId) {
      return all(`select * from bridge_approval_delivery where user_id = ? and status = 'issued' order by created_at, rowid`, String(userId)).map(cardRow)
    },
    async countWrongReplyCode(id, max) {
      const r = getW(`update bridge_approval_delivery set wrong_attempts = wrong_attempts + 1,
          status = case when wrong_attempts + 1 >= ? then 'locked' else status end
        where id = ? and status = 'issued' returning status`, Number(max), String(id))
      return r?.status ?? 'locked'
    },
    async setApprovalDeliveryStatus(id, status) { run('update bridge_approval_delivery set status = ? where id = ?', status, String(id)) },
    async revokeApprovalDeliveries({ approvalId, exceptId = null }) {
      run(`update bridge_approval_delivery set status = 'revoked' where approval_id = ? and status in ${LIVE_CARD} and (? is null or id <> ?)`, String(approvalId), str(exceptId), str(exceptId))
    },
    async revokeApprovalDeliveriesByIdentity(identityId) {
      run(`update bridge_approval_delivery set status = 'revoked' where identity_id = ? and status in ${LIVE_CARD}`, String(identityId))
    },

    // ------------------------------------------------------------ reports
    async insertReport({ kind, date, slot, sections, attention = 0, test = false, createdBy = null }) {
      return reportRow(getW(`insert into bridge_report (id, kind, report_date, slot, sections, attention, test, created_by, generated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict do nothing returning *`, randomUUID(), kind, String(date), slot, JSON.stringify(sections), attention, test ? 1 : 0, str(createdBy), t()))
    },
    async latestReport(kind) { return reportRow(get('select * from bridge_report where kind = ? order by generated_at desc, rowid desc limit 1', kind)) },

    // ------------------------------------------------------------ proposals
    async insertProposal({ kind, payload, confidence = null, forUserId = null, createdVia }) {
      return proposalRow(getW('insert into bridge_proposal (id, kind, payload, confidence, for_user_id, created_via, created_at) values (?, ?, ?, ?, ?, ?, ?) returning *',
        randomUUID(), kind, JSON.stringify(payload), confidence, str(forUserId), createdVia, t()))
    },
    async listProposals({ forUserId = null, status = null, kind = null, limit = 200 } = {}) {
      const args = []
      const where = []
      if (forUserId !== null) { args.push(String(forUserId)); where.push('for_user_id = ?') }
      if (status) { args.push(status); where.push('status = ?') }
      if (kind) { args.push(kind); where.push('kind = ?') }
      args.push(limit)
      return all(`select * from bridge_proposal ${where.length ? `where ${where.join(' and ')}` : ''} order by created_at desc, rowid desc limit ?`, ...args).map(proposalRow)
    },
    async getProposal(id) { return proposalRow(get('select * from bridge_proposal where id = ?', String(id))) },
    async decideProposal(id, { status, decidedBy, comment = null }) {
      return proposalRow(getW('update bridge_proposal set status = ?, decided_by = ?, decided_at = ?, comment = ? where id = ? returning *', status, String(decidedBy), t(), comment, String(id)))
    },

    // ------------------------------------------------------------ the AI employee's profile (versions; current = the highest)
    async insertAiProfileVersion({ profile, updatedBy = null, reason = null }) {
      return aiProfileRow(getW(`insert into bridge_ai_profile_version (version, profile, updated_by, reason, created_at)
        select coalesce(max(version), 0) + 1, ?, ?, ?, ? from bridge_ai_profile_version returning *`, JSON.stringify(profile), str(updatedBy), reason, t()))
    },
    async latestAiProfile() { return aiProfileRow(get('select * from bridge_ai_profile_version order by version desc limit 1')) },
    async getAiProfileVersion(version) { return aiProfileRow(get('select * from bridge_ai_profile_version where version = ?', Number(version))) },
    async listAiProfileVersions({ limit = 20 } = {}) {
      return all('select version, updated_by, reason, created_at from bridge_ai_profile_version order by version desc limit ?', limit)
        .map((r) => ({ version: Number(r.version), updatedBy: r.updated_by ?? null, reason: r.reason ?? null, createdAt: ts(r.created_at) }))
    },

    // ------------------------------------------------------------ attachments in the AI assistant panel (one row of settings)
    async getAttachmentSettings() { return attachmentSettingsRow(get('select * from bridge_assistant_attachment_settings where id = 1')) },
    async putAttachmentSettings({ roles, types, updatedBy = null }) {
      return attachmentSettingsRow(getW(`insert into bridge_assistant_attachment_settings (id, roles, types, updated_by, updated_at) values (1, ?, ?, ?, ?)
        on conflict (id) do update set roles = excluded.roles, types = excluded.types, updated_by = excluded.updated_by, updated_at = excluded.updated_at returning *`,
      JSON.stringify([...roles]), JSON.stringify([...types]), str(updatedBy), t()))
    },

    // ------------------------------------------------------------ external connectors (definitions, sealed secrets, rules, runs, state)
    async listConnectors() { return all('select * from bridge_connector order by id').map(connectorRow) },
    async getConnector(id) { return connectorRow(get('select * from bridge_connector where id = ?', String(id))) },
    async putConnector({ connector, updatedBy = null }) {
      return connectorRow(getW(`insert into bridge_connector (id, definition, updated_by, updated_at) values (?, ?, ?, ?)
        on conflict (id) do update set definition = excluded.definition, updated_by = excluded.updated_by, updated_at = excluded.updated_at returning *`,
      connector.id, JSON.stringify(connector), str(updatedBy), t()))
    },
    async deleteConnector(id) { return run('delete from bridge_connector where id = ?', String(id)).changes > 0 },
    async getConnectorSecret(id) {
      const r = get('select secret_sealed, secret_hint from bridge_connector where id = ?', String(id))
      return r?.secret_sealed ? { sealed: r.secret_sealed, hint: r.secret_hint } : null
    },
    async setConnectorSecret(id, { sealed = null, hint = null, updatedBy = null } = {}) {
      return run('update bridge_connector set secret_sealed = ?, secret_hint = ?, updated_by = ?, updated_at = ? where id = ?',
        sealed, sealed ? hint : null, str(updatedBy), t(), String(id)).changes > 0
    },
    async listConnectorRules() { return all('select * from bridge_connector_rule order by id').map(ruleRow) },
    async getConnectorRule(id) { return ruleRow(get('select * from bridge_connector_rule where id = ?', String(id))) },
    async putConnectorRule({ rule, updatedBy = null }) {
      return ruleRow(getW(`insert into bridge_connector_rule (id, definition, updated_by, updated_at) values (?, ?, ?, ?)
        on conflict (id) do update set definition = excluded.definition, updated_by = excluded.updated_by, updated_at = excluded.updated_at returning *`,
      rule.id, JSON.stringify(rule), str(updatedBy), t()))
    },
    async deleteConnectorRule(id) { return run('delete from bridge_connector_rule where id = ?', String(id)).changes > 0 },
    async insertConnectorRun({ ruleId = null, connectorId, operationId, trigger = { kind: 'manual' }, actor = null, status, code = null, httpStatus = null, durationMs = null, proposalId = null }) {
      return runRow(getW(`insert into bridge_connector_run (rule_id, connector_id, operation_id, trigger_kind, trigger_ref, actor, status, code, http_status, duration_ms, proposal_id, created_at)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
      ruleId, connectorId, operationId, trigger.kind, triggerRef(trigger), str(actor), status, code, httpStatus, durationMs, str(proposalId), t()))
    },
    async listConnectorRuns({ limit = 50, connectorId = null, ruleId = null } = {}) {
      return all(`select * from bridge_connector_run where (? is null or connector_id = ?) and (? is null or rule_id = ?) order by id desc limit ?`,
        connectorId, connectorId, ruleId, ruleId, limit).map(runRow)
    },
    async getConnectorState() { return stateRow(get('select * from bridge_connector_state where id = 1')) },
    async putConnectorState(patch) {
      const next = { ...stateRow(get('select * from bridge_connector_state where id = 1')), ...patch }
      return stateRow(getW(`insert into bridge_connector_state (id, stopped, stopped_by, stopped_at, event_cursor, cron_minute) values (1, ?, ?, ?, ?, ?)
        on conflict (id) do update set stopped = excluded.stopped, stopped_by = excluded.stopped_by, stopped_at = excluded.stopped_at,
          event_cursor = excluded.event_cursor, cron_minute = excluded.cron_minute returning *`,
      next.stopped ? 1 : 0, str(next.stoppedBy), ms(next.stoppedAt), Number(next.eventCursor ?? 0), next.cronMinute ?? null))
    },

    // ------------------------------------------------------------ "time passes" (tests / conformance fixtures)
    async expireLinkCodes(userId) {
      run('update bridge_link_code set expires_at = ? where user_id = ? and used_at is null and revoked_at is null', t() - 1000, String(userId))
    },
    async expireDelegation(tokenHash) { run('update bridge_delegation set expires_at = ? where token_hash = ?', t() - 1000, tokenHash) },
  }
}

/**
 * createSqliteStore({ db, now? }) -> store (`kind: 'sqlite'`). `db` is a `node:sqlite` DatabaseSync (see openSqlite).
 * Call `store.migrate()` once at start-up. `store.exclusive(fn)` runs fn(db) between transactions (a read of the business's
 * own tables that must not see a half-done transaction of this process).
 */
export function createSqliteStore({ db, now = () => new Date() } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new TypeError('createSqliteStore({ db }): a node:sqlite DatabaseSync is required')
  const core = methods(db, now)
  const als = new AsyncLocalStorage()
  let chain = Promise.resolve()
  const enqueue = (run) => {
    const result = chain.then(run, run)
    chain = result.then(() => {}, () => {})
    return result
  }
  function tx(fn) {
    const t = { ...core, db, inTransaction: true }
    if (als.getStore()) return fn(t) // nested: part of the outer transaction
    return enqueue(() => als.run(true, async () => {
      db.exec('begin immediate')
      try {
        const out = await fn(t)
        db.exec('commit')
        return out
      } catch (error) {
        if (db.isTransaction !== false) db.exec('rollback')
        throw error
      }
    }))
  }
  const store = {
    kind: 'sqlite',
    db,
    inTransaction: false,
    tx,
    exclusive: (fn) => (als.getStore() ? fn(db) : enqueue(() => als.run(true, () => fn(db)))),
    migrate() { db.exec(SQLITE_BRIDGE_SCHEMA); return [] },
    async close() { await enqueue(() => db.close()) },
  }
  for (const [name, fn] of Object.entries(core)) {
    store[name] = (...args) => (als.getStore() ? fn(...args) : enqueue(() => als.run(true, () => fn(...args))))
  }
  return store
}
