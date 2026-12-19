// A small CSV codec with explicit quoted-field state. Inputs remain strings.
import { columns, requireThat, validateRows, limits, type Row, type Cell } from './model.ts'

export function parseData(source: string): Row[] {
  const content = source.replace(/^\uFEFF/, '')
  requireThat(content.length <= 2_000_000, '导入文件过大')
  if (content.trimStart().startsWith('[')) {
    const data = JSON.parse(content)
    validateRows(data)
    return data
  }
  const data: string[][] = []
  let line: string[] = [],
    value = '',
    quoted = false,
    closing = false
  function finish() {
    if (line.length || value || closing) data.push([...line, value])
    line = []
    value = ''
    closing = false
    requireThat(data.length <= limits.rows + 1, '最多导入 5000 行')
  }
  for (let i = 0; i < content.length; i++) {
    const c = content[i]
    if (quoted) {
      if (c !== '"') value += c
      else if (content[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        closing = true
      }
    } else if (c === '"') {
      requireThat(!value && !closing, 'CSV 引号位置有误')
      quoted = true
    } else if (c === ',') {
      line.push(value)
      value = ''
      closing = false
      requireThat(line.length < limits.columns, '最多导入 64 列')
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && content[i + 1] === '\n') i++
      finish()
    } else {
      requireThat(!closing, '结束引号后需要换行或逗号')
      value += c
    }
  }
  requireThat(!quoted, 'CSV 中存在未闭合的引号')
  finish()
  const header = data.shift()?.map((x) => x.trim())
  requireThat(
    header?.length && header.every(Boolean) && new Set(header).size === header.length,
    'CSV 缺少表头或列名重复',
  )
  const rows = data.map((cells, i) => {
    requireThat(cells.length === header.length, 'CSV 第 ' + (i + 2) + ' 条记录列数不同')
    return Object.fromEntries(header.map((key, j) => [key, cells[j]]))
  })
  validateRows(rows)
  return rows
}

function csvCell(value: Cell | undefined): string {
  let s = String(value ?? '')
  if (typeof value === 'string' && (/^\s*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value))) s = "'" + s
  return '"' + s.replaceAll('"', '""') + '"'
}
export function toCSV(rows: Row[]): string {
  const keys = columns(rows)
  return (
    '\uFEFF' +
    [
      keys.map(csvCell).join(','),
      ...rows.map((row) => keys.map((k) => csvCell(Object.hasOwn(row, k) ? row[k] : null)).join(',')),
    ].join('\r\n')
  )
}
