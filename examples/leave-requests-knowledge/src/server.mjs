#!/usr/bin/env node
// Starts leave-requests with fictional seed data (memory store: everything is gone after a restart).
//
//   LEAVE_PORT (19750) · LEAVE_HOST (127.0.0.1) · LEAVE_SERVICE_TOKEN / LEAVE_BFF_SECRET (dev values unless NODE_ENV=production)
//   LEAVE_SEED_PASSWORD (dev default: leave-dev) — the password of the five fictional employees
//   LEAVE_WEB_URL (default http://<host>:<port>) — the business web's URL in knowledge sources
//   LEAVE_DATA_DIR (default <example>/.data, git-ignored) — the settings plugin's data (settings, uploaded documents, vectors file,
//     knowledge graph); the employees and leave requests stay in memory
//   DSH_URL (e.g. http://127.0.0.1:3280) — a running DSH: the DSH gateway is mounted at /dsh (administrators only) and the settings
//     screen's SNS page manages the organisation's IM bots. The DSH launch token comes from DSH_LAUNCH_LOG (a file with DSH's own
//     output, the last `dsh web: …?token=…` line wins — read on every call, so a DSH restart needs nothing) or DSH_LAUNCH_TOKEN
//   AGENT_VECTOR_DB_URL / AGENT_SETTINGS_KEY / model key variables — read by the settings plugin. In development they may sit in
//     <example>/.env.local (git-ignored; loaded only when NODE_ENV is not production)
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { addDays, todayIn } from '@dsh-bridge/server-kit'
import { fromEnv, fromFile } from '@dsh-bridge/gateway'
import { startServer } from './app.mjs'

const env = process.env
const production = env.NODE_ENV === 'production'
const localEnv = fileURLToPath(new URL('../.env.local', import.meta.url))
if (!production && existsSync(localEnv)) process.loadEnvFile(localEnv)
const secret = (name, dev) => {
  if (env[name]) return env[name]
  if (production) throw new Error(`${name} is required with NODE_ENV=production`)
  return dev
}
const serviceToken = secret('LEAVE_SERVICE_TOKEN', 'leave-dev-service-token-000000000000')
const bffSecret = secret('LEAVE_BFF_SECRET', 'leave-dev-bff-secret-0000000000000000')
const seedPassword = env.LEAVE_SEED_PASSWORD || (production ? randomBytes(18).toString('base64url') : 'leave-dev')

const port = Number(env.LEAVE_PORT || 19750)
const host = env.LEAVE_HOST || '127.0.0.1'
const webBase = env.LEAVE_WEB_URL || `http://${host}:${port}`
const dataDir = env.LEAVE_DATA_DIR || fileURLToPath(new URL('../.data/', import.meta.url))
const dsh = env.DSH_URL ? { target: env.DSH_URL, launchToken: env.DSH_LAUNCH_LOG ? fromFile(env.DSH_LAUNCH_LOG) : fromEnv('DSH_LAUNCH_TOKEN') } : null
const server = await startServer({ port, host, webBase, serviceToken, bffSecret, dataDir, dsh, log: console.log })
const { app } = server

// fictional employees and one request that has already waited 3 days (the first unanswered-scan reports it)
const users = {}
for (const [loginId, role, displayName] of [['admin', 'admin', 'Avery Admin'], ['admin2', 'admin', 'Alex Admin'], ['manager', 'manager', 'Morgan Manager'], ['staff1', 'staff', 'Sam Staff'], ['staff2', 'staff', 'Riley Staff']]) {
  users[loginId] = await app.createUser({ loginId, password: seedPassword, role, displayName })
}
const today = todayIn('UTC')
const { leaveRequest } = await app.requestLeave(users.staff1, { startsOn: addDays(today, 10), endsOn: addDays(today, 12) })
app.data.leave.get(leaveRequest.id).createdAt = new Date(Date.now() - 3 * 86_400_000)

console.log(`leave-requests on ${server.base} (settings: ${server.base}/agent-settings, data ${dataDir}) — employees admin / admin2 / manager / staff1 / staff2${env.LEAVE_SEED_PASSWORD || production ? '' : ' (password leave-dev)'}${dsh ? `; DSH ${dsh.target} at /dsh` : ''}`)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await server.stop(); process.exit(0) })
