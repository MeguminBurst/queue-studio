import { parseArgs } from 'node:util'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir, availableParallelism } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { Store } from '../server/store.ts'
import { integer, validate } from '../shared/model.ts'
import { examples } from '../shared/templates.ts'
import { transform } from '../shared/transform.ts'

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '24' },
    concurrency: { type: 'string', default: '4' },
    workers: { type: 'string', default: '2' },
  },
})
const count = integer(Number(values.runs), 1, 500, '运行次数')
const cap = integer(Number(values.concurrency), 1, 8, '并发数')
const workers = integer(Number(values.workers), 1, 8, '工作进程数')
const dir = mkdtempSync(join(tmpdir(), 'queue-studio-bench-'))
const file = join(dir, 'test.sqlite'),
  store = new Store(file)
const processes: ChildProcess[] = []
try {
  const flow = validate(examples()[0])
  for (const step of flow.steps) {
    step.delay = 0
    step.failFirst = 0
  }
  store.save(flow)
  store.configure({ concurrency: cap, paused: true })
  const expected = transform(flow.steps.at(-1)!, [
    flow.steps
      .filter((x) => x.type === 'group')
      .flatMap((x) => transform(x, [flow.rows.filter((r) => r.status === 200)])),
  ])
  for (let i = 0; i < count; i++) store.enqueue({ flowId: 1, version: 1 }, 'bench-' + i)
  const deadline = Date.now() + Math.max(30000, 10000 * count)
  for (let i = 0; i < workers; i++) {
    processes.push(
      spawn(process.execPath, ['server/main.ts', '--worker', '--db', file], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'inherit'],
      }),
    )
  }
  async function check() {
    if (processes.some((p) => p.exitCode !== null || p.signalCode !== null))
      throw new Error('Worker exited early')
    if (Date.now() > deadline) throw new Error('Benchmark deadline exceeded')
    await wait(50)
  }
  while (store.overview().online !== workers) await check()
  const start = Date.now()
  store.configure({ paused: false })
  const countDone = store.db.prepare("SELECT count(*) n FROM runs WHERE status IN ('succeeded','failed')")
  while (Number(countDone.get()!.n) < count) await check()
  const end = Date.now(),
    totalMs = Math.max(1, end - start)
  const overview = store.overview()
  assert.equal(overview.stats.succeeded, count)
  const w = store.db.prepare('SELECT worker,count(*) n FROM jobs GROUP BY worker ORDER BY n DESC').all()
  let active = 0,
    peak = 0
  const log = store.db.prepare(
    "SELECT kind FROM events WHERE kind IN ('started','success','retry','error') ORDER BY id",
  )
  for (const row of log.iterate()) {
    active += row.kind === 'started' ? 1 : -1
    peak = Math.max(peak, active)
    assert.ok(active >= 0 && active <= cap)
  }
  assert.equal(active, 0)
  const duration: number[] = []
  for (let id = 1; id <= count; id++) {
    const { run } = store.detail(id)
    assert.equal(run.retries, 0)
    duration.push(run.ended! - start)
    assert.deepEqual(store.result(id, 'sorted'), expected)
  }
  duration.sort((a, b) => a - b)
  const percentile = (p: number) => duration[Math.ceil(duration.length * p) - 1]
  console.log(
    JSON.stringify(
      {
        platform: process.platform,
        node: process.version,
        parallelism: availableParallelism(),
        runs: count,
        rowsPerRun: flow.rows.length,
        stepsPerRun: flow.steps.length,
        workers,
        concurrency: cap,
        tasksPerWorker: w.map((x) => Number(x.n)),
        peakActive: peak,
        wallTimeMs: totalMs,
        completedTasksPerSec: Number(((count * flow.steps.length * 1000) / totalMs).toFixed(2)),
        batchCompletionMs: { p50: percentile(0.5), p95: percentile(0.95) },
        verifiedOutputs: count,
      },
      null,
      2,
    ),
  )
} finally {
  for (const p of processes)
    if (p.exitCode === null && p.signalCode === null) {
      const closed = once(p, 'exit')
      p.kill('SIGKILL')
      await closed
    }
  store.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
