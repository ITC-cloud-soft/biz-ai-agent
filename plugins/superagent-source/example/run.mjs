#!/usr/bin/env node
// Runnable example: `pnpm --filter @dsh-bridge/plugin-superagent-source example` (or `node example/run.mjs`).
// examples/purchase-requests wakes the `bridge` Source; a recording host stands in for dsh-superagent (see README.md).
import { runScenario } from './scenario.mjs'

const result = await runScenario({ say: (line) => console.log(line) })
const ok = result.triggers.length >= 1 && result.first === 'sent' && result.repeat === 'sent' && result.proposals.length === 1
console.log(ok ? '\nOK: event → Trigger → reply as a proposal a person reviews (dsh-superagent itself was not running: see README "What is verified")'
  : '\nFAILED: see the lines above')
process.exit(ok ? 0 : 1)
