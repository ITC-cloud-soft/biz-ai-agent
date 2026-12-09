#!/usr/bin/env node
// Starts overtime-requests with fictional seed data (memory store: everything is gone after a restart).
//
//   OVERTIME_PORT (19780) · OVERTIME_HOST (127.0.0.1) · OVERTIME_SERVICE_TOKEN / OVERTIME_BFF_SECRET (dev values unless NODE_ENV=production)
//   OVERTIME_SEED_PASSWORD (dev default: overtime-dev) — the password of the five fictional employees
//   OVERTIME_WEB_URL (default http://<host>:<port>) — the business web's URL in knowledge sources
//   OVERTIME_DATA_DIR (default <example>/.data, git-ignored) — the settings plugin's data (settings, uploaded documents, vectors
//     file, knowledge graph); the employees and overtime requests stay in memory
//   The DSH gateway (packages/gateway/README.md, read by gatewayOptionsFromEnv): with none of DSH_URL / DSH_LAUNCH_LOG /
//     DSH_SUPERVISE=1 / DSH_LAUNCH_TOKEN set the app starts without /dsh. With DSH_URL (e.g. http://127.0.0.1:3280) and the launch
//     token (DSH_LAUNCH_LOG = a file with DSH's own output, or DSH_LAUNCH_TOKEN) the gateway is mounted at /dsh (administrators
//     only) and the settings screen's SNS page manages the organisation's IM bots. DSH_PUBLIC_HOOK_PATHS: the IM webhooks
//     (e.g. /dsh-hooks/line,/dsh-hooks/teams) that reach DSH without a session.
//   AGENT_VECTOR_DB_URL / AGENT_SETTINGS_KEY / AGENT_MODEL_GATEWAY_TOKEN / model key variables — read by the settings plugin. In
//     development they may sit in <example>/.env.local (git-ignored; loaded only when NODE_ENV is not production)
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { addDays, todayIn } from '@dsh-bridge/server-kit'
import { dshFromEnv, startServer } from './app.mjs'

const env = process.env
const production = env.NODE_ENV === 'production'
const localEnv = fileURLToPath(new URL('../.env.local', import.meta.url))
if (!production && existsSync(localEnv)) process.loadEnvFile(localEnv)
const secret = (name, dev) => {
  if (env[name]) return env[name]
  if (production) throw new Error(`${name} is required with NODE_ENV=production`)
  return dev
}
const serviceToken = secret('OVERTIME_SERVICE_TOKEN', 'overtime-dev-service-token-0000000000')
const bffSecret = secret('OVERTIME_BFF_SECRET', 'overtime-dev-bff-secret-00000000000000')
const seedPassword = env.OVERTIME_SEED_PASSWORD || (production ? randomBytes(18).toString('base64url') : 'overtime-dev')

const port = Number(env.OVERTIME_PORT || 19780)
const host = env.OVERTIME_HOST || '127.0.0.1'
const webBase = env.OVERTIME_WEB_URL || `http://${host}:${port}`
const dataDir = env.OVERTIME_DATA_DIR || fileURLToPath(new URL('../.data/', import.meta.url))
const dsh = dshFromEnv(env)
const server = await startServer({ port, host, webBase, serviceToken, bffSecret, dataDir, dsh, log: console.log })
const { app } = server

// fictional employees, a few requests, and one that has already waited 3 days (the first unanswered-scan reports it)
const users = {}
for (const [loginId, role, displayName] of [['admin', 'admin', 'Avery Admin'], ['admin2', 'admin', 'Alex Admin'], ['manager', 'manager', 'Morgan Manager'], ['staff1', 'staff', 'Sam Staff'], ['staff2', 'staff', 'Riley Staff']]) {
  users[loginId] = await app.createUser({ loginId, password: seedPassword, role, displayName })
}
const today = todayIn('UTC')
await app.requestOvertime(users.staff1, { workDate: addDays(today, 2), hours: 2, category: 'deadline' })
await app.requestOvertime(users.staff2, { workDate: addDays(today, 3), hours: 1.5, category: 'customer' })
const { overtimeRequest } = await app.requestOvertime(users.staff1, { workDate: addDays(today, 5), hours: 3, category: 'incident' })
app.data.overtime.get(overtimeRequest.id).createdAt = new Date(Date.now() - 3 * 86_400_000)

console.log(`overtime-requests on ${server.base} (settings: ${server.base}/agent-settings, data ${dataDir}) — employees admin / admin2 / manager / staff1 / staff2${env.OVERTIME_SEED_PASSWORD || production ? '' : ' (password overtime-dev)'}${dsh ? `; DSH ${dsh.target} at /dsh` : ''}`)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await server.stop(); process.exit(0) })
