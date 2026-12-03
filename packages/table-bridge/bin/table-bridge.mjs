#!/usr/bin/env node
// table-bridge — serve one table as a Bridge v1 business system.
//
//   table-bridge [--config table-bridge.yaml]                start (HTTP + the poller)
//   table-bridge check [--config …]                          check the configuration and the generated manifest
//   table-bridge manifest [--config …]                       print the generated manifest (JSON)
//   table-bridge user add --login <id> --role <admin|manager|staff> [--name <display name>] [--ref <value in the table>]
//                                                            the password comes from TABLE_BRIDGE_USER_PASSWORD (never an argument)
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { validateManifest } from '@dsh-bridge/protocol'
import { buildManifest, ConfigError, createTableBridge, loadConfig, startTableBridge } from '../src/index.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: 'string', short: 'c', default: 'table-bridge.yaml' },
    login: { type: 'string' }, role: { type: 'string' }, name: { type: 'string' }, ref: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
})
const [command = 'start', sub] = positionals
const configFile = resolve(values.config)

if (values.help) {
  console.log('table-bridge [start|check|manifest|user add] [--config table-bridge.yaml]  (see the README)')
  process.exit(0)
}

try {
  if (command === 'check' || command === 'manifest') {
    const config = loadConfig({ file: configFile })
    const manifest = buildManifest(config)
    if (command === 'manifest') { console.log(JSON.stringify(manifest, null, 2)); process.exit(0) }
    const v = validateManifest(manifest)
    for (const w of v.warnings) console.log(`warning ${w.path}: ${w.message}`)
    if (!v.valid) { for (const e of v.errors) console.error(`error ${e.path}: ${e.message}`); process.exit(1) }
    console.log(`ok: ${config.table.source === 'bitable' ? 'Bitable' : config.table.name} → ${Object.keys(manifest.events).length} event types, ${manifest.tools.length} AI tools, approval ${config.approval ? `on ${config.approval.status}` : 'off'}`)
  } else if (command === 'user' && sub === 'add') {
    const password = process.env.TABLE_BRIDGE_USER_PASSWORD
    if (!values.login || !values.role || !password || password.length < 8) {
      console.error('table-bridge user add --login <id> --role <admin|manager|staff> [--name …] [--ref …]  with TABLE_BRIDGE_USER_PASSWORD (8+ characters) set')
      process.exit(2)
    }
    const app = await createTableBridge({ configFile })
    if (await app.users.byLogin(values.login)) { console.error(`${values.login} exists already`); await app.stop(); process.exit(1) }
    const u = await app.createUser({ loginId: values.login, password, role: values.role, displayName: values.name ?? values.login, ref: values.ref ?? values.login })
    console.log(`added ${u.loginId} (${u.role}), stands for "${u.ref}" in the table`)
    await app.stop()
  } else if (command === 'start') {
    const server = await startTableBridge({ configFile, log: console.log })
    const { config } = server.app
    console.log(`table-bridge: ${config.table.source === 'bitable' ? 'a Bitable' : `table ${config.table.name}`} served as "${config.system.name}" on ${server.base} (Bridge v1 at /bridge/v1, polling every ${config.poll.intervalMs} ms)`)
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await server.stop(); process.exit(0) })
  } else {
    console.error(`unknown command "${positionals.join(' ')}" (start, check, manifest, user add)`)
    process.exit(2)
  }
} catch (error) {
  if (error instanceof ConfigError) { console.error(error.message); process.exit(1) }
  throw error
}
