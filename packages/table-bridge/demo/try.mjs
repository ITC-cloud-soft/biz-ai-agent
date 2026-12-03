#!/usr/bin/env node
// The demo's helper for docs/QUICKSTART_DSH (terminal C): reads what `node packages/table-bridge/demo/run.mjs --keep` left in
// demo/.work/keep.json (its URL, service token and SQLite file — git-ignored, deleted on Ctrl+C), so nothing is copied by hand.
//
//   node packages/table-bridge/demo/try.mjs env [--ps]      the service token for DSH, as a line for bash eval / PowerShell Invoke-Expression
//   node packages/table-bridge/demo/try.mjs link <login>    a one-time link code for that demo person (alex, morgan, amy, sam)
//   node packages/table-bridge/demo/try.mjs add <login>     a new open request assigned to that person (what YOUR app would write)
//   node packages/table-bridge/demo/try.mjs pending <id>    request <id> waits for approval (the approvers get the card)
//
// Demo data only: fictional people, the demo password, a token that is new for every run.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

export const STATE_FILE = join(dirname(fileURLToPath(import.meta.url)), '.work', 'keep.json')
const PEOPLE = ['alex', 'morgan', 'amy', 'sam']
const USAGE = 'usage: try.mjs env [--ps] | link <alex|morgan|amy|sam> | add <alex|morgan|amy|sam> | pending <request id>'

export function readState(file = STATE_FILE) {
  if (!existsSync(file)) throw new Error('the demo is not running: start it first (terminal A): node packages/table-bridge/demo/run.mjs --keep')
  const s = JSON.parse(readFileSync(file, 'utf8'))
  if (!s?.base || !s?.serviceToken || !s?.file) throw new Error(`${file} is incomplete: start the demo again`)
  return s
}

const person = (who) => {
  if (!PEOPLE.includes(who)) throw new Error(`who? one of ${PEOPLE.join(', ')}`)
  return who
}

/** Runs one command; returns the lines to print. */
export async function run(argv, { state = readState(), fetch = globalThis.fetch } = {}) {
  const [cmd, arg] = argv
  if (cmd === 'env') {
    return argv.includes('--ps')
      ? [`$env:TABLE_BRIDGE_SERVICE_TOKEN = "${state.serviceToken}"`]
      : [`export TABLE_BRIDGE_SERVICE_TOKEN=${state.serviceToken}`]
  }
  if (cmd === 'link') {
    const who = person(arg)
    const login = await fetch(`${state.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ loginId: who, password: state.password }) })
    if (!login.ok) throw new Error(`could not sign in as ${who} (HTTP ${login.status})`)
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
    const r = await fetch(`${state.base}/bridge/v1/me/link-codes`, { method: 'POST', headers: { cookie } })
    const body = await r.json()
    if (!r.ok || !body.code) throw new Error(`no link code (HTTP ${r.status} ${body?.error ?? ''})`)
    return [`Link code for ${who}: ${body.code} (valid 10 minutes, once).`, `In your chat with the bot, send:  link ${body.code}`]
  }
  if (cmd === 'add') {
    const who = person(arg)
    const db = new DatabaseSync(state.file)
    try {
      db.exec('pragma busy_timeout = 5000')
      const r = db.prepare('insert into requests (title, status, assignee, requester, updated_at) values (?, ?, ?, ?, ?)').run('Try the chat', 'open', who, who === 'sam' ? 'amy' : 'sam', new Date().toISOString())
      return [`Request #${r.lastInsertRowid} added (open, assigned to ${who}). The notification arrives within about 10 seconds.`]
    } finally { db.close() }
  }
  if (cmd === 'pending') {
    const id = Number(arg)
    if (!Number.isInteger(id) || id < 1) throw new Error('which request? a number, e.g. pending 1')
    const db = new DatabaseSync(state.file)
    try {
      db.exec('pragma busy_timeout = 5000')
      const r = db.prepare('update requests set status = ?, updated_at = ? where id = ?').run('pending_approval', new Date().toISOString(), id)
      if (!r.changes) throw new Error(`no request #${id}`)
      return [`Request #${id} now waits for approval: the approvers (alex, morgan) get the card.`]
    } finally { db.close() }
  }
  throw new Error(USAGE)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    for (const line of await run(process.argv.slice(2))) console.log(line)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
