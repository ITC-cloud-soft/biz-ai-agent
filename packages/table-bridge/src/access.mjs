// A row rule ({ all } | { none } | { any: [[{ column, value | values | userRef }]] }, config.parseAccess) on one row.
// `ref` is the value that stands for the viewer in the table's people columns.
export function rowMatches(rule, row, ref) {
  if (!rule || rule.none || !row) return false
  if (rule.all) return true
  return rule.any.some((conj) => conj.every((c) => {
    const v = row[c.column]
    if (c.userRef) return ref !== null && ref !== undefined && v !== null && v !== undefined && String(v) === String(ref)
    if (c.values) return c.values.map(String).includes(String(v))
    return String(v) === String(c.value)
  }))
}
