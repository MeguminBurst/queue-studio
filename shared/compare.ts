import { columns, requireThat, type Cell, type Row } from './model.ts'

export interface Delta {
  key: Cell
  kind: 'added' | 'removed' | 'changed'
  fields: string[]
  before: Row | null
  after: Row | null
}
export interface Comparison {
  before: number
  after: number
  added: number
  removed: number
  changed: number
  unchanged: number
  keys: string[]
  samples: Delta[]
}
function canIndex(rows: Row[], key: string) {
  if (!rows.length) return false
  const seen = new Set<Cell>()
  for (const row of rows) {
    if (!Object.hasOwn(row, key) || row[key] === null || row[key] === '' || seen.has(row[key])) return false
    seen.add(row[key])
  }
  return true
}

// Position matching is explicit. A user-selected key must be non-empty and
// unique in both sets. Map preserves the distinction between 42 and "42".
export function compareRows(left: Row[], right: Row[], key = ''): Comparison {
  const rightColumns = new Set(columns(right))
  const keys = columns(left).filter((k) => rightColumns.has(k) && canIndex(left, k) && canIndex(right, k))
  if (key) requireThat(keys.includes(key), '对齐列必须在两次结果中都存在、非空且唯一')
  const index = (rows: Row[]) => new Map<Cell, Row>(rows.map((row, i) => [key ? row[key] : i + 1, row]))
  const a = index(left),
    b = index(right)
  const result: Comparison = {
    before: a.size,
    after: b.size,
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 0,
    keys,
    samples: [],
  }
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(id) ?? null,
      after = b.get(id) ?? null
    const fields =
      before && after
        ? columns([before, after]).filter(
            (k) => !Object.hasOwn(before, k) || !Object.hasOwn(after, k) || before[k] !== after[k],
          )
        : []
    if (before && after && !fields.length) {
      result.unchanged++
      continue
    }
    const kind = !before ? 'added' : !after ? 'removed' : 'changed'
    result[kind]++
    if (result.samples.length < 20) result.samples.push({ key: id, kind, fields, before, after })
  }
  return result
}
