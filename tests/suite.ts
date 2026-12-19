import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { Store, LEASE_MS, type Lease } from '../server/store.ts'
import { Scheduler } from '../server/scheduler.ts'
import { createApi } from '../server/http.ts'
import { step, validate, type Flow, type Row, type RunDetails } from '../shared/model.ts'
import { parseData, toCSV } from '../shared/data.ts'
import { compareRows } from '../shared/compare.ts'
import { transform } from '../shared/transform.ts'
import { blank, examples } from '../shared/templates.ts'

test('published CI walkthrough reproduces row-level and group-level regression numbers', (t) => {
  const { db, add } = fixture(t)
  const f = validate(JSON.parse(readFileSync('examples/ci-workflow.json', 'utf8')))
  assert.deepEqual(f.rows, parseData(readFileSync('examples/ci-baseline.csv', 'utf8')))
  const first = add(f)
  f.rows = parseData(readFileSync('examples/ci-current.csv', 'utf8'))
  db.save(f, 1, 1)
  const second = db.enqueue({ flowId: 1, version: 2 }).id
  for (let i = 0; i < f.steps.length * 2; i++) succeed(db, db.claim('qa')!)
  const d = db.compare(second, first, 'read', 'case_id')
  assert.deepEqual([d.added, d.removed, d.changed, d.unchanged], [1, 1, 2, 5])
  const ui = db.compare(second, first, 'by_suite', 'key').samples.find((x) => x.key === 'ui')
  assert.equal(ui?.before?.value, 423.5)
  assert.equal(ui?.after?.value, 583)
  assert.equal(db.peers(second)[0].id, first)
})
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'queue-studio-suite-'))
  return {
    file: join(dir, 'test.sqlite'),
    clean: () => rmSync(dir, { force: true, recursive: true, maxRetries: 4, retryDelay: 200 }),
  }
}
function fixture(t: TestContext, file = ':memory:') {
  let now = 100000
  const clock = () => now
  const db = new Store(file, clock)
  t.after(() => db.close())
  const move = (ms: number) => {
    now += ms
  }
  const add = (flow: Flow = blank(), priority = 5, delaySeconds = 0) => {
    const f = db.save(flow)
    return db.enqueue({ flowId: f.id, version: 1, priority, delaySeconds }).id
  }
  return { db, add, move, clock }
}
function succeed(db: Store, lease: Lease) {
  const rows = transform(lease.step, db.inputs(lease))
  assert.equal(db.finish(lease, { rows }), true)
  return rows
}
async function until<T>(lookup: () => T, timeout = 12000): Promise<NonNullable<T>> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = lookup()
    if (value) return value as NonNullable<T>
    await wait(50)
  }
  throw new Error('Condition did not become true within ' + timeout + 'ms')
}

test('comparison by unique key ignores ordering and distinguishes types and missing values', () => {
  const a = [
    { id: 1, s: '2' },
    { id: 2, s: null },
    { id: 3, s: 'hi' },
  ]
  const b: Row[] = [{ id: 3, s: 'hi' }, { id: 2 }, { id: '1', s: '2' }]
  const delta = compareRows(a, b, 'id')
  assert.deepEqual([delta.added, delta.changed, delta.removed, delta.unchanged], [1, 1, 1, 1])
  assert.equal(compareRows(a, a.slice().reverse(), 'id').changed, 0)
  assert.equal(compareRows(a, a.slice().reverse()).changed, 2)
  assert.throws(() => compareRows(a, a, 's'), /非空/)
  assert.throws(() => compareRows(a, [...a, ...a], 'id'), /唯一/)
  assert.equal(compareRows([], Array(27).fill({ a: 1 })).samples.length, 20)
})
test('CSV quoted CRLF, embedded quote, comma, BOM and final empty cell', () => {
  const records = parseData('\uFEFFx,y,z\r\n"line\r\n2","a""b,c",\r\n')
  assert.deepEqual(records, [{ x: 'line\r\n2', y: 'a"b,c', z: '' }])
  assert.deepEqual(parseData(toCSV(records)), records)
  assert.deepEqual(parseData('[{"ok":true,"x":null}]'), [{ ok: true, x: null }])
})
test('invalid rows and ambiguous CSV headers are rejected', () => {
  for (const bad of [
    'x,x\n1,2',
    'x,y\n1',
    'x\n"bad',
    'x\na"b',
    'x\n"v"2',
    '[{"x":[]}]',
    '[1]',
    '__proto__\nzzz',
    '[]',
  ]) {
    assert.throws(() => parseData(bad), Error, bad)
  }
})
test('CSV handles spreadsheet formulas in headers and values; JSON types unchanged', () => {
  const rows = [{ '=head': '  +SUM(A2)', x: -5 }]
  assert.equal(toCSV(rows), '\uFEFF"\'=head","x"\r\n"\'  +SUM(A2)","-5"')
  assert.equal(rows[0].x, -5)
})
test('validation normalizes a DAG and rejects missing nodes, cycles, and duplicate keys', () => {
  const f = examples()[0]
  const before = f.steps.slice()
  const normalized = validate({ ...f, steps: f.steps.reverse() })
  assert.equal(normalized.steps[0].id, 'source')
  assert.equal(normalized.steps.at(-1)?.id, 'sorted')
  before[1].deps = ['sorted']
  assert.throws(() => validate(f), /循环/)
  before[1].deps = ['nonexistent']
  assert.throws(() => validate(f), /缺失/)
  assert.throws(() => validate({ ...blank(), steps: [before[0], before[0]] }), /重复/)
})
test('row, timing, branch-count and operation limits', () => {
  assert.throws(() => validate({ ...blank(), rows: Array(5001).fill({ x: 1 }) }), /5000/)
  const f = blank()
  f.steps.push(step('merge', 'combine', 'm', ['input']))
  assert.throws(() => validate(f), /上游/)
  f.steps[1] = step('filter', 'f', 'f', ['input'], { field: 'x', op: 'lt', value: 'abc' })
  assert.throws(() => validate(f), /数值/)
  f.steps[1] = step('sort', 's', 's', ['input'], { field: 'x', order: 'unknown' })
  assert.throws(() => validate(f), /排序/)
  f.steps.pop()
  f.steps[0].retries = 20
  assert.throws(() => validate(f), /重试/)
})
test('real transformations process the sample, number-like CSV and empty sets', () => {
  const f = validate(examples()[0]),
    tables = new Map<string, Row[]>()
  for (const s of f.steps)
    tables.set(s.id, transform(s, s.deps.length ? s.deps.map((id) => tables.get(id)!) : [f.rows]))
  assert.equal(tables.get('ok')!.length, 221)
  const sorted = tables.get('sorted')!
  assert.equal(sorted.length, 9)
  assert.equal(sorted[0].key, '/export')
  const filtered = step('filter', 'test', 'q', [], { field: 'v', op: 'gte', value: '3' })
  const input = parseData('v\n2\n10\n?\n3')
  assert.deepEqual(transform(filtered, [input]), [{ v: '10' }, { v: '3' }])
  const g = step('group', 'g', 'g', [], { field: 'a', op: 'sum', measure: 'v' })
  assert.throws(() => transform(g, [input]), /找不到列/)
  assert.throws(() => transform(g, [[{ a: 'x', v: 'bad' }]]), /非数字/)
  assert.deepEqual(transform(g, [[]]), [])
  assert.throws(
    () =>
      transform(g, [
        [
          { a: 1, v: 1e308 },
          { a: 1, v: 1e308 },
        ],
      ]),
    /范围/,
  )
  assert.throws(() => transform(step('merge', 'm', 'm'), [Array(5001).fill({ v: 1 })]), /5000/)
})
test('seed once, idempotent submissions and optimistic revisions', (t) => {
  const { db } = fixture(t)
  assert.equal(db.seed(false), true)
  assert.equal(db.seed(true), false)
  const req = { flowId: 1, version: 1 }
  assert.deepEqual(db.enqueue(req, 'request-1'), { id: 1, duplicate: false })
  assert.deepEqual(db.enqueue(req, 'request-1'), { id: 1, duplicate: true })
  assert.throws(() => db.enqueue({ ...req, priority: 9 }, 'request-1'), /幂等键/)
  db.save(blank(), 1, 1)
  assert.throws(() => db.save(blank(), 1, 1), /新版本/)
  assert.throws(() => db.enqueue(req), /更新/)
  assert.equal(db.inputs(db.claim('a')!)[0].length, 240)
  assert.equal(db.definition(1).version, 2)
  assert.equal(db.enqueue(req, 'request-1').duplicate, true)
  db.archive(1, true)
  assert.throws(() => db.enqueue({ flowId: 1, version: 2 }), /归档/)
})
test('global cap, delayed eligibility, priority and deterministic ordering across WAL connections', (t) => {
  const { file, clean } = scratch(),
    { db, clock, move, add } = fixture(t, file)
  const second = new Store(file, clock)
  t.after(() => second.close())
  t.after(clean)
  db.configure({ concurrency: 1 })
  const low = add(),
    future = add(blank(), 9, 20),
    high = add(blank(), 8)
  const first = db.claim('alpha')!
  assert.equal(first.runId, high)
  assert.equal(second.claim('beta'), undefined)
  succeed(db, first)
  const next = second.claim('beta')!
  assert.equal(next.runId, low)
  succeed(second, next)
  assert.equal(db.claim('alpha'), undefined)
  move(20000)
  assert.equal(db.claim('alpha')!.runId, future)
})
test('cooperative worker targets adapt after a missing heartbeat without releasing a live lease', (t) => {
  const { db, move, add } = fixture(t)
  db.configure({ concurrency: 4 })
  add()
  db.heartbeat('a', [])
  assert.equal(db.localTarget(), 4)
  db.heartbeat('b', [])
  assert.equal(db.localTarget(), 2)
  const job = db.claim('b')!
  move(2600)
  db.heartbeat('a', [])
  assert.equal(db.localTarget(), 4)
  assert.equal(db.overview().busy, 1)
  succeed(db, job)
})
test('global and run pause stop new claims; cancel fences a late success', (t) => {
  const { db, add } = fixture(t)
  const id = add(examples()[1])
  db.configure({ paused: true })
  assert.equal(db.claim('a'), undefined)
  db.configure({ paused: false })
  const first = db.claim('a')!
  db.control(id, 'pause')
  succeed(db, first)
  assert.equal(db.detail(id).run.status, 'paused')
  assert.equal(db.claim('b'), undefined)
  db.control(id, 'resume')
  const late = db.claim('b')!
  db.control(id, 'cancel')
  assert.equal(db.finish(late, { rows: [] }), false)
  assert.throws(() => db.result(id, late.step.id), /不存在/)
  assert.throws(() => db.control(id, 'retry'), /状态/)
  assert.equal(db.detail(id).run.completed, 1)
})
test('renewal survives lease age, expiry retries and stale workers cannot publish', (t) => {
  const { db, add, move } = fixture(t)
  const id = add()
  const old = db.claim('first')!
  move(5000)
  assert.deepEqual(db.heartbeat('first', [old]), [old.token])
  move(5000)
  assert.equal(db.claim('later'), undefined)
  move(LEASE_MS - 5000)
  assert.equal(db.claim('later'), undefined)
  assert.equal(db.detail(id).jobs[0].status, 'retry')
  move(800)
  const second = db.claim('later')!
  assert.equal(db.finish(old, { rows: [] }), false)
  succeed(db, second)
  assert.equal(db.finish(second, { rows: [] }), false)
  assert.equal(db.result(id, 'input').length, 2)
})
test('attempt deadline overrides heartbeats and closes the late result race', (t) => {
  const { db, move, add } = fixture(t)
  const f = blank()
  Object.assign(f.steps[0], { timeout: 300, retries: 0 })
  const id = add(f),
    lease = db.claim('a')!
  move(270)
  db.heartbeat('a', [lease])
  move(30)
  assert.equal(db.finish(lease, { rows: [] }), false)
  assert.equal(db.detail(id).run.status, 'failed')
  assert.match(db.detail(id).jobs[0].error!, /超时/)
})
test('exponential backoff and exhaustion, downstream skips, selective recovery', (t) => {
  const { db, add, move } = fixture(t)
  const f = examples()[2]
  f.steps[1].retries = 2
  const id = add(f)
  succeed(db, db.claim('x')!)
  db.finish(db.claim('x')!, { error: 'bad' })
  const saved = succeed(db, db.claim('y')!)
  for (const ms of [800, 1600]) {
    move(ms - 1)
    assert.equal(db.claim('x'), undefined)
    move(1)
    db.finish(db.claim('x')!, { error: 'bad' })
  }
  assert.deepEqual(
    db.detail(id).jobs.map((j) => j.status),
    ['succeeded', 'failed', 'succeeded', 'skipped'],
  )
  db.control(id, 'retry', true)
  const retry = db.claim('z')!
  assert.equal(retry.bypass, true)
  assert.equal(retry.step.id, 'codes')
  succeed(db, retry)
  succeed(db, db.claim('z')!)
  assert.deepEqual(db.result(id, 'regions'), saved)
  const { run, jobs } = db.detail(id)
  assert.equal(run.status, 'succeeded')
  assert.equal(run.retries, 2)
  assert.deepEqual(
    jobs.map((j) => j.cycle),
    [1, 2, 1, 2],
  )
})
test('periodic schedules pin a revision, coalesce missed ticks and avoid overlapping occurrences', (t) => {
  const { db, move, clock } = fixture(t)
  db.save(blank())
  const { id } = db.schedule({ flowId: 1, version: 1, seconds: 30 })
  db.save(examples()[0], 1, 1)
  move(95000)
  assert.equal(db.dispatchDue(), 1)
  assert.equal(db.dispatchDue(), 0)
  assert.equal(db.detail(1).run.version, 1)
  assert.equal(db.overview().schedules[0].nextAt, clock() + 25000)
  move(25000)
  assert.equal(db.dispatchDue(), 0)
  succeed(db, db.claim('z')!)
  move(30000)
  assert.equal(db.dispatchDue(), 1)
  db.archive(1, true)
  assert.equal(db.overview().schedules[0].enabled, 0)
  assert.throws(() => db.changeSchedule(id, 'resume'), /还原/)
  db.changeSchedule(id, 'delete')
  assert.equal(db.overview().schedules.length, 0)
})
test('overview filters, pagination and empty results', (t) => {
  const { db, add } = fixture(t)
  for (let i = 0; i < 14; i++) add()
  assert.equal(db.overview('', 'queued', 99).runs.length, 2)
  assert.equal(db.overview('#14').runs[0].id, 14)
  assert.equal(db.overview("'").total, 0)
})

test('HTTP + SSE + worker threads: create, run, auto retry, inspect, download, and local-only boundaries', async (t) => {
  const store = new Store(':memory:')
  const { server, endStreams } = createApi(store)
  const worker = new Scheduler(store)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const base = 'http://127.0.0.1:' + addr.port
  const post = (path: string, body: unknown, headers = {}) =>
    fetch(base + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  const abort = new AbortController()
  t.after(() => {
    abort.abort()
    endStreams()
    server.close()
    server.closeAllConnections()
    worker.stop()
    store.close()
  })
  const stream = await fetch(base + '/api/events', { signal: abort.signal })
  const reader = stream.body!.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: 0/)
  const flow = examples()[0]
  flow.steps.forEach((s) => {
    s.delay = 0
    s.backoff = 100
  })
  assert.equal((await post('flows', { flow }, { Origin: 'http://example.invalid' })).status, 403)
  assert.equal((await post('flows', { flow }, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await post('flows', { flow: {} })).status, 400)
  assert.equal((await post('flows', { flow })).status, 201)
  assert.equal((await fetch(base + '/server/schema.sql')).status, 404)
  const request = { flowId: 1, version: 1 },
    headers = { 'Idempotency-Key': 'run-me' }
  assert.equal((await post('runs', request, headers)).status, 201)
  assert.equal((await post('runs', request, headers)).status, 200)
  assert.equal((await post('runs', { ...request, priority: 1 }, headers)).status, 409)
  worker.start()
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: [1-9]/)
  abort.abort()
  await until(() => store.detail(1).run.ended)
  const run = (await (await fetch(base + '/api/runs/1')).json()) as RunDetails
  assert.equal(run.run.status, 'succeeded', JSON.stringify(run.events))
  assert.equal(run.run.retries, 1)
  const url = base + '/api/runs/1/results/sorted'
  const rows = (await (await fetch(url + '?format=json')).json()) as Row[]
  assert.equal(rows[0].key, '/export')
  assert.equal(rows.length, 9)
  assert.equal(parseData(await (await fetch(url + '?format=csv')).text()).length, 9)
})
test('CLI piped output and an idempotent repeat deliver one stored run', async (t) => {
  const db = new Store(':memory:')
  db.save(blank())
  const { server, endStreams } = createApi(db)
  const worker = new Scheduler(db)
  worker.start()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    const call = () =>
      promisify(execFile)(
        process.execPath,
        ['scripts/submit.ts', '--port', String(address.port), '--flow', '1', '--key', 'cli-batch'],
        { windowsHide: true },
      )
    const [first, again] = await Promise.all([call(), call()])
    assert.deepEqual(JSON.parse(first.stdout), blank().rows)
    assert.equal(first.stdout, again.stdout)
    assert.equal(db.overview().total, 1)
  } finally {
    endStreams()
    server.close()
    server.closeAllConnections()
    worker.stop()
    db.close()
  }
})
test(
  'a killed process loses its lease: a second real process recovers on the same SQLite file',
  { timeout: 24000 },
  async (t) => {
    const { file, clean } = scratch()
    t.after(clean)
    const db = new Store(file)
    const children: ReturnType<typeof spawn>[] = []
    const launch = () => {
      const p = spawn(process.execPath, ['server/main.ts', '--worker', '--db', file], {
        windowsHide: true,
        stdio: 'ignore',
      })
      children.push(p)
      return p
    }
    try {
      const flow = blank()
      Object.assign(flow.steps[0], { delay: 1250, backoff: 100 })
      db.save(flow)
      db.enqueue({ flowId: 1, version: 1 })
      const p = launch()
      await until(() => db.detail(1).jobs[0].status === 'running')
      const exited = once(p, 'exit')
      p.kill('SIGKILL')
      await exited
      launch()
      await until(() => db.detail(1).run.ended, 15000)
      const { run, jobs, events } = db.detail(1)
      assert.equal(run.status, 'succeeded')
      assert.equal(jobs[0].attempt, 2)
      assert.ok(events.some((e) => e.kind === 'retry' && e.message.includes('租约')))
      assert.deepEqual(db.result(1, 'input'), flow.rows)
    } finally {
      for (const proc of children)
        if (proc.exitCode === null && proc.signalCode === null) {
          const exited = once(proc, 'exit')
          proc.kill('SIGKILL')
          await exited
        }
      db.close()
    }
  },
)
