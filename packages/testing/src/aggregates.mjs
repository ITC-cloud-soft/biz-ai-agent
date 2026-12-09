// The consistency check of a statistics tool (server-kit registerAggregate): for every asker, the count the AI gets equals what
// that asker's own list shows — the same people, the same rows, no row counted that the list hides. Use it in the business
// system's tests with its people's web sessions AND their delegations (the AI's view).
//
//   const problems = await checkAggregateCounts({
//     call,                                                       (method, path, { headers }) → { status, body }
//     askers: { amy: amyHeaders, 'amy (AI)': amyDelegation, mgr: mgrHeaders },
//     aggregate: '/bridge/v1/aggregates/request-stats',
//     list: '/api/records?limit=200', items: (body) => body.records,
//     cases: [{}, { status: 'open' }],                            the filters, same names on both sides
//     groupBy: 'status', groupField: 'status',                    optional: the per-group counts too
//   })
//   assert.deepEqual(problems, [])
//
// A list with a page limit must cover every row of the test data (the check compares counts, not pages).

const withQuery = (path, params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString()
  return q ? `${path}${path.includes('?') ? '&' : '?'}${q}` : path
}

/** → a list of problems ([] = consistent). Each names the asker and the case, never row content. */
export async function checkAggregateCounts({ call, askers, aggregate, list, items, cases = [{}], measure = 'count', groupBy = null, groupField = groupBy }) {
  if (typeof call !== 'function' || typeof items !== 'function') throw new TypeError('checkAggregateCounts: call and items are required')
  const problems = []
  for (const [who, headers] of Object.entries(askers ?? {})) {
    for (const filters of cases) {
      const label = `${who} ${JSON.stringify(filters)}`
      const shown = await call('GET', withQuery(list, filters), { headers })
      if (shown.status !== 200) { problems.push(`${label}: the list answered ${shown.status}`); continue }
      const rows = items(shown.body) ?? []
      const total = await call('GET', withQuery(aggregate, { measure, ...filters }), { headers })
      if (total.status !== 200) { problems.push(`${label}: the aggregate answered ${total.status}`); continue }
      if (total.body.value !== rows.length) problems.push(`${label}: the aggregate says ${total.body.value}, the list shows ${rows.length}`)
      if (!groupBy) continue
      const grouped = await call('GET', withQuery(aggregate, { measure, groupBy, ...filters }), { headers })
      if (grouped.status !== 200) { problems.push(`${label} by ${groupBy}: the aggregate answered ${grouped.status}`); continue }
      const want = new Map()
      for (const r of rows) want.set(String(r?.[groupField] ?? ''), (want.get(String(r?.[groupField] ?? '')) ?? 0) + 1)
      const got = new Map((grouped.body.groups ?? []).map((g) => [String(g.key ?? ''), g.value]))
      for (const k of new Set([...want.keys(), ...got.keys()])) {
        if ((want.get(k) ?? 0) !== (got.get(k) ?? 0)) problems.push(`${label} by ${groupBy}=${k}: the aggregate says ${got.get(k) ?? 0}, the list shows ${want.get(k) ?? 0}`)
      }
    }
  }
  return problems
}
