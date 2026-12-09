// manifest-proposals.js — propose tools generated from the business manifest (bridge-tools option generateProposals: true).
//
// A manifest tool with `access: propose` and `http: POST /bridge/v1/proposals` becomes a propose tool (defineProposeTool) without a
// hand-written module:
//   - the proposal kind: proposalKinds[<tool name>] (bridge-tools config), else the naming rule <ns>_propose_<x> → kind <ns>_<x>
//     (table-bridge: request_propose_status → request_status; leave-requests: leave_propose_new_dates → leave_new_dates)
//   - the arguments: the tool's `input` schema (or a #/schemas/<name> $ref). Flat objects only: string (maxLength, enum, format: date,
//     pattern), integer / number (minimum, maximum, enum), boolean. Anything else (nested objects, arrays) is not generated — write a
//     tool module for it (plugins/tools/src/examples/equipment-inspection.js).
// The business system still checks every proposal (its proposalKinds validate) and a person accepts it; this only shapes the call.
import { args, defineProposeTool, PROPOSALS_PATH } from './propose.js'
import { manifestToolText } from '@dsh-bridge/dsh-core'

const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/
const KIND_RE = /^[a-z][a-z0-9_.-]{1,63}$/
const STRING_MAX = 500

/** The proposal kind of a manifest propose tool, or null: kinds[name] first, else <ns>_propose_<x> → <ns>_<x>. */
export function proposalKindOf(name, namespace, kinds = null) {
  const own = kinds && typeof kinds === 'object' ? kinds[name] : undefined
  if (typeof own === 'string' && own) return KIND_RE.test(own) ? own : null
  const prefix = `${namespace}_propose_`
  if (!namespace || !String(name).startsWith(prefix) || String(name).length === prefix.length) return null
  const kind = `${namespace}_${String(name).slice(prefix.length)}`
  return KIND_RE.test(kind) ? kind : null
}

function inputSchemaOf(manifest, input) {
  if (!input || typeof input !== 'object') return null
  if (typeof input.$ref === 'string') {
    const m = /^#\/schemas\/([A-Za-z0-9_]+)$/.exec(input.$ref)
    const schema = m ? manifest?.schemas?.[m[1]] : null
    return schema && typeof schema === 'object' ? structuredClone(schema) : null
  }
  return structuredClone(input)
}

/** Why a property cannot be generated, or null. */
function unsupported(prop) {
  if (!prop || typeof prop !== 'object') return 'no schema'
  if (Array.isArray(prop.enum)) return prop.enum.length && prop.enum.every((v) => ['string', 'number'].includes(typeof v)) ? null : 'enum of strings / numbers only'
  if (['string', 'integer', 'number', 'boolean'].includes(prop.type)) return null
  return `type ${JSON.stringify(prop.type ?? null)}`
}

/** One argument checked against its property schema (the error says which tool and field). */
function checkValue(tool, field, value, prop, required) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new Error(`${tool}: "${field}" is required`)
    return undefined
  }
  if (Array.isArray(prop.enum)) {
    if (!prop.enum.includes(value)) throw new Error(`${tool}: "${field}" must be one of ${prop.enum.map((v) => JSON.stringify(v)).join(', ')}`)
    return value
  }
  if (prop.type === 'string') {
    if (prop.format === 'date') return args.date(tool, field, value, { required })
    let pattern
    try { pattern = typeof prop.pattern === 'string' ? new RegExp(prop.pattern, 'u') : undefined } catch { pattern = undefined }
    const max = Number.isInteger(prop.maxLength) && prop.maxLength > 0 ? Math.min(prop.maxLength, 4000) : STRING_MAX
    return args.string(tool, field, value, { required, max, pattern })
  }
  if (prop.type === 'integer' || prop.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (prop.type === 'integer' && !Number.isInteger(value))) throw new Error(`${tool}: "${field}" must be ${prop.type === 'integer' ? 'an integer' : 'a number'}`)
    if (typeof prop.minimum === 'number' && value < prop.minimum) throw new Error(`${tool}: "${field}" must be at least ${prop.minimum}`)
    if (typeof prop.maximum === 'number' && value > prop.maximum) throw new Error(`${tool}: "${field}" must be at most ${prop.maximum}`)
    return value
  }
  if (typeof value !== 'boolean') throw new Error(`${tool}: "${field}" must be true or false`)
  return value
}

/**
 * The propose tools of an application's manifest.
 * @param {object} app                 a registry application (manifest(), namespace, name)
 * @param {object} o
 * @param {Function} o.requestJson     createToolRequester's requestJson (the application's API, the delegation of the call)
 * @param {Set<string>} [o.skip]       names already registered (a hand-written tool wins)
 * @param {object} [o.kinds]           { <tool name>: <proposal kind> } (bridge-tools proposalKinds)
 * @returns {{ tools: Array, skipped: Array<{ name, reason }> }}
 */
export function manifestProposeTools(app, { requestJson, skip = new Set(), kinds = null } = {}) {
  const manifest = app?.manifest?.()
  const out = { tools: [], skipped: [] }
  if (!manifest || !Array.isArray(manifest.tools)) return out
  for (const entry of manifest.tools) {
    if (entry?.access !== 'propose') continue
    const name = String(entry.name ?? '')
    const skipWith = (reason) => out.skipped.push({ name, reason })
    if (skip.has(name)) { skipWith('already registered'); continue }
    if (!TOOL_NAME_RE.test(name) || !app.namespace || !name.startsWith(`${app.namespace}_`)) { skipWith(`outside namespace ${app.namespace}_`); continue }
    if (!new RegExp(`^POST\\s+${PROPOSALS_PATH.replace(/\//g, '\\/')}$`).test(String(entry.http ?? ''))) { skipWith(`only POST ${PROPOSALS_PATH} is generated`); continue }
    const kind = proposalKindOf(name, app.namespace, kinds)
    if (!kind) { skipWith(`no proposal kind: name it ${app.namespace}_propose_<x> or set proposalKinds.${name}`); continue }
    const schema = inputSchemaOf(manifest, entry.input) ?? { type: 'object', properties: {} }
    if (schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object') { skipWith('input must be an object schema'); continue }
    const bad = Object.entries(schema.properties).map(([k, p]) => [k, unsupported(p)]).filter(([, why]) => why)
    if (bad.length) { skipWith(`unsupported argument(s) ${bad.map(([k, why]) => `${k} (${why})`).join(', ')}: write a tool module`); continue }
    const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : [])
    const properties = schema.properties
    out.tools.push(defineProposeTool({
      name,
      kind,
      description: `${manifestToolText(entry, name)} (${app.name}; generated from the business manifest)`,
      parameters: { type: 'object', properties, required: [...required] },
      validate(input, tool) {
        const payload = {}
        for (const [field, prop] of Object.entries(properties)) {
          const value = checkValue(tool, field, input[field], prop, required.has(field))
          if (value !== undefined) payload[field] = value
        }
        return payload
      },
    }, { requestJson }))
  }
  return out
}
