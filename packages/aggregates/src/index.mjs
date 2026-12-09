// @dsh-bridge/aggregates — moved to the framework (2026-12-09): declared aggregates are part of @dsh-bridge/server-kit now
// (defineAggregate, registerAggregate, GET /bridge/v1/aggregates/<name>). This package re-exports them for code written before;
// new code imports from '@dsh-bridge/server-kit', and checks the numbers with @dsh-bridge/testing checkAggregateCounts.
export {
  AGGREGATES_PATH, AGGREGATE_NAME_RE, MAX_GROUPS, AggregateError, aggregateEndpoint, aggregateInputSchema, computeAggregate, defineAggregate,
  parseAggregateQuery, registerAggregate,
} from '@dsh-bridge/server-kit'
