// Declared aggregates (pure): the declaration, the tool's arguments, the numbers. No server. (The route: table-bridge's tests.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AggregateError, aggregateInputSchema, computeAggregate, defineAggregate, parseAggregateQuery } from '../src/aggregates.mjs'

const ROWS = [
  { id: 1, status: 'approved', startsOn: '2026-01-05', days: 3 },
  { id: 2, status: 'approved', startsOn: '2026-01-20', days: 2 },
  { id: 3, status: 'pending', startsOn: '2026-02-02', days: 1 },
  { id: 4, status: 'rejected', startsOn: '2026-03-10', days: 5 },
  { id: 5, status: 'approved', startsOn: '2027-01-04', days: 4 },
]
const DEF = defineAggregate({
  name: 'leave-requests',
  rows: async () => ROWS,
  measures: { count: { kind: 'count' }, days: { kind: 'sum', field: 'days', unit: 'days' }, average_days: { kind: 'avg', field: 'days', unit: 'days' }, longest: { kind: 'max', field: (r) => r.days } },
  dimensions: { status: { field: 'status' }, month: { field: 'startsOn', bucket: 'month' }, year: { field: 'startsOn', bucket: 'year' } },
  filters: { status: { field: 'status', values: ['pending', 'approved', 'rejected'] }, from: { field: 'startsOn', op: 'gte', type: 'date' }, to: { field: 'startsOn', op: 'lte', type: 'date' } },
})
const NOW = new Date('2026-12-09T00:00:00Z')
const run = (query) => computeAggregate(DEF, ROWS, parseAggregateQuery(DEF, new URLSearchParams(query)), { now: NOW })

test('the numbers: count, sum, average, max; filters; groups by a field or a month / year; the time it was computed', () => {
  assert.deepEqual(run('measure=count'), { aggregate: 'leave-requests', measure: 'count', kind: 'count', groupBy: null, filters: {}, rows: 5, asOf: NOW.toISOString(), value: 5 })
  assert.equal(run('measure=days').value, 15)
  assert.equal(run('measure=days').unit, 'days')
  assert.equal(run('measure=average_days').value, 3)
  assert.equal(run('measure=longest').value, 5)
  assert.equal(run('measure=days&status=approved').value, 9)
  assert.equal(run('measure=days&from=2026-01-01&to=2026-12-31').value, 11, 'a year: the dates inclusive')
  assert.deepEqual(run('measure=days&groupBy=status').groups, [{ key: 'approved', value: 9, rows: 3 }, { key: 'pending', value: 1, rows: 1 }, { key: 'rejected', value: 5, rows: 1 }])
  assert.deepEqual(run('measure=count&groupBy=month&to=2026-12-31').groups.map((g) => [g.key, g.value]), [['2026-01', 2], ['2026-02', 1], ['2026-03', 1]])
  assert.deepEqual(run('measure=days&groupBy=year').groups.map((g) => [g.key, g.value]), [['2026', 11], ['2027', 4]])
  assert.equal(run('measure=average_days&status=pending&from=2027-01-01').value, null, 'no rows: no average (not 0)')
  assert.equal(run('measure=days&status=pending&from=2027-01-01').value, 0)
  assert.equal(computeAggregate(DEF, [{ days: 1.005 }, { days: 2.001 }], { measure: 'days' }).value, 3.01, 'two decimals')
  assert.equal(run('').measure, 'count', 'the first measure by default')
})

test('the query: only declared measures, dimensions and filter values; anything else is refused with its own code', () => {
  const code = (q) => { try { parseAggregateQuery(DEF, new URLSearchParams(q)); return null } catch (e) { assert.ok(e instanceof AggregateError); return e.code } }
  assert.equal(code('measure=salary'), 'invalid_measure')
  assert.equal(code('measure=count&groupBy=requesterUserId'), 'invalid_group_by', 'no cut that is not declared (e.g. per person)')
  assert.equal(code('measure=count&status=cancelled'), 'invalid_status')
  assert.equal(code('measure=count&from=2026-13-45'), 'invalid_from')
  assert.equal(code('measure=count&from=yesterday'), 'invalid_from')
  assert.equal(code('measure=count&sql=select'), 'unknown_parameter')
  assert.equal(code('measure=count&status=approved&groupBy=month'), null)
})

test('the manifest tool input: the declared names exactly', () => {
  assert.deepEqual(aggregateInputSchema(DEF), {
    type: 'object', additionalProperties: false, required: ['measure'],
    properties: {
      measure: { enum: ['count', 'days', 'average_days', 'longest'] }, groupBy: { enum: ['status', 'month', 'year'] },
      status: { enum: ['pending', 'approved', 'rejected'] }, from: { type: 'string', format: 'date' }, to: { type: 'string', format: 'date' },
    },
  })
})

test('a declaration mistake fails at start', () => {
  const base = { name: 'x', rows: () => [], measures: { count: { kind: 'count' } } }
  for (const bad of [null, { ...base, name: 'Bad Name' }, { ...base, rows: [] }, { ...base, measures: {} }, { ...base, measures: { total: { kind: 'sum' } } }, { ...base, measures: { m: { kind: 'median', field: 'x' } } },
    { ...base, dimensions: { month: { field: 'd', bucket: 'week' } } }, { ...base, filters: { measure: { field: 'x', values: ['a'] } } }, { ...base, filters: { from: { field: 'd', op: 'after', type: 'date' } } }]) {
    assert.throws(() => defineAggregate(bad), TypeError)
  }
})
