// The Bridge v1 manifest of a table, generated from the configuration: the roles, the entity, one event per configured
// status change (payload: ids and status values only), its notification template, the approval events, the AI's read
// and propose tools and a daily count report. Served at GET /bridge/v1/manifest; the developer never writes it.
import { ROLES } from './config.mjs'

const ROLE_TEXT = {
  admin: { label: 'Administrator', description: 'Manages the people of this table and sees every row.' },
  manager: { label: 'Manager', description: 'Decides approvals and reads the reports.' },
  staff: { label: 'Staff', description: 'Works on the rows the access rules give them.' },
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** The count tool's aggregate (GET /bridge/v1/aggregates/<entity>-stats) and the most rows it counts. */
export const statsAggregateName = (config) => `${config.table.entity.replace(/_/g, '-')}-stats`
export const MAX_STATS_ROWS = 10_000

/** Roles that see at least one row (the others get no read tool). */
export function rolesWithAccess(config) {
  return ROLES.filter((r) => !config.access[r].none)
}

function scopeOf(rule, config) {
  if (rule.all) return 'all'
  const cols = rule.any?.flat().filter((c) => c.userRef).map((c) => c.column) ?? []
  return config.table.assignee && cols.includes(config.table.assignee) ? 'assigned' : 'own'
}

/** The payload keys of a status event: what changed, never text from the row. */
export function statusPayloadKeys(config) {
  return ['recordId', 'status', 'previousStatus', ...(config.table.assignee ? ['assigneeUserId'] : []), ...(config.table.requester ? ['requesterUserId'] : [])]
}

export function buildManifest(config) {
  const { system, table, statuses, read, events, approval, proposals } = config
  const e = table.entity
  const numbered = table.keyType === 'integer'
  const readers = rolesWithAccess(config)

  const roles = Object.fromEntries(ROLES.map((r) => [r, {
    label: ROLE_TEXT[r].label,
    scope: config.access[r].none ? 'own' : scopeOf(config.access[r], config),
    delegation: 'propose',
    description: ROLE_TEXT[r].description,
  }]))

  const manifestEvents = {}
  const templates = {}
  const audienceRules = {}
  if (table.assignee) audienceRules.assignee = { description: `The person named in the ${table.assignee} column of the row.`, implementedBy: 'table-bridge recipientsFor' }
  if (table.requester) audienceRules.requester = { description: `The person named in the ${table.requester} column of the row.`, implementedBy: 'table-bridge recipientsFor' }
  if (approval) audienceRules.approvers = { description: `Active ${approval.roles.join(' / ')} who can see the row, never the person who asked.`, roles: approval.roles, implementedBy: 'table-bridge approvers' }

  for (const ev of events) {
    const def = {
      label: cut(ev.label, 80),
      description: cut(`The ${table.status} of a ${table.label.toLowerCase()} became ${ev.to}${ev.from ? ` (from ${ev.from.join(' / ')})` : ''}.`, 400),
      aggregate: e,
      payload: statusPayloadKeys(config),
      severity: ev.severity,
    }
    if (ev.notify) {
      const audience = {}
      if (ev.notify.roles.length) audience.roles = [...new Set(ev.notify.roles)]
      const include = [...(ev.notify.assignee ? ['assignee'] : []), ...(ev.notify.requester ? ['requester'] : [])]
      if (include.length && !audience.roles) audience.rule = include.shift()
      if (include.length) audience.include = include
      def.audience = audience
      def.notify = { template: ev.type }
      templates[ev.type] = {
        intent: ev.action ? 'action' : 'info',
        ...(ev.action ? { action: cut(ev.action, 200) } : {}),
        description: cut(ev.message, 200),
        params: numbered ? { recordNumber: { type: 'integer' } } : {},
      }
    }
    manifestEvents[ev.type] = def
  }
  manifestEvents['approval.requested'] = {
    label: 'Approval request', aggregate: 'approval', payload: ['approvalId', 'subjectType', 'subjectId', 'requiredRole', 'expiresAt'], severity: 'info',
    audience: { roles: approval?.roles ?? ['admin', 'manager'] }, internal: 'approvals_im',
  }
  manifestEvents['approval.decided'] = {
    label: 'Approval decided', aggregate: 'approval', payload: ['approvalId', 'subjectType', 'subjectId', 'decision', 'status', 'channel', 'decidedByUserId'], severity: 'info', internal: 'approvals_im',
  }
  manifestEvents['sns_identity.unlinked'] = { label: 'Chat link removed', aggregate: 'sns_identity', payload: ['identityId', 'userId', 'platform'], severity: 'info', internal: 'identity' }

  const columns = read.columns.join(', ')
  const tools = []
  if (readers.length) {
    tools.push({
      name: `${e}_list`,
      description: cut(read.description ?? `${table.label}s (${columns}), newest first. Each person sees only the rows the access rules give them.`, 400),
      http: 'GET /api/records', access: 'read', roles: readers, pii: read.pii,
      input: { type: 'object', additionalProperties: false, properties: { status: { enum: [...statuses, 'all'] }, limit: { type: 'integer', minimum: 1, maximum: 200 } } },
    })
    tools.push({
      name: `${e}_stats`,
      description: cut(`How many ${table.label.toLowerCase()}s the asker can see, in all or per ${table.status} — counted by the system. Use it for "how many"; never count the list yourself.`, 400),
      http: `GET /bridge/v1/aggregates/${statsAggregateName(config)}`, access: 'read', roles: readers, pii: 'none',
      input: { type: 'object', required: ['measure'], additionalProperties: false, properties: { measure: { enum: ['count'] }, groupBy: { enum: ['status'] }, status: { enum: [...statuses] } } },
      returns: { value: 'the number of rows (without groupBy)', groups: `with groupBy: one { key, value } per ${table.status}`, asOf: 'when it was counted' },
    })
    tools.push({
      name: `${e}_get`,
      description: cut(`One ${table.label.toLowerCase()} by its ${table.primaryKey} (${columns}). A row the asker may not see is "not found".`, 400),
      http: 'GET /api/records/{recordId}', access: 'read', roles: readers, pii: read.pii,
      input: { type: 'object', required: ['recordId'], additionalProperties: false, properties: { recordId: numbered ? { type: 'integer' } : { type: 'string', maxLength: 200 } } },
    })
  }
  const proposers = proposals.roles.filter((r) => readers.includes(r))
  if (proposals.statuses.length && proposers.length) {
    tools.push({
      name: `${e}_propose_status`,
      description: cut(`Proposes a new ${table.status} (${proposals.statuses.join(', ')}) for a ${table.label.toLowerCase()} the asker can see. A person accepts or rejects the proposal; the AI changes nothing.`, 400),
      http: 'POST /bridge/v1/proposals', access: 'propose', roles: proposers, pii: 'none',
      input: { type: 'object', required: ['recordId', 'status'], additionalProperties: false, properties: { recordId: numbered ? { type: 'integer' } : { type: 'string' }, status: { enum: proposals.statuses } } },
    })
  }

  const sections = statuses
  return {
    bridge: 1,
    version: 'table-bridge-1',
    system: {
      id: system.id, name: cut(system.name, 80), locale: system.locale, timezone: system.timezone,
      description: cut(system.description ?? `One table (${table.source === 'bitable' ? 'a Feishu Bitable' : table.name}) served as a business system by table-bridge.`, 500),
    },
    roles,
    entities: {
      [e]: { label: cut(table.label, 60), pii: read.pii, ...(table.link.startsWith('/') ? { link: table.link } : {}) },
      approval: { label: 'Approval', pii: 'none' },
      proposal: { label: 'AI proposal', pii: 'none' },
      sns_identity: { label: 'Chat link', pii: 'personal' },
    },
    ...(Object.keys(audienceRules).length ? { audienceRules } : {}),
    events: manifestEvents,
    templates,
    tools,
    reports: {
      [`${e}_daily`]: {
        label: cut(`Daily ${table.label.toLowerCase()} counts`, 80),
        cron: ['0 8 * * 1-5'],
        audience: { roles: ['admin', 'manager'] },
        sections,
        sectionsByRole: Object.fromEntries(ROLES.map((r) => [r, sections])),
      },
    },
  }
}
