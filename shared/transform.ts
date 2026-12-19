import { type Row, type Cell, type Step, byteLength, limits, columns, requireThat } from './model.ts'

const read = (r: Row, k: string): Cell => (Object.hasOwn(r, k) ? r[k] : null)
const present = (x: Cell) => x !== null && String(x).trim() !== ''
const numeric = (x: Cell) => present(x) && typeof x !== 'boolean' && Number.isFinite(Number(x))
function compare(a: Cell, b: Cell) {
  if (numeric(a) && numeric(b)) return Number(a) - Number(b)
  if (numeric(a) !== numeric(b)) return numeric(a) ? -1 : 1
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}
export function transform(step: Step, inputs: Row[][]): Row[] {
  const rows = inputs[0] ?? [],
    { field, op, value, measure, order, limit } = step.config
  if (['sort', 'filter', 'distinct', 'group'].includes(step.type) && rows.length) {
    requireThat(
      rows.some((r) => Object.hasOwn(r, field)),
      '找不到列「' + field + '」',
    )
  }
  let output: Row[]
  switch (step.type) {
    case 'input':
    case 'pass':
      output = rows
      break
    case 'trim':
      output = rows.map((row) =>
        Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])),
      )
      break
    case 'filter':
      output = rows.filter((r) => {
        const x = read(r, field),
          s = String(x ?? '')
        if (op === 'exists') return present(x)
        if (op === 'eq') return s === value
        if (op === 'ne') return s !== value
        if (op === 'contains') return s.includes(value)
        if (!numeric(x)) return false
        const a = Number(x),
          b = Number(value)
        return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b
      })
      break
    case 'distinct': {
      const seen = new Set<Cell>()
      output = rows.filter((r) => {
        const v = read(r, field)
        if (seen.has(v)) return false
        seen.add(v)
        return true
      })
      break
    }
    case 'sort':
      output = [...rows].sort((a, b) => compare(read(a, field), read(b, field)) * (order === 'desc' ? -1 : 1))
      break
    case 'limit':
      output = rows.slice(0, Number(limit))
      break
    case 'merge':
      requireThat(inputs.reduce((n, t) => n + t.length, 0) <= limits.rows, '合并后超过 5000 行，请先筛选')
      output = inputs.flat()
      break
    case 'group': {
      const map = new Map<Cell, number[]>()
      for (const row of rows) {
        const key = read(row, field),
          x = read(row, measure)
        requireThat(op === 'count' || numeric(x), '列「' + measure + '」存在空值或非数字')
        if (!map.has(key)) map.set(key, [])
        map.get(key)!.push(op === 'count' ? 1 : Number(x))
      }
      output = [...map].map(([key, items]) => {
        const sum = items.reduce((x, y) => x + y, 0)
        const n =
          op === 'mean'
            ? sum / items.length
            : op === 'min'
              ? Math.min(...items)
              : op === 'max'
                ? Math.max(...items)
                : sum
        requireThat(Number.isFinite(n), '聚合结果超出数值范围')
        return { dimension: field, key, rows: items.length, value: Number(n.toFixed(4)) }
      })
      break
    }
    default:
      throw new Error('未知操作')
  }
  requireThat(
    columns(output).length <= limits.columns && byteLength(output) <= limits.result,
    '节点结果超过 64 列或 2 MB',
  )
  return output
}
