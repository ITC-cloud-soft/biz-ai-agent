// Moved to the framework (2026-12-09): @dsh-bridge/server-kit src/aggregates.mjs. This file re-exports it, so code that imports
// @dsh-bridge/aggregates/pure keeps working; new code imports from '@dsh-bridge/server-kit'.
export { AGGREGATE_NAME_RE, MAX_GROUPS, AggregateError, aggregateInputSchema, computeAggregate, defineAggregate, parseAggregateQuery } from '@dsh-bridge/server-kit'
