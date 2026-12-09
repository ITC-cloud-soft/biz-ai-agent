# @dsh-bridge/aggregates

> **Moved to the framework (2026-12-09).** Declared aggregates are part of `@dsh-bridge/server-kit` now (`defineAggregate`,
> `registerAggregate`; table-bridge generates a count tool from them), and `@dsh-bridge/testing/aggregates` has
> `checkAggregateCounts` for the per-person check. This package only re-exports server-kit for code written before; import from
> `@dsh-bridge/server-kit` in new code. The description below still holds.

Declared aggregate tools for a Bridge v1 business system: **counts, totals and averages computed by the system, under the asker's
own rights**, so the AI employee never adds up rows itself.

```js
import { registerAggregate } from '@dsh-bridge/aggregates'

registerAggregate(bridge, {
  name: 'leave-requests',                                    // GET /bridge/v1/aggregates/leave-requests
  rows: (asker) => allRequests().filter(visibleTo(asker)),   // the rows the LIST SCREEN shows this asker — nothing else
  measures:   { count: { kind: 'count' }, days: { kind: 'sum', field: 'days', unit: 'days' }, average_days: { kind: 'avg', field: 'days', unit: 'days' } },
  dimensions: { status: { field: 'status' }, month: { field: 'startsOn', bucket: 'month' } },
  filters:    { status: { field: 'status', values: ['pending', 'approved'] }, from: { field: 'startsOn', op: 'gte', type: 'date' } },
})
```

The manifest declares the read tool, with exactly the arguments the declaration accepts (`aggregateInputSchema(def)`; a test keeps
the two equal):

```yaml
tools:
  - name: leave_request_stats
    description: Counts and totals of leave requests the employee may see (staff, their own) … Never add up rows yourself.
    http: GET /bridge/v1/aggregates/leave-requests
    access: read
    roles: [admin, manager, staff]
    pii: none
    input: { type: object, additionalProperties: false, required: [measure], properties: { measure: { enum: [count, days, average_days] }, … } }
```

## What it answers

`{ ok, aggregate, measure, kind, unit, groupBy, filters, rows, asOf, value }` or, with `groupBy`, `groups: [{ key, value, rows }]`
(sorted by key, at most 100). Never a row, never an ID.

- Measures: `count`, `sum`, `avg`, `min`, `max` (of a field or a function of the row); sums and averages to two decimals; the
  average of no rows is `null`, not 0.
- Dimensions: a field, or a date field by `day` / `month` / `year`.
- Filters: a fixed list of values, or a date / number bound (`gte`, `lte`).
- Anything else — another measure, a cut per person, an unknown parameter — is refused (`invalid_measure`, `invalid_group_by`,
  `invalid_<filter>`, `unknown_parameter`). That is the point: the system decides which numbers exist.

## Why declared, not free SQL

A model that writes its own queries decides itself which rows it counts. Here the business system does: `rows(asker)` is the same
rule as its list screen, so a staff member's "how many days in total" counts their own requests, on the web and through the AI
alike. The pilot's test compares the numbers with the list screen for every person. Together with the number check
(`@dsh-bridge/plugin-grounding`), every figure the AI states about totals then comes from a tool result.

Rows are computed in memory from `rows(asker)`. For large tables, compute in the database inside `rows` (or pass pre-aggregated
rows), still with the screen's rule.
