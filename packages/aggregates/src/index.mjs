// @dsh-bridge/aggregates — declared aggregate tools on server-kit's router (see README.md).
//
//   const leaveStats = defineAggregate({ name: 'leave-requests', rows: (asker) => visibleRows(asker), measures, dimensions, filters })
//   registerAggregate(bridge, leaveStats)        GET /bridge/v1/aggregates/leave-requests (the manifest declares the read tool)
//
// People (the web) and the AI (a delegation, for the roles of the manifest tool) get the same numbers for the same asker: rows()
// is called with the asker, every time. The route never returns a row — only measures, group keys and counts.
import { fail } from '@dsh-bridge/server-kit'
import { AggregateError, computeAggregate, defineAggregate, parseAggregateQuery } from './aggregate.mjs'

export const AGGREGATES_PATH = '/bridge/v1/aggregates'
export const aggregateEndpoint = (name) => `GET ${AGGREGATES_PATH}/${name}`

/**
 * registerAggregate(bridge, def) — bridge = the result of createBridgeApp ({ router, kit }); def = defineAggregate(...) or its input.
 * @returns {{ path: string, endpoint: string, delegatedRoles: string[] }}
 */
export function registerAggregate(bridge, declaration) {
  const { router, kit } = bridge ?? {}
  if (!router || !kit) throw new TypeError('registerAggregate: pass the result of createBridgeApp ({ router, kit })')
  const def = defineAggregate(declaration)
  const path = `${AGGREGATES_PATH}/${def.name}`
  const endpoint = aggregateEndpoint(def.name)
  const delegatedRoles = kit.allowlist[endpoint] ?? []
  if (!delegatedRoles.length) kit.log?.(`[aggregates] the manifest declares no read tool "${endpoint}": the AI (delegations) cannot use ${def.name}`)
  router.add('GET', path, kit.readToolPolicy(endpoint, [...kit.declaredRoles]), async ({ principal, query }) => {
    let q
    try { q = parseAggregateQuery(def, query) } catch (error) {
      if (error instanceof AggregateError) fail(400, error.code, error.message)
      throw error
    }
    const asker = { id: String(principal.user.id), role: principal.user.role }
    const rows = await def.rows(asker, kit.ctx())
    return { status: 200, body: { ok: true, ...computeAggregate(def, rows, q, { now: kit.now?.() ?? new Date() }) } }
  })
  return { path, endpoint, delegatedRoles: [...delegatedRoles] }
}

export { AGGREGATE_NAME_RE, MAX_GROUPS, AggregateError, aggregateInputSchema, computeAggregate, defineAggregate, parseAggregateQuery } from './aggregate.mjs'
