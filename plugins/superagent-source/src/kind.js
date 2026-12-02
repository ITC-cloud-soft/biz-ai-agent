// The `bridge` Source kind for DeepSeek's dsh-superagent: a business system that speaks Bridge v1 wakes the agent the way a
// GitHub issue or a Feishu message does.
//
// Mapping (see README.md "How the business system maps onto superagent"):
//   Trigger  = one business event of GET /bridge/v1/events (its id is stable: sha256 of ['bridge', system, event id])
//   Thread   = the business object the event is about: `<system>:<aggregateType>:<aggregateId>`
//   Actor    = the business user the event names as the one who acted (payload keys of the system row, default actorUserId);
//              none for a system event such as a scheduled scan (then it is judged like CI: no sender)
//   Channel  = back into the business system, as a proposal of the configured kind that a person reviews there
//
// Nothing here imports dsh-superagent: the kind is the plain object its SourceRegistry takes (src/sources/kind.ts), and the
// schemas implement only `parse` / `safeParse`, which is all the registry calls.
import { createHash } from 'node:crypto'

export const KIND = 'bridge'
export const HEALTH = 'bridge'
export const REPLY_MODES = Object.freeze(['proposal', 'off'])
export const LISTEN_MODES = Object.freeze(['addressed', 'all'])
export const DEFAULT_REPLY_KIND = 'agent_note'
export const DEFAULT_ACTOR_KEYS = Object.freeze(['actorUserId'])
/** The longest text one reply carries into the business system (longer replies are cut, with a mark). */
export const MAX_REPLY_CHARS = 4000

const SYSTEM_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const TYPE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
const PAYLOAD_KEY_RE = /^[a-z][A-Za-z0-9]{0,39}$/
const KIND_RE = /^[a-z][a-z0-9_]{0,59}$/
/** An allowed person: `<system>:<user id in that system>` (the user id is opaque; it is never a name). */
const ACTOR_RE = /^[a-z0-9][a-z0-9-]{0,62}:[A-Za-z0-9_.:@-]{1,128}$/

/** Same rule as dsh-superagent's core `key`: equal inputs give the same 32-character id. */
export function key(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
}

// ---------------------------------------------------------------------------------------------------------------- schemas

class SchemaError extends Error {
  constructor(path, message) { super(`${path}: ${message}`); this.name = 'SchemaError'; this.path = path }
}
/** A schema with the two methods dsh-superagent's registry calls (zod's shape: `safeParse` → `{ success, data | error }`). */
function schemaOf(parse) {
  return {
    parse,
    safeParse(value) {
      try { return { success: true, data: parse(value) } } catch (error) { return { success: false, error } }
    },
  }
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
function strictObject(value, path, keys) {
  if (value === undefined) return {}
  if (!isObject(value)) throw new SchemaError(path, 'must be an object')
  const unknown = Object.keys(value).filter((k) => !keys.includes(k))
  if (unknown.length) throw new SchemaError(path, `unknown keys ${unknown.join(', ')}`)
  return value
}
function integer(value, path, { min, max, fallback }) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) throw new SchemaError(path, `must be an integer ${min}-${max}`)
  return value
}
function oneOf(value, path, options, fallback) {
  if (value === undefined) return fallback
  if (!options.includes(value)) throw new SchemaError(path, `must be one of ${options.join(', ')}`)
  return value
}
/** A comma separated list in a text cell ('' and undefined are the empty list). */
function list(value, path, re) {
  if (value === undefined || value === null || value === '') return []
  if (typeof value !== 'string') throw new SchemaError(path, 'must be text')
  const items = value.split(',').map((item) => item.trim()).filter(Boolean)
  const bad = items.find((item) => !re.test(item))
  if (bad) throw new SchemaError(path, `"${bad}" is not valid`)
  return items
}

/**
 * The Source's configuration (the `source:bridge` settings block). Defaults receive nothing: no system is listed.
 *   systems[]         { id, listen: addressed | all, addressed?: 'type.a, type.b', actor?: 'actorUserId, decidedByUserId' }
 *                     `id` is an application id of the DSH-side registry (bridge-apps, or this plugin's `applications`).
 *   reply             proposal | off
 *   replyKind         the proposal kind the business system declares for the agent's notes
 */
export const ConfigSchema = schemaOf((raw) => {
  const value = strictObject(raw, 'config', ['systems', 'reply', 'replyKind', 'pollSeconds', 'batchSize', 'failuresBeforeError'])
  const systemsRaw = value.systems ?? []
  if (!Array.isArray(systemsRaw)) throw new SchemaError('systems', 'must be a list')
  const seen = new Set()
  const systems = systemsRaw.map((row, i) => {
    const path = `systems[${i}]`
    const r = strictObject(row, path, ['id', 'listen', 'addressed', 'actor'])
    if (typeof r.id !== 'string' || !SYSTEM_RE.test(r.id)) throw new SchemaError(`${path}.id`, `must match ${SYSTEM_RE}`)
    if (seen.has(r.id)) throw new SchemaError(`${path}.id`, `${r.id} is listed twice`)
    seen.add(r.id)
    const out = { id: r.id, listen: oneOf(r.listen, `${path}.listen`, LISTEN_MODES, 'addressed') }
    // the text cells keep their written form so the settings form shows what was saved; `systemRule` reads them
    list(r.addressed, `${path}.addressed`, TYPE_RE)
    list(r.actor, `${path}.actor`, PAYLOAD_KEY_RE)
    if (typeof r.addressed === 'string' && r.addressed.trim()) out.addressed = r.addressed.trim()
    if (typeof r.actor === 'string' && r.actor.trim()) out.actor = r.actor.trim()
    return out
  })
  const replyKind = value.replyKind === undefined || value.replyKind === '' ? DEFAULT_REPLY_KIND : value.replyKind
  if (typeof replyKind !== 'string' || !KIND_RE.test(replyKind)) throw new SchemaError('replyKind', `must match ${KIND_RE}`)
  return {
    systems,
    reply: oneOf(value.reply, 'reply', REPLY_MODES, 'proposal'),
    replyKind,
    pollSeconds: integer(value.pollSeconds, 'pollSeconds', { min: 5, max: 3600, fallback: 30 }),
    batchSize: integer(value.batchSize, 'batchSize', { min: 1, max: 500, fallback: 100 }),
    failuresBeforeError: integer(value.failuresBeforeError, 'failuresBeforeError', { min: 1, max: 20, fallback: 3 }),
  }
})

/** The Source's part of the Policy: who may originate work (`<system>:<user id>`). */
export const PolicySchema = schemaOf((raw) => {
  const value = strictObject(raw, 'policy', ['allowed'])
  const allowedRaw = value.allowed ?? []
  if (!Array.isArray(allowedRaw)) throw new SchemaError('allowed', 'must be a list')
  return {
    allowed: allowedRaw.map((row, i) => {
      const r = strictObject(row, `allowed[${i}]`, ['id', 'name'])
      if (typeof r.id !== 'string' || !ACTOR_RE.test(r.id)) throw new SchemaError(`allowed[${i}].id`, 'must be <system>:<user id>')
      if (r.name === undefined || r.name === '') return { id: r.id }
      if (typeof r.name !== 'string' || r.name.length > 100) throw new SchemaError(`allowed[${i}].name`, 'must be text up to 100 characters')
      return { id: r.id, name: r.name.trim() }
    }),
  }
})

/** The listening rule of one system row, read from its text cells. */
export function systemRule(config, systemId) {
  const row = config?.systems?.find((item) => item.id === systemId)
  if (!row) return null
  const actorKeys = list(row.actor, 'actor', PAYLOAD_KEY_RE)
  return {
    id: row.id,
    listen: row.listen,
    addressed: new Set(list(row.addressed, 'addressed', TYPE_RE)),
    actorKeys: actorKeys.length ? actorKeys : [...DEFAULT_ACTOR_KEYS],
  }
}

// ------------------------------------------------------------------------------------------------------------ translation

/** Thread id (without the `bridge:` prefix) of a business object. */
export const threadIdOf = (system, aggregateType, aggregateId) => `${system}:${aggregateType}:${aggregateId}`

/** A Bridge v1 event envelope as GET /bridge/v1/events returns it; anything else is unreadable and skipped. */
export function validEvent(event) {
  return isObject(event)
    && Number.isInteger(event.id) && event.id >= 1
    && typeof event.type === 'string' && TYPE_RE.test(event.type)
    && typeof event.aggregateType === 'string' && /^[a-z][a-z0-9_]*$/.test(event.aggregateType)
    && typeof event.aggregateId === 'string' && event.aggregateId.length >= 1 && event.aggregateId.length <= 128
    && isObject(event.payload)
    && typeof event.at === 'string' && Number.isFinite(Date.parse(event.at))
}

/** The first payload value of `keys` that is a usable user id (string or integer); '' when the event names nobody. */
export function actorOf(payload, keys) {
  for (const k of keys) {
    const v = payload?.[k]
    if (typeof v === 'string' && /^[A-Za-z0-9_.:@-]{1,128}$/.test(v)) return v
    if (Number.isInteger(v)) return String(v)
  }
  return ''
}

const scalarText = (value) => (value === null ? 'null' : typeof value === 'object' ? JSON.stringify(value) : String(value))

/**
 * The Trigger of one business event. `info` comes from the system's manifest when it could be read:
 * { eventLabel?, description?, entityLabel?, link? (absolute URL of the business object), internal? }.
 * The text lists only what the event carries: the type, the object and the whitelisted payload (IDs, dates, counts, status
 * values: Bridge invariant 4). Like every Trigger text it is data for the assessment, never authorization.
 */
export function bridgeTrigger(system, event, rule, info = {}) {
  const threadId = threadIdOf(system, event.aggregateType, event.aggregateId)
  const actor = actorOf(event.payload, rule?.actorKeys ?? DEFAULT_ACTOR_KEYS)
  const addressed = rule?.addressed?.has(event.type) ? 'direct' : undefined
  const payload = Object.entries(event.payload).map(([k, v]) => `${k}=${scalarText(v)}`).join(', ')
  const head = info.eventLabel ? `${info.eventLabel} (${event.type})` : event.type
  const text = [
    `${head} on ${info.entityLabel ?? event.aggregateType} ${event.aggregateId} in ${system}.`,
    ...(info.description ? [info.description] : []),
    ...(payload ? [`Payload: ${payload}`] : []),
  ].join('\n')
  const address = {
    system, aggregateType: event.aggregateType, aggregateId: event.aggregateId, eventId: String(event.id),
    ...(info.link ? { url: info.link } : {}),
  }
  return {
    id: key(KIND, system, String(event.id)),
    source: KIND,
    threads: [{ source: KIND, id: threadId }],
    actor: { source: KIND, id: actor ? `${system}:${actor}` : '' },
    // a person acted when the event names them; a system event (a scan, a schedule) has no sender, like CI
    human: Boolean(actor),
    ...(addressed ? { addressed } : {}),
    at: new Date(Date.parse(event.at)).toISOString(),
    text,
    channel: { source: KIND, thread: `${KIND}:${threadId}`, address },
    ...(info.link ? { url: info.link } : {}),
    meta: {
      system, eventId: event.id, type: event.type, aggregateType: event.aggregateType, aggregateId: event.aggregateId,
      ...(info.internal ? { internal: true } : {}),
    },
  }
}

/** What the manifest says about one event (labels, the object's link); {} when the manifest is unknown. */
export function eventInfo(manifest, event, apiUrl) {
  if (!isObject(manifest)) return {}
  const declared = manifest.events?.[event.type]
  const entity = manifest.entities?.[event.aggregateType]
  const info = {}
  if (typeof declared?.label === 'string') info.eventLabel = declared.label
  if (typeof declared?.description === 'string') info.description = declared.description
  if (declared?.internal) info.internal = true
  if (typeof entity?.label === 'string') info.entityLabel = entity.label
  if (typeof entity?.link === 'string' && apiUrl) {
    try {
      const path = entity.link.replace(/\{id\}/g, encodeURIComponent(event.aggregateId))
      info.link = new URL(path, apiUrl).toString()
    } catch { /* no link */ }
  }
  return info
}

// ------------------------------------------------------------------------------------------------------------------ kind

const L = (zh, en) => ({ zh, en })

/**
 * The SourceKind object. `deps.registry()` returns the DSH-side application registry ({ get(id) → app with `api`, `paths` })
 * or null; the Channel sends through it, so the service token stays on the DSH side and never enters superagent's settings.
 */
export function createBridgeKind(deps = {}) {
  const registry = typeof deps.registry === 'function' ? deps.registry : () => null
  return {
    kind: KIND,
    title: L('业务系统（Bridge v1）', 'Business system (Bridge v1)'),
    description: L(
      '让业务系统先开口：读取下列业务系统的 Bridge v1 事件（GET /bridge/v1/events）。一个事件是一个 Trigger，一个业务对象（例如一张采购申请）是一个 Thread；回复以「提案」写回业务系统，由人审核。',
      'Your business system speaks first: reads the Bridge v1 events (GET /bridge/v1/events) of the systems below. One event is one Trigger and one business object (such as a purchase request) is one Thread; replies go back into the business system as proposals that a person reviews.'),
    schema: ConfigSchema,
    fields: [
      { key: 'systems', type: 'rows', label: L('接收的业务系统', 'Business systems'),
        hint: L('系统 ID 是 DSH 侧应用登记（bridge-apps 或本插件的 applications）里的 ID；服务令牌留在那里，不写在这里。',
          'The id is an application id of the DSH-side registry (bridge-apps, or this plugin\'s applications); the service token stays there, never here.'),
        columns: [
          { key: 'id', type: 'text', label: L('系统 ID', 'System id'), pattern: '[a-z0-9][a-z0-9\\-]*' },
          { key: 'listen', type: 'select', label: L('接收', 'Receive'), options: [
            { value: 'addressed', label: L('仅发给智能体的事件', 'Events addressed to the agent') },
            { value: 'all', label: L('全部事件', 'All events') }] },
          { key: 'addressed', type: 'text', optional: true, label: L('发给智能体的事件类型（逗号分隔）', 'Event types addressed to the agent (comma separated)') },
          { key: 'actor', type: 'text', optional: true, label: L('指明行动者的 payload 键（默认 actorUserId）', 'Payload keys naming the actor (default actorUserId)') },
        ] },
      { key: 'reply', type: 'select', label: L('回复', 'Replies'), options: [
        { value: 'proposal', label: L('作为提案写回业务系统', 'Into the business system as a proposal') },
        { value: 'off', label: L('不回复', 'No replies') }] },
      { key: 'replyKind', type: 'text', pattern: '[a-z][a-z0-9_]*', label: L('提案类型', 'Proposal kind'),
        hint: L('业务系统为智能体的备注声明的提案类型（默认 agent_note）。业务系统必须以 409 拒绝重复的 messageId。',
          'The proposal kind the business system declares for the agent\'s notes (default agent_note). It must refuse a repeated messageId with 409.') },
      { key: 'pollSeconds', type: 'number', advanced: true, min: 5, max: 3600, label: L('轮询间隔 / 秒', 'Polling interval / seconds') },
      { key: 'batchSize', type: 'number', advanced: true, min: 1, max: 500, label: L('每次读取的事件数', 'Events per read') },
      { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: L('连续失败几次后报告异常', 'Failed polls before reporting an error') },
    ],
    health: [HEALTH],
    scope({ meta }, config) {
      const rule = systemRule(config, meta?.system)
      if (!rule) return { listened: false, reason: 'system_not_listed' }
      // events the framework's own plugins consume (approval cards, chat links) are not the agent's business
      if (meta.internal === true) return { listened: false, reason: 'internal_event' }
      return { listened: true, observed: rule.listen === 'all', row: rule.id }
    },
    channel: {
      allowed: (address, config) => config?.reply === 'proposal' && Boolean(systemRule(config, address?.system)),
      send: (_host, message) => sendProposal(registry, deps.config, message),
      link: (address) => ({
        url: address?.url ?? '',
        label: L(`${address?.system ?? '?'} 的 ${address?.aggregateType ?? '?'} ${address?.aggregateId ?? ''}`.trim(),
          `${address?.aggregateType ?? '?'} ${address?.aggregateId ?? ''} in ${address?.system ?? '?'}`.trim()),
      }),
    },
    // `purchase-requests:purchase_request:<id>` (or the same with the `bridge:` prefix) names that object's Thread
    find(query) {
      const q = String(query ?? '').trim().replace(/^bridge:/, '')
      const m = /^([a-z0-9][a-z0-9-]*):([a-z][a-z0-9_]*):(\S{1,128})$/.exec(q)
      return { threads: m ? [`${KIND}:${q}`] : [], terms: [] }
    },
    policy: {
      schema: PolicySchema,
      fields: [{ key: 'allowed', type: 'rows', label: L('能发起工作的业务用户', 'Business users who may originate work'),
        hint: L('写作 <系统 ID>:<该系统里的用户 ID>（不透明的 ID，不写姓名）。', 'Written <system id>:<user id in that system> (an opaque id, never a name).'),
        columns: [
          { key: 'id', type: 'text', label: L('用户', 'User'), pattern: '[a-z0-9][a-z0-9\\-]*:[A-Za-z0-9_.:@\\-]+' },
          { key: 'name', type: 'text', label: L('备注', 'Note'), optional: true }] }],
      explicit: L('名单里的用户触发的、类型被标为「发给智能体」的事件。', 'An event of a type marked as addressed to the agent, acted by a user on the list.'),
      unnamed: { person: L('业务用户', 'Business user'), bot: L('业务系统', 'Business system') },
      rows(stored) {
        const parsed = ConfigSchema.safeParse(stored)
        const systems = parsed.success ? parsed.data.systems : []
        return systems.map((system) => {
          const all = system.listen === 'all'
          return { id: system.id, label: system.id, note: all ? L('全部事件', 'All events') : L('仅发给智能体的', 'Addressed only'),
            cells: { listedUnaddressed: all, unlistedAddressed: true, unlistedUnaddressed: all } }
        })
      },
    },
    environment: {
      variables: [
        { key: 'DSH_SUPERAGENT_BRIDGE_SYSTEM', description: L('接下工单的业务系统 ID；工单不是从业务系统来的时为空', 'The business system that started the ticket; empty when it did not start there') },
        { key: 'DSH_SUPERAGENT_BRIDGE_EVENT_ID', description: L('接下工单的业务事件 ID（可用于按事件申请委托）', 'The id of the business event that started the ticket (usable for a per-event delegation)') },
        { key: 'DSH_SUPERAGENT_BRIDGE_EVENT_TYPE', description: L('该事件的类型', 'The type of that event') },
        { key: 'DSH_SUPERAGENT_BRIDGE_SUBJECT', description: L('该事件所指的业务对象，<aggregateType>:<aggregateId>', 'The business object of that event, as <aggregateType>:<aggregateId>') },
      ],
      values: ({ trigger }) => {
        const own = trigger?.source === KIND
        const m = own ? trigger.meta ?? {} : {}
        return {
          DSH_SUPERAGENT_BRIDGE_SYSTEM: own ? String(m.system ?? '') : '',
          DSH_SUPERAGENT_BRIDGE_EVENT_ID: own && m.eventId !== undefined ? String(m.eventId) : '',
          DSH_SUPERAGENT_BRIDGE_EVENT_TYPE: own ? String(m.type ?? '') : '',
          DSH_SUPERAGENT_BRIDGE_SUBJECT: own && m.aggregateType ? `${m.aggregateType}:${m.aggregateId ?? ''}` : '',
        }
      },
    },
  }
}

// --------------------------------------------------------------------------------------------------------------- channel

const PROPOSALS_PATH = '/bridge/v1/proposals'

/**
 * Sends one OutboundMessage as a proposal on the business object (POST /bridge/v1/proposals with the service token only):
 * the business system records it pending review; the agent never decides. Idempotent by `message.id` (the payload's
 * `messageId`; the business system answers 409 to a repeat, which counts as sent).
 *   'sent'  2xx, or 409 (already recorded)
 *   'gone'  404 / 410 / 422: the object can never take the note (deleted, closed, unknown)
 *   throws  anything else (unreachable, 5xx, 401/403, 400 such as an undeclared kind): Outbox retries with backoff
 */
export async function sendProposal(registry, configOf, message) {
  const { system, aggregateType, aggregateId, eventId } = message?.channel?.address ?? {}
  if (!system || !aggregateType || !aggregateId) throw new Error('bridge reply: the address names no business object')
  const app = registry()?.get?.(system)
  if (!app?.api) throw new Error(`bridge reply: business system ${system} is not in the DSH application registry`)
  const config = typeof configOf === 'function' ? configOf() : null
  const kind = config?.replyKind ?? DEFAULT_REPLY_KIND
  const text = String(message.text ?? '')
  const payload = {
    subjectType: aggregateType,
    subjectId: aggregateId,
    ...(eventId ? { eventId: Number(eventId) } : {}),
    messageId: message.id,
    messageKind: message.kind,
    text: text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS - 1)}…` : text,
  }
  const path = app.paths?.connectorPropose || PROPOSALS_PATH
  try {
    await app.api.post(path, { kind, payload })
    return 'sent'
  } catch (error) {
    const status = Number(error?.status ?? 0)
    if (status === 409) return 'sent'
    if (status === 404 || status === 410 || status === 422) return 'gone'
    throw error
  }
}
