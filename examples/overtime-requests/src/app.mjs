// overtime-requests — employees of a fictional company request overtime, in one file.
//
// A staff member requests overtime hours for one work date with a reason category; a manager or an administrator approves or
// rejects it (on the web or with the approval card in their own chat; never the requester). A request that waits 2 days is
// followed up once (overtime.unanswered). Staff see their own requests; managers and administrators see all.
//
// Everything Bridge v1 needs comes from @dsh-bridge/server-kit; this file only holds what knows the business: its data, its
// login, and the hooks (who exists, who is told, who decides, what the AI may propose). The store is the kit's MEMORY store and
// the business data are plain maps (nothing persists across a restart); a real system keeps the hooks and swaps both.
//
// Knowledge: the overtime policy in knowledge/*.md (en / ja / zh), indexed with per-section visibility, searched with the
// asker's own rights at GET /bridge/v1/knowledge/search, and the handbook screen /handbook/:docId the sources link to.
// Graph: GET /bridge/v1/graph/neighbors — the direct relations of one overtime request or approval (IDs and types only).
// Statistics: GET /bridge/v1/aggregates/overtime-requests — counts and hours, scoped like the list screen.
//
// Built from examples/leave-requests-knowledge with skills/agent-builder.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  addDays, createBridgeApp, createMemoryStore, DATE_RE, DUMMY_PASSWORD_HASH, fail, hashPassword, header, listen, newToken, POLICY,
  sha256, strictKeys, todayIn, UUID_RE, verifyPassword,
} from '@dsh-bridge/server-kit'
import { createAgentSettings, feedbackProposalKind, signInPage, redirectToSignIn } from '@dsh-bridge/agent-settings'
import { createDshGateway, gatewayOptionsFromEnv } from '@dsh-bridge/gateway'
import { registerAggregate } from '@dsh-bridge/server-kit'
import { registerGraph } from '@dsh-bridge/graph'
import { bridgePiiScreen, buildKnowledgeIndex, canSee, readKnowledgeDir, registerKnowledge } from '@dsh-bridge/knowledge'

export const MANIFEST_FILE = fileURLToPath(new URL('../bridge.manifest.yaml', import.meta.url))
export const KNOWLEDGE_DIR = fileURLToPath(new URL('../knowledge/', import.meta.url))
/** The retrieval evals (npm run evals): the settings plugin's change gate runs the same questions on a change. */
export const KNOWLEDGE_EVALS_FILE = fileURLToPath(new URL('../evals/knowledge.evals.json', import.meta.url))
export const ROLES = Object.freeze(['admin', 'manager', 'staff'])
/** The reason categories of an overtime request (no free text: a reason in words would carry personal data). */
export const CATEGORIES = Object.freeze(['deadline', 'incident', 'customer', 'event', 'other'])
export const STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'cancelled'])
/** Hours of one request: 0.5 to 8 in half hours (to confirm with the policy owner). */
export const MIN_HOURS = 0.5
export const MAX_HOURS = 8
/** Pending + approved hours of one employee in one calendar month may not exceed this (to confirm with the policy owner). */
export const MONTHLY_CAP_HOURS = 45
/** A request may be made up to DAYS_BACK days after the work date and up to DAYS_AHEAD days before it (to confirm). */
export const DAYS_BACK = 7
export const DAYS_AHEAD = 60
const SESSION_COOKIE = 'ot_session'
const SESSION_TTL_MS = 12 * 3600_000
const UNANSWERED_DAYS = 2
const APPROVAL_TTL_DAYS = 7
const LOGIN_FAILURES = 5 // per login id per 10 minutes
const MANAGERS = ['admin', 'manager']
const HOLDS_HOURS = ['pending', 'approved'] // the request counts against the monthly cap

/**
 * Synonym groups of the knowledge search (the first word of a group is the one the documents use; single words only). Shared by
 * the app and evals/run.mjs. Owners' wording; tuned with the evals and listed in the README.
 */
export const KNOWLEDGE_SYNONYMS = Object.freeze([
  // English
  ['request', 'ask', 'apply'],
  ['least', 'smallest', 'minimum'],
  ['cap', 'maximum'],
  ['rest', 'saturday', 'sunday', 'weekend'],
  // 日本語
  ['上限', '最大', '最高'],
  ['割増', 'パーセント'],
  // 中文
  ['休息日', '周末'],
  ['晚上', '夜里', '夜间'],
  ['事后', '补申请'],
])

/** The declared statistics of overtime requests (rows: the requests the asker may see). Exported for the manifest test. */
export const OVERTIME_STATS = (all, visibleTo) => ({
  name: 'overtime-requests',
  rows: (asker) => [...all()].filter(visibleTo(asker)).map((o) => ({ status: o.status, workDate: o.workDate, hours: o.hours })),
  measures: { count: { kind: 'count' }, hours: { kind: 'sum', field: 'hours', unit: 'hours' }, average_hours: { kind: 'avg', field: 'hours', unit: 'hours' } },
  dimensions: { status: { field: 'status' }, month: { field: 'workDate', bucket: 'month' } },
  filters: { status: { field: 'status', values: [...STATUSES] }, from: { field: 'workDate', op: 'gte', type: 'date' }, to: { field: 'workDate', op: 'lte', type: 'date' } },
})

/**
 * The DSH gateway's options from the environment (src/server.mjs): null when none of DSH_URL / DSH_LAUNCH_LOG / DSH_SUPERVISE=1 /
 * DSH_LAUNCH_TOKEN is set (the app then starts without /dsh). DSH_PUBLIC_HOOK_PATHS lists the IM webhooks (LINE, Teams …) that
 * reach DSH without a session. See packages/gateway/README.md.
 */
export function dshFromEnv(env = process.env, options = {}) {
  const gw = gatewayOptionsFromEnv(env, options)
  return gw && { target: gw.target, launchToken: gw.launchToken, publicPaths: gw.publicPaths, publicPrefixes: gw.publicPrefixes }
}

/**
 * createOvertimeApp({ serviceToken, bffSecret, now?, log?, manifest?, webBase?, knowledgeDir?, knowledgeOptions? })
 *   -> { handler, kit, router, store, data, createUser, requestOvertime, scanUnanswered, knowledge, rebuildKnowledge, ... }
 * manifest: { file } (default bridge.manifest.yaml) or { manifest } (tests); webBase: the business web's URL in sources ('' = paths)
 * knowledgeOptions: passed to the knowledge service (synonyms default KNOWLEDGE_SYNONYMS; embedder, rerank …; none = BM25F)
 * dataDir / agentEnv / agentFetch / vectorDb: the settings plugin (@dsh-bridge/agent-settings): its data directory (default a new
 *   temp directory), where it reads keys and AGENT_VECTOR_DB_URL, the fetch for model calls, a database for pgvector
 * dsh: { target, launchToken, publicPaths?, publicPrefixes? } — a running DSH: the framework's DSH gateway at /dsh
 *   (administrators only), for the IM bot pages; publicPaths / publicPrefixes: the IM webhooks that reach DSH without a session
 *   (src/server.mjs takes all of it from gatewayOptionsFromEnv)
 */
export async function createOvertimeApp({
  serviceToken, bffSecret, orgId = 'example-org', now = () => new Date(), log = () => {},
  manifest = { file: MANIFEST_FILE }, webBase = '', knowledgeDir = KNOWLEDGE_DIR, knowledgeOptions = {},
  dataDir = null, agentEnv = process.env, agentFetch = globalThis.fetch, vectorDb = null, dsh = null, modelRouter = {},
  knowledgeEvals = JSON.parse(readFileSync(KNOWLEDGE_EVALS_FILE, 'utf8')),
}) {
  const store = createMemoryStore({ now })
  const data = { users: new Map(), sessions: new Map(), overtime: new Map(), approvals: new Map() }
  const today = () => todayIn('UTC', now())
  const daysSince = (date) => Math.floor((now().getTime() - date.getTime()) / 86_400_000)
  const employee = (u) => u && { id: u.id, role: u.role, active: u.active }

  // ── the business's own login (the kit never sees passwords) ───────────────────────────────────────────────────────
  async function createUser({ loginId, password, role, displayName }) {
    const u = { id: randomUUID(), loginId, role, displayName, active: true, passwordHash: await hashPassword(password) }
    data.users.set(u.id, u)
    return u
  }
  function sessionOf(req) {
    const auth = header(req, 'authorization')
    let token = auth && /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : null
    for (const part of String(header(req, 'cookie') ?? '').split(';')) {
      const [k, ...v] = part.trim().split('=')
      if (!token && k === SESSION_COOKIE) token = decodeURIComponent(v.join('='))
    }
    const s = token && data.sessions.get(sha256(token))
    return s && !s.revoked && s.expiresAt > now() ? s : null
  }
  const sessionCookie = (token, maxAge) => `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`

  // ── overtime requests and their approval (one approval per request; managers decide, never the requester) ─────────
  const overtimeJson = (o) => ({ id: o.id, requesterUserId: o.requesterUserId, workDate: o.workDate, hours: o.hours, category: o.category, status: o.status, requestedAt: o.createdAt.toISOString() })
  const approvalJson = (a) => ({ id: a.id, subjectType: a.subjectType, subjectId: a.subjectId, status: a.status, expiresAt: a.expiresAt.toISOString(), decidedBy: a.decidedBy ?? null, channel: a.channel ?? null })
  /** THE approval rule (the web route and the chat card both use it): an active manager or administrator, never the requester. */
  const mayDecide = (a, user) => Boolean(user && user.active !== false && MANAGERS.includes(user.role) && String(user.id) !== String(a.requestedBy))
  /** THE visibility rule (list screen, statistics, graph, report): staff their own requests, managers and administrators all. */
  const visibleTo = (user) => (o) => user.role !== 'staff' || o.requesterUserId === user.id
  const unanswered = (minDays = UNANSWERED_DAYS) => [...data.overtime.values()].filter((o) => o.status === 'pending' && daysSince(o.createdAt) >= minDays)

  function checkDate(workDate) {
    if (typeof workDate !== 'string' || !DATE_RE.test(workDate) || Number.isNaN(Date.parse(`${workDate}T00:00:00Z`))) fail(400, 'invalid_date')
    if (workDate < addDays(today(), -DAYS_BACK) || workDate > addDays(today(), DAYS_AHEAD)) fail(400, 'invalid_date')
  }
  function checkHours(hours) {
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < MIN_HOURS || hours > MAX_HOURS || !Number.isInteger(hours * 2)) fail(400, 'invalid_hours')
  }
  /** The monthly cap: the requester's pending + approved hours in the work date's month, this request included. */
  function checkMonthlyCap(userId, workDate, hours, exceptId = null) {
    const month = workDate.slice(0, 7)
    const held = [...data.overtime.values()]
      .filter((o) => o.id !== exceptId && o.requesterUserId === userId && HOLDS_HOURS.includes(o.status) && o.workDate.slice(0, 7) === month)
      .reduce((sum, o) => sum + o.hours, 0)
    if (held + hours > MONTHLY_CAP_HOURS) fail(422, 'monthly_cap_exceeded')
  }

  /** The business change and its event in one transaction (outbox): the request, its approval, approval.requested. */
  async function requestOvertime(user, body) {
    strictKeys(body, ['workDate', 'hours', 'category'])
    checkDate(body.workDate)
    checkHours(body.hours)
    if (!CATEGORIES.includes(body.category)) fail(400, 'invalid_category')
    checkMonthlyCap(user.id, body.workDate, body.hours)
    const o = { id: randomUUID(), requesterUserId: user.id, workDate: body.workDate, hours: body.hours, category: body.category, status: 'pending', createdAt: now() }
    const a = { id: randomUUID(), subjectType: 'overtime_request', subjectId: o.id, requiredRole: 'manager', requestedBy: user.id, status: 'pending', expiresAt: new Date(now().getTime() + APPROVAL_TTL_DAYS * 86_400_000) }
    await kit.tx(async (t) => {
      await kit.emitEvent(t, {
        type: 'approval.requested', aggregateType: 'approval', aggregateId: a.id,
        payload: { approvalId: a.id, subjectType: a.subjectType, subjectId: a.subjectId, requiredRole: a.requiredRole, expiresAt: a.expiresAt.toISOString() },
      })
      data.overtime.set(o.id, o) // the memory store's transaction cannot roll maps back: change them after the event is written
      data.approvals.set(a.id, a)
    })
    return { overtimeRequest: overtimeJson(o), approval: approvalJson(a) }
  }

  /** A person's decision (web or chat card) inside the caller's transaction: the request, the approval, approval.decided. */
  async function decide(t, a, { action, actor, channel }) {
    if (a.status !== 'pending') fail(409, 'already_decided')
    if (a.expiresAt <= now()) fail(409, 'approval_expired')
    const o = data.overtime.get(a.subjectId)
    if (!o || o.status !== 'pending') fail(409, 'request_not_pending')
    const status = action === 'approve' ? 'approved' : 'rejected'
    await kit.emitEvent(t, {
      type: 'approval.decided', aggregateType: 'approval', aggregateId: a.id,
      payload: { approvalId: a.id, subjectType: a.subjectType, subjectId: a.subjectId, decision: action, status, channel, decidedByUserId: actor.id },
    })
    Object.assign(a, { status, decidedBy: actor.id, channel })
    o.status = status
    return approvalJson(a)
  }

  /** The follow-up: one overtime.unanswered per request that has waited long enough (the scheduler of a real system runs it). */
  async function scanUnanswered(minDays = UNANSWERED_DAYS) {
    const created = []
    for (const o of unanswered(minDays).filter((x) => !x.unansweredNotified)) {
      const eventId = await kit.tx(async (t) => kit.emitEvent(t, {
        type: 'overtime.unanswered', aggregateType: 'overtime_request', aggregateId: o.id,
        payload: { overtimeRequestId: o.id, requesterUserId: o.requesterUserId, workDate: o.workDate, daysWaiting: daysSince(o.createdAt) },
      }))
      o.unansweredNotified = true
      created.push({ overtimeRequestId: o.id, eventId })
    }
    return created
  }

  // ── the hooks: the only Bridge code that knows this business ─────────────────────────────────────────────────────
  const hooks = {
    employees: {
      get: async (id) => employee(data.users.get(String(id))),
      getMany: async (ids) => ids.map((id) => employee(data.users.get(String(id)))).filter(Boolean),
      list: async ({ roles } = {}) => [...data.users.values()].filter((u) => u.active && (!roles || roles.includes(u.role))).map(employee),
    },
    authenticate: async (req) => {
      const s = sessionOf(req)
      const u = s && data.users.get(s.userId)
      return u?.active ? { user: { id: u.id, role: u.role }, sessionId: s.sessionId } : null
    },
    isSessionLive: async (sessionId) => [...data.sessions.values()].some((s) => s.sessionId === sessionId && !s.revoked && s.expiresAt > now()),

    /** Who is told about an event, and with which typed parameters (never names). The system decides, not the AI. */
    recipientsFor: async (event) => {
      if (event.type !== 'overtime.unanswered') return null
      const o = data.overtime.get(event.payload.overtimeRequestId)
      if (!o) return { stale: 'deleted' }
      if (o.status !== 'pending') return { stale: 'decided' }
      const users = [...data.users.values()].filter((u) => u.active && (MANAGERS.includes(u.role) || u.id === o.requesterUserId)).map(employee)
      const waiting = unanswered()
      return {
        users,
        dedupeKey: `overtime.unanswered:${o.id}`,
        link: `/overtime-requests/${o.id}`,
        paramsFor: (u) => ({ count: waiting.filter(visibleTo(u)).length, daysWaiting: event.payload.daysWaiting, workDate: o.workDate }),
      }
    },

    approvals: {
      get: async (id) => data.approvals.get(String(id)) ?? null,
      approvers: async (a) => [...data.users.values()].filter((u) => mayDecide(a, u)).map(employee),
      /** The chat card: IDs, a date, hours and a category only — no names. */
      card: async (a) => {
        const o = data.overtime.get(a.subjectId)
        return {
          title: 'Overtime request',
          fields: [
            { label: 'Request', value: String(a.subjectId).slice(0, 8) },
            { label: 'Work date', value: o ? o.workDate : '-' },
            { label: 'Hours', value: o ? String(o.hours) : '-' },
            { label: 'Category', value: o ? o.category : '-' },
            { label: 'Decide by', value: a.expiresAt.toISOString().slice(0, 10) },
          ],
          body: 'Approve or reject with the buttons or the reply code. Details are in Overtime Requests.',
        }
      },
      mayDecide: async (a, user) => mayDecide(a, user), // the same rule as the web
      decide: (a, decision, ctx) => decide(ctx.t, a, decision),
    },

    /** What the AI may propose (a person accepts or rejects every proposal; apply runs only then). */
    proposalKinds: {
      overtime_new_date: {
        roles: [...ROLES],
        async validate(p, ctx, principal) {
          strictKeys(p, ['overtimeRequestId', 'workDate', 'reason'], 'invalid_payload')
          if (typeof p.overtimeRequestId !== 'string' || !UUID_RE.test(p.overtimeRequestId)) fail(400, 'invalid_payload')
          checkDate(p.workDate)
          const o = data.overtime.get(p.overtimeRequestId)
          if (!o || o.status !== 'pending') fail(422, 'request_not_pending')
          if (principal?.user?.role === 'staff' && o.requesterUserId !== principal.user.id) fail(422, 'request_not_pending') // staff: their own only
          if (p.workDate === o.workDate) fail(422, 'same_date')
          checkMonthlyCap(o.requesterUserId, p.workDate, o.hours, o.id)
        },
        // the request keeps waiting for its approval (the decision is still a person's); the cap is checked again on apply
        async apply(p) {
          const o = data.overtime.get(p.overtimeRequestId)
          if (!o || o.status !== 'pending') fail(422, 'request_not_pending')
          checkMonthlyCap(o.requesterUserId, p.workDate, o.hours, o.id)
          o.workDate = p.workDate
        },
      },
      overtime_cancel: {
        roles: MANAGERS,
        async validate(p) {
          strictKeys(p, ['overtimeRequestId'], 'invalid_payload')
          const o = data.overtime.get(String(p.overtimeRequestId))
          if (!o || o.status !== 'pending') fail(422, 'request_not_pending')
        },
        async apply(p) {
          const o = data.overtime.get(p.overtimeRequestId)
          if (!o || o.status !== 'pending') fail(422, 'request_not_pending')
          o.status = 'cancelled'
          for (const a of data.approvals.values()) if (a.subjectId === o.id && a.status === 'pending') a.status = 'cancelled'
        },
      },
    },

    /** The scheduled report: counts per section, scoped by role (staff: their own). */
    reports: {
      compute: async (viewer) => {
        const mine = [...data.overtime.values()].filter(visibleTo(viewer))
        const pending = mine.filter((o) => o.status === 'pending').length
        const upcoming = mine.filter((o) => o.status === 'approved' && o.workDate >= today() && o.workDate <= addDays(today(), 7)).length
        return { sections: { pending: { count: pending }, approved_upcoming: { count: upcoming } }, attention: pending }
      },
    },

    /** Names live only here, in the roster: a text that contains one is refused by long-term memory and by the index. */
    piiScan: async (text) => {
      const hay = String(text).normalize('NFKC').toLowerCase()
      const hit = [...data.users.values()].some((u) => u.displayName.length >= 2 && hay.includes(u.displayName.normalize('NFKC').toLowerCase()))
      return { kinds: hit ? ['staff_name'] : [] }
    },
  }

  // biz-ai-agent settings (@dsh-bridge/agent-settings): the approvals of uploaded documents and the knowledge.updated report go
  // first, everything else to this system's own hooks
  const agent = createAgentSettings({ dataDir: dataDir ?? mkdtempSync(join(tmpdir(), 'overtime-agent-')), env: agentEnv, fetch: agentFetch, now, log, vectorDb, modelRouter })
  hooks.approvals = agent.approvals(hooks.approvals)
  hooks.recipientsFor = agent.recipientsFor(hooks.recipientsFor)
  // answer feedback: when an employee says an answer was wrong, the AI proposes this record (reason, tools, sources — no free
  // text); administrators confirm or dismiss it on the settings screen's Evals page
  hooks.proposalKinds.overtime_answer_feedback = feedbackProposalKind({ roles: [...ROLES] })

  const bridge = await createBridgeApp({
    manifest, store, serviceToken, bffSecret, orgId, service: 'overtime-requests', version: '0.1.0', hooks, now, log,
    roles: { reportReaders: MANAGERS, reportRunners: ['admin'], proposalReviewers: MANAGERS, admins: ['admin'] },
  })
  const { kit, router } = bridge

  // ── the business web API (/api/*), on the kit's router and gate ─────────────────────────────────────────────────────
  // A read endpoint the AI may call is a manifest tool (kit.readToolPolicy); every write is people only.
  const HUMAN = { allow: ['user'] }
  const HUMAN_MANAGERS = { allow: ['user'], roles: MANAGERS }
  const ADMIN = { allow: ['user'], roles: ['admin'] }

  router.add('POST', '/api/auth/login', POLICY.PUBLIC, async ({ body }) => {
    const b = body ?? {}
    strictKeys(b, ['loginId', 'password'])
    if (typeof b.loginId !== 'string' || !b.loginId || b.loginId.length > 64 || typeof b.password !== 'string' || b.password.length > 200) fail(400, 'invalid_credentials')
    if (await store.countHits('login_failure', b.loginId, 10) >= LOGIN_FAILURES) fail(429, 'too_many_attempts')
    const u = [...data.users.values()].find((x) => x.loginId === b.loginId)
    const ok = await verifyPassword(b.password, u?.passwordHash ?? DUMMY_PASSWORD_HASH) // same work whether or not the id exists
    if (!u || !ok || !u.active) {
      await store.addHit('login_failure', b.loginId)
      fail(401, 'invalid_credentials')
    }
    const token = newToken('ots')
    const s = { sessionId: randomUUID(), userId: u.id, expiresAt: new Date(now().getTime() + SESSION_TTL_MS), revoked: false }
    data.sessions.set(sha256(token), s)
    return { status: 200, body: { ok: true, user: { id: u.id, role: u.role } }, headers: { 'set-cookie': sessionCookie(token, SESSION_TTL_MS / 1000) } }
  })

  // The sign-in page (the agent-settings plugin's look) for trying the example in a browser (the business system's own login).
  router.add('GET', '/login', POLICY.PUBLIC, async ({ req, res, query }) => {
    const page = signInPage({ lang: query.get('lang'), acceptLanguage: req.headers['accept-language'], cookie: req.headers.cookie, system: kit.manifest.system ?? {}, next: query.get('next') })
    res.writeHead(200, page.headers)
    res.end(page.html)
    return null
  })

  router.add('POST', '/api/auth/logout', HUMAN, async ({ principal }) => {
    for (const s of data.sessions.values()) if (s.sessionId === principal.sessionId) s.revoked = true
    await store.revokeTicketsBySession(principal.sessionId)
    return { status: 200, body: { ok: true }, headers: { 'set-cookie': sessionCookie('', 0) } }
  })

  router.add('GET', '/api/me', HUMAN, async ({ principal }) => {
    const u = data.users.get(principal.user.id)
    return { status: 200, body: { ok: true, user: { id: u.id, loginId: u.loginId, displayName: u.displayName, role: u.role } } }
  })

  router.add('GET', '/api/overtime-requests', kit.readToolPolicy('GET /api/overtime-requests', [...ROLES]), async ({ principal, query }) => {
    const status = query.get('status') ?? 'all'
    if (![...STATUSES, 'all'].includes(status)) fail(400, 'invalid_status')
    const list = [...data.overtime.values()].filter(visibleTo(principal.user)).filter((o) => status === 'all' || o.status === status)
    return { status: 200, body: { ok: true, overtimeRequests: list.map(overtimeJson) } }
  })

  router.add('GET', '/api/overtime-requests/unanswered', kit.readToolPolicy('GET /api/overtime-requests/unanswered', MANAGERS), async () => ({
    status: 200,
    body: { ok: true, overtimeRequests: unanswered().map((o) => ({ id: o.id, requesterUserId: o.requesterUserId, workDate: o.workDate, hours: o.hours, daysWaiting: daysSince(o.createdAt) })) },
  }))

  router.add('POST', '/api/overtime-requests', HUMAN, async ({ principal, body }) => ({ status: 201, body: { ok: true, ...(await requestOvertime(principal.user, body ?? {})) } }))

  router.add('POST', '/api/approvals/:approvalId/decision', HUMAN_MANAGERS, async ({ principal, params, body }) => {
    const b = body ?? {}
    strictKeys(b, ['action'])
    if (!['approve', 'reject'].includes(b.action)) fail(400, 'invalid_action')
    const a = data.approvals.get(params.approvalId)
    if (!a) fail(404, 'approval_not_found')
    if (!mayDecide(a, data.users.get(principal.user.id))) fail(403, 'role_not_permitted')
    const approval = await kit.tx(async (t) => {
      const out = await decide(t, a, { action: b.action, actor: principal.user, channel: 'web' })
      await t.revokeApprovalDeliveries({ approvalId: a.id }) // the chat cards of this approval stop working
      return out
    })
    return { status: 200, body: { ok: true, approval } }
  })

  router.add('POST', '/api/admin/users', ADMIN, async ({ body }) => {
    const b = body ?? {}
    strictKeys(b, ['loginId', 'password', 'role', 'displayName'])
    if (typeof b.loginId !== 'string' || !/^[A-Za-z0-9._-]{3,64}$/.test(b.loginId)) fail(400, 'invalid_login_id')
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200) fail(400, 'invalid_password')
    if (!ROLES.includes(b.role)) fail(400, 'invalid_role')
    if (typeof b.displayName !== 'string' || !b.displayName.trim() || b.displayName.length > 60) fail(400, 'invalid_display_name')
    if ([...data.users.values()].some((u) => u.loginId === b.loginId)) fail(409, 'login_id_taken')
    const u = await createUser(b)
    return { status: 201, body: { ok: true, user: { id: u.id, loginId: u.loginId, role: u.role, active: u.active } } }
  })

  router.add('PATCH', '/api/admin/users/:userId', ADMIN, async ({ principal, params, body }) => {
    const b = body ?? {}
    strictKeys(b, ['active'])
    if (typeof b.active !== 'boolean') fail(400, 'invalid_active')
    const u = data.users.get(params.userId)
    if (!u) fail(404, 'user_not_found')
    if (u.id === principal.user.id && b.active === false) fail(422, 'cannot_deactivate_self')
    u.active = b.active
    // deactivation ends the employee's sessions and delegations at once (the kit re-checks hooks.employees on every use)
    if (!u.active) {
      for (const s of data.sessions.values()) if (s.userId === u.id) s.revoked = true
      await store.revokeDelegationsByUser(u.id)
    }
    return { status: 200, body: { ok: true, user: employee(u) } }
  })

  router.add('POST', '/api/admin/unanswered-scan', HUMAN_MANAGERS, async ({ body }) => {
    const b = body ?? {}
    strictKeys(b, ['minDays'])
    const minDays = b.minDays ?? UNANSWERED_DAYS
    if (!Number.isInteger(minDays) || minDays < 0 || minDays > 30) fail(400, 'invalid_min_days')
    return { status: 200, body: { ok: true, created: await scanUnanswered(minDays) } }
  })

  // ── knowledge: the overtime policy, searched with the asker's own rights ───────────────────────────────────────────
  // Indexed at start (and again by rebuildKnowledge). Every chunk passes the same personal-data check as long-term memory
  // before it enters the index: bridgePiiScreen = POST /bridge/v1/pii-scan (protocol shapes + hooks.piiScan, names of the roster).
  // The AI reaches it only through a delegation, and only for the roles of the manifest tool on GET /bridge/v1/knowledge/search.
  const baseDocuments = await readKnowledgeDir(knowledgeDir)
  const screen = bridgePiiScreen({ hooks, ctx: () => kit.ctx() })
  const buildIndex = (documents, options = {}) => buildKnowledgeIndex(documents, {
    roles: kit.declaredRoles, routes: kit.manifest.web?.routes ?? null, screen, ...options,
  })
  // the DSH gateway (only with a DSH): /dsh/* for administrators, through the business system's own session; the IM webhooks
  // (publicPaths / publicPrefixes) reach DSH without one
  const gateway = dsh ? createDshGateway({
    target: dsh.target,
    mountPath: '/dsh',
    getSessionUser: async (req) => (await hooks.authenticate(req))?.user ?? null,
    isAllowed: (u) => u?.role === 'admin',
    launchToken: dsh.launchToken,
    ...(dsh.publicPaths ? { publicPaths: dsh.publicPaths } : {}),
    ...(dsh.publicPrefixes ? { publicPrefixes: dsh.publicPrefixes } : {}),
    logger: { info() {}, warn: (...m) => log('[dsh-gateway]', ...m), error: (...m) => log('[dsh-gateway]', ...m) },
  }) : null
  // the settings plugin builds the knowledge service (BM25F / RAG / knowledge graph, by its settings) and serves /agent-settings;
  // the synonyms are the same object evals/run.mjs uses
  await agent.register(bridge, {
    baseDocuments, buildIndex, webBase, knowledgeOptions: { synonyms: KNOWLEDGE_SYNONYMS, ...knowledgeOptions }, screen,
    gateway: gateway ? { rpcBase: '/dsh/api/dsh-im' } : null, signOut: '/api/auth/logout',
    evals: { knowledge: knowledgeEvals }, feedback: { kind: 'overtime_answer_feedback' }, numberCheck: true,
  })
  const knowledge = agent.knowledge
  registerKnowledge(bridge, knowledge)
  /** Rebuilds the index (documents added or changed; e.g. a document for one employee: visibility { users: [id] }). */
  async function rebuildKnowledge(extraDocuments = [], options = {}) {
    const index = await buildIndex([...baseDocuments, ...extraDocuments], options)
    await knowledge.setIndex(index)
    return index
  }

  // ── graph: the direct relations of one object, IDs and types only (GET /bridge/v1/graph/neighbors) ─────────────────────
  // The same rules as the screens: staff see their own requests and the approvals of their own requests; managers see all.
  // An object the asker may not see answers 404 like one that does not exist.
  const graphHooks = {
    canRead: async ({ entity, id }, asker) => {
      if (entity === 'overtime_request') {
        const o = data.overtime.get(id)
        return Boolean(o && visibleTo(asker)(o))
      }
      if (entity === 'approval') {
        const a = data.approvals.get(id)
        return Boolean(a && (MANAGERS.includes(asker.role) || a.requestedBy === asker.id))
      }
      return false
    },
    neighbors: async ({ entity, id }) => {
      if (entity === 'overtime_request') {
        const o = data.overtime.get(id)
        const a = [...data.approvals.values()].find((x) => x.subjectType === 'overtime_request' && x.subjectId === id)
        return [{ relation: 'requested_by', entity: 'employee', id: o.requesterUserId }, ...(a ? [{ relation: 'approval', entity: 'approval', id: a.id }] : [])]
      }
      const a = data.approvals.get(id)
      return [
        { relation: 'subject', entity: a.subjectType, id: a.subjectId },
        { relation: 'requested_by', entity: 'employee', id: a.requestedBy },
        { relation: 'required_role', entity: 'role', id: a.requiredRole },
        ...(a.decidedBy ? [{ relation: 'decided_by', entity: 'employee', id: a.decidedBy }] : []),
      ]
    },
  }
  registerGraph(bridge, graphHooks)

  // ── statistics the AI may ask for: counts and hours of overtime, computed here with the asker's own rights ─────────────
  // (GET /bridge/v1/aggregates/overtime-requests; the manifest tool overtime_request_stats). Staff count their own requests
  // only — the same rule as the list screen. The AI gets the numbers, never the rows to add up.
  registerAggregate(bridge, OVERTIME_STATS(() => data.overtime.values(), visibleTo))

  // The handbook screen the sources link to: the sections this employee may read, nothing else (404 for a document that does
  // not exist AND for one the employee may not read: the screen does not tell them apart). People only, like every screen.
  const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  router.add('GET', '/handbook/:docId', HUMAN, async ({ principal, params, res }) => {
    const asker = { id: principal.user.id, role: principal.user.role }
    const chunks = knowledge.index().chunks.filter((c) => c.documentId === params.docId && canSee(c.visibility, asker))
    if (!chunks.length) fail(404, 'not_found')
    const sections = []
    for (const c of chunks) {
      const last = sections.at(-1)
      if (last && last.key === `${c.heading}#${c.anchor}`) last.text.push(c.text)
      else sections.push({ key: `${c.heading}#${c.anchor}`, heading: c.heading, anchor: c.anchor, text: [c.text] })
    }
    const html = [
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
      `<title>${escape(chunks[0].title)}</title><h1>${escape(chunks[0].title)}</h1>`,
      ...sections.map((s) => `${s.heading ? `<h2${s.anchor ? ` id="${escape(s.anchor)}"` : ''}>${escape(s.heading)}</h2>` : ''}${s.text.map((t) => `<p>${escape(t)}</p>`).join('')}`),
    ].join('\n')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(html)
    return null
  }, { patterns: { docId: '[a-z0-9][a-z0-9-]{0,62}' } })

  // a browser without a session on a screen goes to /login (and back); the DSH gateway's paths; then the Bridge
  const handler = async (req, res) => {
    if (await redirectToSignIn(req, res, { authenticate: hooks.authenticate, paths: ['/agent-settings', '/me/sns', /^\/handbook\/[a-z0-9-]+$/] })) return
    if (gateway && await gateway.handleRequest(req, res)) return
    return bridge.handler(req, res)
  }
  return { ...bridge, handler, kit, router, store, data, createUser, requestOvertime, scanUnanswered, mayDecide, knowledge, rebuildKnowledge, agent, gateway }
}

/** A running instance (server.mjs, the tests). */
export async function startServer({ port = 0, host = '127.0.0.1', ...options }) {
  const app = await createOvertimeApp(options)
  const http = await listen(app.handler, { port, host })
  return { app, base: http.base, stop: http.stop }
}
