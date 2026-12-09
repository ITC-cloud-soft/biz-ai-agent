# @dsh-bridge/plugin-grounding (bridge-grounding-guard)

The **number check** for an AI employee's answers: every figure the answer states must be in what the business system returned
(the tool results of this turn and the few turns before it) or in what the employee wrote. A figure that is in neither gets a note the employee can see.

It is the last, deterministic line behind the persona rules — a model that follows the rules never meets it.

- **Deterministic, no model.** It compares number tokens. It calls nothing, sends nothing anywhere, and keeps the texts it
  compares with in memory only (bounded; dropped after 30 minutes of silence).
- **Sources: the conversation's recent turns.** The tool results and the employee's own messages of the last 6 turns — a follow-up
  answered from the turn before is not a false alarm. The AI's own earlier answers are never a source: a figure it invented once
  does not become true by being repeated. Today's year, month and day are always accepted (the model is told the date).
- **Marks by default, does not block.** `mark` appends one line to the answer; `withhold` replaces the answer with a fixed
  sentence; `off` does nothing. The log line carries counts only — never the answer or the figures.

```text
You have 27 days of annual leave. [1]

Note: these figures are not in the data the system returned for this answer: 27. Please check them on the screen before you rely on them.
```

## What it catches, and what it does not

| Caught | Not caught |
|---|---|
| A figure the model changed (“20 days” became “27”) | A wrong sentence built from the right numbers — that is the evals' job (`@dsh-bridge/agent-evals`) |
| A total, average or count the model worked out itself | Whole numbers below `minNumber` (default 10): counts, list positions, “[1]” citations |
| A date, amount or ID that no tool returned | Words (“twenty”), and facts without a number |
| A figure in an answer that used no tool at all | Figures the employee wrote themselves (they are a source) |

So the rule for tools follows: **a figure the AI should state must come out of a tool** — a total as a field of the tool result,
not a list for the model to add up. The persona rules below tell the model the same thing.

## Install

List the package in the product profile's `package.json` (`dependencies` and `dsh.profile.bundles`, after
`@dsh-bridge/plugin-identity`); its bundle inserts the plugin. Settings go in the profile's `cordis.patch.yml`:

```yaml
- id: bridge-grounding-guard
  config:
    mode: mark            # mark (default) · withhold · off
    locale: en            # the language of the note: en | ja | zh
    minNumber: 10         # whole numbers below it are not checked
    withoutTools: check   # check (default): an answer of a turn without tool results is checked too · skip
```

With the settings plugin (`@dsh-bridge/agent-settings`), the administrator picks the mode on the Models page instead: pass
`numberCheck: true` to `agent.register(...)`, and the DSH overlay the page shows carries `bridge-grounding-guard` with that mode.
Making it weaker (withhold → mark → off) is a policy change: with the change gate on, another administrator approves it.

Add the figure rules to the AI employee's persona (next to `knowledgeRules`):

```js
import { groundingRules } from '@dsh-bridge/plugin-grounding'
groundingRules('en')   // 'ja' · 'zh'
```

## How it works inside DSH

- It listens to the session events of every conversation (`turn/start`, `user/message`, `tool/result`) and keeps, per
  conversation, the texts of the recent turns.
- It installs an answer filter of dsh-im (`ctx.dshIm.setAnswerFilter`), next to the citation guard and the link guard. Filters
  run in the order the plugins are loaded.
- A conversation whose events never reached the plugin is not checked: the answer goes out unchanged, without a note.

## API (for evals and tests)

```js
import { applyNumberCheck, checkNumbers, isMarked, todayFigures } from '@dsh-bridge/plugin-grounding'

checkNumbers('You have 27 days.', ['{"daysLeft": 20}'])
// → { ok: false, checked: ['27'], unconfirmed: ['27'] }
applyNumberCheck(answer, sources, { mode: 'mark', locale: 'en', allow: todayFigures() })
// → { text, verdict, action: 'none' | 'marked' | 'withheld' }
isMarked(text)   // true when a text carries the note (any language) or is the withheld sentence
```

How a figure is read: a run of digits with an optional decimal part that is not part of a Latin word or an identifier
(`v2`, `610F9794` are not figures; `15天`, `3月31日` are). Thousands separators are dropped (`1,200` = `1200`), full-width digits
count, links and `[n]` citations are ignored.

## Measured

On the pilot (`examples/leave-requests-knowledge`), on a real DSH: `node e2e/agent-evals.mjs --selftest` runs a mock model that
answers correctly (0 answers marked) and one that changes every figure (those answers are marked, and the eval cases fail too).
See `docs/STATUS.md` for the numbers with a real model.
