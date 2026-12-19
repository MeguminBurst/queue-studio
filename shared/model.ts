export const types = {
  input: '读取数据',
  filter: '筛选行',
  distinct: '按列去重',
  trim: '清理空格',
  group: '分组聚合',
  sort: '排序',
  merge: '合并分支',
  limit: '取前几行',
  pass: '原样传递',
}
export type Kind = keyof typeof types
export type Cell = string | number | null | boolean
export type Row = Record<string, Cell>
export interface Step {
  id: string
  name: string
  type: Kind
  deps: string[]
  config: Record<string, string>
  delay: number
  timeout: number
  retries: number
  backoff: number
  failFirst: number
}
export interface Flow {
  name: string
  description: string
  rows: Row[]
  steps: Step[]
}
export interface Definition {
  id: number
  version: number
  updated: number
  flow: Flow
}
export type RunStatus = 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled'
export type Status = RunStatus | 'waiting' | 'ready' | 'retry' | 'skipped'
export const labels: Record<Status, string> = {
  queued: '排队中',
  running: '运行中',
  paused: '已暂停',
  succeeded: '已成功',
  failed: '失败',
  cancelled: '已取消',
  waiting: '等待依赖',
  ready: '待执行',
  retry: '等待重试',
  skipped: '已跳过',
}
export const done = (s: Status) => ['succeeded', 'failed', 'cancelled', 'skipped'].includes(s)
export interface Run {
  id: number
  flowId: number
  name: string
  version: number
  status: RunStatus
  priority: number
  created: number
  due: number
  started: number | null
  ended: number | null
  total: number
  completed: number
  retries: number
  origin: string
}
export interface Job extends Step {
  status: Status
  attempt: number
  cycle: number
  available: number
  started: number | null
  ended: number | null
  error: string | null
  count: number | null
  worker: string | null
  bypass: number
}
export interface EventItem {
  id: number
  at: number
  step: string | null
  kind: string
  message: string
}
export interface RunDetails {
  run: Run
  jobs: Job[]
  events: EventItem[]
}
export interface FlowBrief {
  id: number
  name: string
  description: string
  version: number
  updated: number
  steps: number
  rows: number
  archived: number
  types: Kind[]
}
export interface Schedule {
  id: number
  flowId: number
  name: string
  version: number
  seconds: number
  nextAt: number
  enabled: number
  priority: number
  lastRun: number | null
  lastAt: number | null
  archived: number
}
export interface Overview {
  schedules: Schedule[]
  seq: number
  online: number
  busy: number
  retrying: number
  paused: boolean
  concurrency: number
  stats: Record<RunStatus, number>
  flows: FlowBrief[]
  runs: Run[]
  total: number
  page: number
  pages: number
  workers: { name: string; seen: number; busy: number }[]
}
export interface Result {
  rows: Row[]
  total: number
  columns: string[]
}
export const limits = { steps: 16, rows: 5000, size: 1_000_000, columns: 64, result: 2_000_000 }
export class Problem extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
export function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw new Problem(message)
}
export function integer(x: unknown, min: number, max: number, label: string): number {
  requireThat(
    typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max,
    `${label}须为 ${min} 到 ${max} 之间的整数`,
  )
  return x
}
export function step(
  type: Kind,
  name: string,
  id: string,
  deps: string[] = [],
  config: Step['config'] = {},
): Step {
  return { type, name, id, deps, config, delay: 0, timeout: 15000, retries: 2, backoff: 800, failFirst: 0 }
}
export const columns = (rows: Row[]) => [...new Set(rows.flatMap((row) => Object.keys(row)))]
export const byteLength = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length
export const operations: Record<string, string> = {
  eq: '等于',
  ne: '不等于',
  contains: '包含',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  exists: '不为空',
}
export const aggregates: Record<string, string> = {
  count: '计数',
  sum: '求和',
  mean: '平均值',
  min: '最小值',
  max: '最大值',
}

export function levels(steps: Step[]): Step[][] {
  let pending = [...steps]
  const out: Step[][] = [],
    resolved = new Set<string>()
  while (pending.length) {
    const group = pending.filter((s) => s.deps.every((dep) => resolved.has(dep)))
    requireThat(group.length, '检测到循环依赖或缺失的上游节点')
    out.push(group)
    group.forEach((s) => resolved.add(s.id))
    pending = pending.filter((s) => !resolved.has(s.id))
  }
  return out
}
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
function text(v: unknown, max: number, field: string, empty = false): string {
  requireThat(
    typeof v === 'string' && (empty || v.trim()) && v.length <= max,
    field + ' 需要填写，最长 ' + max + ' 字符',
  )
  return v
}
export function validateRows(rows: unknown): asserts rows is Row[] {
  requireThat(Array.isArray(rows) && rows.length && rows.length <= limits.rows, '输入应包含 1 至 5000 行')
  const keys = new Set<string>()
  for (const row of rows) {
    requireThat(isObject(row) && Object.keys(row).length, '每行都应是包含字段的对象')
    for (const [k, v] of Object.entries(row)) {
      text(k, 80, '列名')
      requireThat(!['__proto__', 'constructor', 'prototype'].includes(k), '不支持的列名 ' + k)
      keys.add(k)
      requireThat(
        v === null ||
          typeof v === 'boolean' ||
          (typeof v === 'string' && v.length <= 16000) ||
          (typeof v === 'number' && Number.isFinite(v)),
        '仅支持普通文本、有限数值、布尔值或空值',
      )
    }
  }
  requireThat(keys.size <= limits.columns, '输入最多 64 列')
}

export function validate(input: unknown): Flow {
  requireThat(isObject(input), '缺少工作流定义')
  const name = text(input.name, 60, '工作流名称').trim()
  const description = text(input.description ?? '', 240, '说明', true)
  validateRows(input.rows)
  requireThat(
    Array.isArray(input.steps) && input.steps.length >= 1 && input.steps.length <= limits.steps,
    '需要 1 至 16 个节点',
  )
  const ids = new Set<string>()
  const steps: Step[] = input.steps.map((s) => {
    requireThat(isObject(s), '节点格式无效')
    const id = text(s.id, 32, '节点 ID')
    requireThat(/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(id) && !ids.has(id), '节点 ID 格式有误或重复')
    ids.add(id)
    const name = text(s.name, 40, '节点名称').trim()
    const type = s.type as Kind
    requireThat(typeof type === 'string' && Object.hasOwn(types, type), '不支持的节点类型')
    requireThat(
      Array.isArray(s.deps) &&
        s.deps.every((x) => typeof x === 'string' && x !== id) &&
        new Set(s.deps).size === s.deps.length,
      '依赖重复或引用自身',
    )
    const deps = s.deps as string[]
    requireThat(
      type === 'input' ? !deps.length : type === 'merge' ? deps.length >= 2 : deps.length === 1,
      name + ' 的上游数量不正确，合并需要至少两个，处理节点需要一个',
    )
    requireThat(
      isObject(s.config) && Object.values(s.config).every((x) => typeof x === 'string' && x.length <= 512),
      '节点配置无效',
    )
    const c = s.config as Record<string, string>
    if (['filter', 'distinct', 'group', 'sort'].includes(type)) text(c.field, 80, name + ' 的列名')
    if (type === 'filter') {
      requireThat(Object.hasOwn(operations, c.op), '请选择筛选条件')
      if (c.op !== 'exists') text(c.value, 512, '筛选值', true)
      if (['gt', 'gte', 'lt', 'lte'].includes(c.op))
        requireThat(c.value.trim() && Number.isFinite(Number(c.value)), '数值比较需要有效数字')
    }
    if (type === 'group') {
      requireThat(Object.hasOwn(aggregates, c.op), '请选择聚合方式')
      if (c.op !== 'count') text(c.measure, 80, '聚合数值列')
    }
    if (type === 'limit') integer(Number(c.limit), 1, limits.rows, '保留行数')
    if (type === 'sort') requireThat(['asc', 'desc'].includes(c.order), '请选择排序方向')
    return {
      id,
      name,
      type,
      deps,
      config: c,
      delay: integer(s.delay, 0, 60000, '等待毫秒数'),
      timeout: integer(s.timeout, 100, 120000, '超时毫秒数'),
      retries: integer(s.retries, 0, 5, '重试次数'),
      backoff: integer(s.backoff, 100, 60000, '退避毫秒数'),
      failFirst: integer(s.failFirst, 0, 6, '模拟失败次数'),
    }
  })
  requireThat(steps.filter((s) => s.type === 'input').length === 1, '需要且只能有一个输入节点')
  const flow = { name, description, rows: input.rows, steps: levels(steps).flat() }
  requireThat(byteLength(flow) <= limits.size, '工作流总大小不得超过 1 MB')
  return flow
}
