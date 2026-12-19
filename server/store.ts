import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import {
  Problem,
  validate,
  integer,
  requireThat,
  done,
  type RunDetails,
  type Run,
  type Definition,
  type Flow,
  type Row,
  type Step,
  type Overview,
  type RunStatus,
  type Job,
} from '../shared/model.ts'
import { examples } from '../shared/templates.ts'
import type { Schedule } from '../shared/model.ts'
import { compareRows } from '../shared/compare.ts'

export const LEASE_MS = 6500
export interface Lease {
  runId: number
  step: Step
  token: string
  attempt: number
  bypass: boolean
  deadline: number
}
interface Settings {
  paused: number
  concurrency: number
  seeded: number
}
interface JobRecord extends Omit<Job, 'type' | 'name' | 'deps' | 'config'> {
  runId: number
  spec: string
  lease: number
  deadline: number
  token: string
}
const selectRun = `SELECT r.id,r.flowId,r.name,r.version,r.status,r.priority,r.created,r.due,r.started,r.ended,r.total,r.origin,
  (SELECT count(*) FROM jobs WHERE runId=r.id AND status='succeeded') completed,
  (SELECT count(*) FROM events WHERE runId=r.id AND kind='retry') retries FROM runs r`
const missing = (name: string) => new Problem(name + '不存在', 404)

export class Store {
  db: DatabaseSync
  now: () => number
  constructor(file: string, now = Date.now) {
    this.db = new DatabaseSync(file)
    this.now = now
    if (Number(this.db.prepare('PRAGMA user_version').get()?.user_version) > 1) {
      this.db.close()
      throw new Error('数据库来自较新版本的 Queue Studio')
    }
    this.db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
  }
  close() {
    this.db.close()
  }
  private one<T>(sql: string, ...values: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...values) as T | undefined
  }
  private all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...values) as T[]
  }
  private exec(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).run(...values)
  }
  private tx<T>(fn: () => T, readOnly = false): T {
    this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  private event(kind: string, message: string, runId: number | null = null, step: string | null = null) {
    this.exec(
      'INSERT INTO events(at,runId,step,kind,message) VALUES(?,?,?,?,?)',
      this.now(),
      runId,
      step,
      kind,
      message,
    )
  }
  seq() {
    return this.one<{ seq: number }>('SELECT coalesce(max(id),0) seq FROM events')!.seq
  }
  settings() {
    return this.one<Settings>('SELECT * FROM settings WHERE id=1')!
  }
  // Advisory only. A delayed peer stops affecting the target after 2.5s.
  // The transaction in claim() is always the authority for the hard cap.
  localTarget() {
    const { cap, workers } = this.one<{ cap: number; workers: number }>(
      'SELECT concurrency cap,(SELECT count(*) FROM workers WHERE seen>?) workers FROM settings WHERE id=1',
      this.now() - 2500,
    )!
    return Math.ceil(cap / Math.max(1, workers))
  }
  configure(changes: { paused?: boolean; concurrency?: number }) {
    return this.tx(() => {
      const before = this.settings()
      requireThat(changes.paused !== undefined || changes.concurrency !== undefined, '缺少配置')
      if (changes.paused !== undefined) requireThat(typeof changes.paused === 'boolean', '暂停参数不正确')
      const paused = changes.paused === undefined ? before.paused : Number(changes.paused)
      const n =
        changes.concurrency === undefined ? before.concurrency : integer(changes.concurrency, 1, 8, '并发数')
      this.exec('UPDATE settings SET paused=?, concurrency=? WHERE id=1', paused, n)
      this.event('config', `调度${paused ? '暂停' : '开启'}，并发上限 ${n}`)
      return { paused: Boolean(paused), concurrency: n }
    })
  }
  seed(demo: boolean) {
    return this.tx(() => {
      if (this.settings().seeded) return false
      const ids = examples().map((f) => this.saveInner(validate(f)).id)
      if (demo) {
        for (const i of [1, 2, 0]) this.enqueueInner(ids[i], 1, 5, 0, '演示', null, '')
      }
      this.exec('UPDATE settings SET seeded=1')
      return true
    })
  }
  private saveInner(flow: Flow, id?: number, version?: number): Definition {
    const values = [
      flow.name,
      flow.description,
      this.now(),
      flow.steps.length,
      flow.rows.length,
      JSON.stringify(flow.steps.map((s) => s.type)),
    ]
    let revision = 1
    if (id !== undefined) {
      const old = this.one<{ version: number }>('SELECT version FROM flows WHERE id=?', id)
      if (!old) throw missing('工作流')
      if (old.version !== version) throw new Problem('已有新版本，请重新载入或另存为副本', 409)
      this.exec(
        `UPDATE flows SET name=?,description=?,updated=?,steps=?,rows=?,types=?,version=version+1 WHERE id=?`,
        ...values,
        id,
      )
      revision = old.version + 1
    } else {
      id = Number(
        this.exec(
          `INSERT INTO flows(name,description,updated,steps,rows,types,version) VALUES(?,?,?,?,?,?,1)`,
          ...values,
        ).lastInsertRowid,
      )
    }
    this.exec('INSERT INTO revisions(flowId,version,data) VALUES(?,?,?)', id, revision, JSON.stringify(flow))
    this.event('saved', flow.name + ' · v' + revision)
    return this.definition(id, revision)
  }
  save(input: unknown, id?: number, version?: number) {
    const flow = validate(input)
    return this.tx(() => this.saveInner(flow, id, version))
  }
  archive(id: number, value: boolean) {
    requireThat(typeof value === 'boolean', '归档参数不正确')
    this.tx(() => {
      if (!this.exec('UPDATE flows SET archived=? WHERE id=?', Number(value), id).changes)
        throw missing('工作流')
      if (value) this.exec('UPDATE schedules SET enabled=0 WHERE flowId=?', id)
      this.event('archive', value ? '已归档' : '已还原')
    })
  }
  definition(id: number, version?: number): Definition {
    const row = this.one<{ id: number; version: number; updated: number; data: string }>(
      `SELECT f.id,v.version,f.updated,v.data FROM flows f
      JOIN revisions v ON f.id=v.flowId AND v.version=coalesce(?,f.version) WHERE f.id=?`,
      version ?? null,
      id,
    )
    if (!row) throw missing('工作流版本')
    return { id, version: row.version, updated: row.updated, flow: JSON.parse(row.data) }
  }
  enqueue(
    input: { flowId: number; version: number; priority?: number; delaySeconds?: number },
    key?: string,
    origin = 'API',
  ) {
    const flowId = integer(input.flowId, 1, 2 ** 31, '工作流编号')
    const version = integer(input.version, 1, 2 ** 31, '工作流版本')
    const priority = integer(input.priority ?? 5, 0, 9, '优先级')
    const delay = integer(input.delaySeconds ?? 0, 0, 604800, '延迟秒数')
    if (key !== undefined) requireThat(/^[\w.:/-]{1,120}$/.test(key), '幂等键格式无效')
    const fingerprint = JSON.stringify([flowId, version, priority, delay])
    return this.tx(() => {
      if (key) {
        const prior = this.one<{ id: number; fingerprint: string }>(
          'SELECT id,fingerprint FROM runs WHERE requestKey=?',
          key,
        )
        if (prior) {
          if (prior.fingerprint !== fingerprint) throw new Problem('同一幂等键不能用于不同参数', 409)
          return { id: prior.id, duplicate: true }
        }
      }
      const f = this.one<{ archived: number; version: number }>(
        'SELECT archived,version FROM flows WHERE id=?',
        flowId,
      )
      if (!f) throw missing('工作流')
      if (f.archived || f.version !== version) throw new Problem('工作流已更新或归档，请刷新后重新运行', 409)
      return {
        id: this.enqueueInner(flowId, version, priority, delay, origin, key ?? null, fingerprint),
        duplicate: false,
      }
    })
  }
  private enqueueInner(
    flowId: number,
    ver: number,
    priority: number,
    delay: number,
    origin: string,
    key: string | null,
    fp: string,
  ) {
    const { flow } = this.definition(flowId, ver)
    const t = this.now(),
      due = t + delay * 1000
    const runId = Number(
      this.exec(
        `INSERT INTO runs(flowId,version,name,origin,status,priority,created,due,requestKey,fingerprint,total)
      VALUES(?,?,?,?,'queued',?,?,?,?,?,?)`,
        flowId,
        ver,
        flow.name,
        origin,
        priority,
        t,
        due,
        key,
        fp,
        flow.steps.length,
      ).lastInsertRowid,
    )
    flow.steps.forEach((s, i) =>
      this.exec(
        `INSERT INTO jobs(runId,id,position,spec,status,available) VALUES(?,?,?,?,?,?)`,
        runId,
        s.id,
        i,
        JSON.stringify(s),
        s.deps.length ? 'waiting' : 'ready',
        due,
      ),
    )
    this.event(
      'queued',
      `已加入队列 · v${ver} · 优先级 ${priority}${delay ? ' · 延迟 ' + delay + ' 秒' : ''}`,
      runId,
    )
    return runId
  }
  schedule(input: { flowId: number; version: number; seconds: number; priority?: number }) {
    const id = integer(input.flowId, 1, 2 ** 31, '工作流编号')
    const ver = integer(input.version, 1, 2 ** 31, '版本')
    const seconds = integer(input.seconds, 30, 604800, '间隔秒数')
    const priority = integer(input.priority ?? 5, 0, 9, '优先级')
    return this.tx(() => {
      const current = this.one<{ name: string }>(
        'SELECT name FROM flows WHERE id=? AND version=? AND archived=0',
        id,
        ver,
      )
      if (!current) throw new Problem('请选择未归档的最新工作流', 409)
      const inserted = this.exec(
        'INSERT INTO schedules(flowId,version,name,seconds,priority,nextAt) VALUES(?,?,?,?,?,?)',
        id,
        ver,
        current.name,
        seconds,
        priority,
        this.now() + seconds * 1000,
      )
      this.event('schedule', '已创建定时计划')
      return { id: Number(inserted.lastInsertRowid) }
    })
  }
  changeSchedule(id: number, action: string) {
    this.tx(() => {
      const row = this.one<Schedule>(
        'SELECT s.*, f.archived FROM schedules s JOIN flows f ON s.flowId=f.id WHERE s.id=?',
        id,
      )
      if (!row) throw missing('定时计划')
      if (action === 'delete') this.exec('DELETE FROM schedules WHERE id=?', id)
      else if (action === 'pause') this.exec('UPDATE schedules SET enabled=0 WHERE id=?', id)
      else if (action === 'resume' && !row.archived)
        this.exec('UPDATE schedules SET enabled=1,nextAt=? WHERE id=?', this.now() + row.seconds * 1000, id)
      else throw new Problem('请先还原已归档的工作流，或检查操作类型', 409)
      this.event('schedule', '计划 #' + id + ' 已更新')
    })
  }
  // Advance on the original time grid. Fold missed ticks into one run and
  // don't accumulate work when a previous occurrence is still active.
  dispatchDue() {
    return this.tx(() => {
      const t = this.now()
      if (this.settings().paused) return 0
      const due = this.all<Schedule>(
        'SELECT * FROM schedules WHERE enabled=1 AND nextAt<=? ORDER BY nextAt,id LIMIT 20',
        t,
      )
      let count = 0
      for (const s of due) {
        const period = s.seconds * 1000
        const next = s.nextAt + (Math.floor((t - s.nextAt) / period) + 1) * period
        if (s.lastRun && !done(this.run(s.lastRun).status)) {
          this.exec('UPDATE schedules SET nextAt=? WHERE id=?', next, s.id)
          this.event('overlap', '计划 #' + s.id + ' 上次运行尚未结束，本次跳过')
          continue
        }
        const id = this.enqueueInner(s.flowId, s.version, s.priority, 0, '计划 #' + s.id, null, '')
        this.exec('UPDATE schedules SET nextAt=?,lastAt=?,lastRun=? WHERE id=?', next, t, id, s.id)
        count++
      }
      return count
    })
  }
  private run(id: number): Run {
    const run = this.one<Run>(selectRun + ' WHERE r.id=?', id)
    if (!run) throw missing('运行记录')
    return run
  }
  private jobs(id: number) {
    return this.all<JobRecord>('SELECT * FROM jobs WHERE runId=? ORDER BY position', id)
  }
  detail(id: number): RunDetails {
    return this.tx(
      () => ({
        run: this.run(id),
        jobs: this.jobs(id).map(
          ({ spec, status, attempt, cycle, available, started, ended, error, count, worker, bypass }) => ({
            ...JSON.parse(spec),
            status,
            attempt,
            cycle,
            available,
            started,
            ended,
            error,
            count,
            worker,
            bypass,
          }),
        ),
        events: this.all(
          `SELECT id,at,step,kind,message FROM events WHERE runId=? ORDER BY id DESC LIMIT 500`,
          id,
        ),
      }),
      true,
    )
  }
  result(runId: number, step: string): Row[] {
    const result = this.one<{ data: string }>(
      'SELECT data FROM results WHERE runId=? AND step=?',
      runId,
      step,
    )
    if (!result) throw missing('节点输出')
    return JSON.parse(result.data)
  }
  peers(runId: number) {
    const { flowId } = this.run(runId)
    return this.all<Run>(
      selectRun + " WHERE r.flowId=? AND r.id<>? AND r.status='succeeded' ORDER BY r.id DESC LIMIT 50",
      flowId,
      runId,
    )
  }
  compare(runId: number, baseline: number, step: string, key = '') {
    const before = this.run(baseline),
      after = this.run(runId)
    requireThat(before.flowId === after.flowId && runId !== baseline, '请选择同一工作流的另一次运行')
    return compareRows(this.result(baseline, step), this.result(runId, step), key)
  }
  inputs(job: Lease): Row[][] {
    if (job.step.type === 'input') {
      const run = this.run(job.runId)
      return [this.definition(run.flowId, run.version).flow.rows]
    }
    return job.step.deps.map((id) => this.result(job.runId, id))
  }
  overview(query = '', filter = '', page = 1): Overview {
    return this.tx(() => {
      const t = this.now(),
        settings = this.settings()
      const stats: Record<RunStatus, number> = {
        queued: 0,
        running: 0,
        paused: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
      }
      for (const x of this.all<{ status: RunStatus; n: number }>(
        'SELECT status,count(*) n FROM runs GROUP BY status',
      ))
        stats[x.status] = x.n
      const where = ` WHERE (?='' OR r.status=?) AND (?='' OR instr(lower(r.name),lower(?))>0 OR CAST(r.id as TEXT)=?)`
      const params = [filter, filter, query, query, query.replace(/^#/, '')]
      const total = this.one<{ n: number }>('SELECT count(*) n FROM runs r' + where, ...params)!.n
      const pages = Math.max(1, Math.ceil(total / 12))
      const current = Math.min(pages, Math.max(1, Math.floor(page) || 1))
      const workers = this.all<{ name: string; seen: number; busy: number }>(
        `SELECT w.name,w.seen,
        (SELECT count(*) FROM jobs WHERE worker=w.name AND status='running') busy
        FROM workers w WHERE seen>? ORDER BY w.name`,
        t - LEASE_MS,
      )
      return {
        seq: this.seq(),
        online: workers.length,
        workers,
        busy: this.one<{ n: number }>(`SELECT count(*) n FROM jobs WHERE status='running'`)!.n,
        retrying: this.one<{ n: number }>(`SELECT count(*) n FROM jobs WHERE status='retry'`)!.n,
        paused: !!settings.paused,
        concurrency: settings.concurrency,
        stats,
        schedules: this.all(
          'SELECT s.*, f.archived FROM schedules s JOIN flows f ON s.flowId=f.id ORDER BY s.id DESC',
        ),
        flows: this.all<any>('SELECT * FROM flows ORDER BY id DESC').map((f) => ({
          ...f,
          types: JSON.parse(f.types),
        })),
        runs: this.all<Run>(
          selectRun + where + ' ORDER BY r.id DESC LIMIT 12 OFFSET ?',
          ...params,
          (current - 1) * 12,
        ),
        total,
        pages,
        page: current,
      }
    }, true)
  }

  // The definition is stored topologically. One pass propagates newly
  // successful dependencies as well as failure through an entire subtree.
  private advance(id: number) {
    const jobs = this.jobs(id)
    const state = new Map(jobs.map((j) => [j.id, j.status]))
    for (const row of jobs) {
      if (row.status !== 'waiting') continue
      const spec: Step = JSON.parse(row.spec)
      const deps = spec.deps.map((k) => state.get(k))
      if (deps.some((s) => s === 'failed' || s === 'skipped')) {
        this.exec("UPDATE jobs SET status='skipped',ended=? WHERE runId=? AND id=?", this.now(), id, row.id)
        state.set(row.id, 'skipped')
        this.event('skipped', spec.name + ' · 上游失败，已跳过', id, row.id)
      } else if (deps.every((s) => s === 'succeeded')) {
        this.exec("UPDATE jobs SET status='ready',available=? WHERE runId=? AND id=?", this.now(), id, row.id)
        state.set(row.id, 'ready')
      }
    }
    const statuses = [...state.values()]
    if (statuses.every(done)) {
      const failed = statuses.includes('failed')
      this.exec(
        'UPDATE runs SET status=?,ended=? WHERE id=?',
        failed ? 'failed' : 'succeeded',
        this.now(),
        id,
      )
      this.event(failed ? 'failed' : 'complete', failed ? '运行失败，等待人工处理' : '全部节点完成', id)
    }
  }
  control(id: number, action: string, bypass = false) {
    requireThat(typeof bypass === 'boolean', '故障开关无效')
    return this.tx(() => {
      const r = this.run(id),
        t = this.now()
      if (action === 'cancel' && !done(r.status)) {
        this.exec(
          `UPDATE jobs SET status='cancelled',ended=?,token=NULL,lease=NULL,deadline=NULL
          WHERE runId=? AND status IN ('ready','running','waiting','retry')`,
          t,
          id,
        )
        this.exec("UPDATE runs SET status='cancelled',ended=? WHERE id=?", t, id)
        this.event('cancelled', '已取消未完成的节点', id)
      } else if (action === 'pause' && ['running', 'queued'].includes(r.status)) {
        this.exec("UPDATE runs SET status='paused' WHERE id=?", id)
        this.event('paused', '暂停领取新节点，执行中的节点将继续', id)
      } else if (action === 'resume' && r.status === 'paused') {
        this.exec('UPDATE runs SET status=? WHERE id=?', r.started === null ? 'queued' : 'running', id)
        this.event('resumed', '已恢复调度', id)
      } else if (action === 'retry' && r.status === 'failed') {
        this.exec(
          `UPDATE jobs SET status='waiting',attempt=0,cycle=cycle+1,started=NULL,ended=NULL,
          error=NULL,worker=NULL,bypass=?,available=? WHERE runId=? AND status IN ('failed','skipped')`,
          Number(bypass),
          t,
          id,
        )
        this.exec("UPDATE runs SET status='queued',ended=NULL,due=? WHERE id=?", t, id)
        this.event(
          'manual',
          bypass ? '人工续跑 · 本轮关闭故障注入，保留已成功节点' : '人工续跑 · 保留已成功节点',
          id,
        )
        this.advance(id)
      } else throw new Problem('当前状态不允许这项操作，请刷新后重试', 409)
      return this.run(id)
    })
  }
  private failInner(row: JobRecord, reason: string) {
    const spec: Step = JSON.parse(row.spec)
    const retry = row.attempt <= spec.retries,
      t = this.now()
    const pause = Math.min(120000, spec.backoff * 2 ** (row.attempt - 1))
    this.exec(
      `UPDATE jobs SET status=?,error=?,ended=?,available=?,token=NULL,deadline=NULL,lease=NULL
      WHERE runId=? AND id=?`,
      retry ? 'retry' : 'failed',
      reason,
      t,
      retry ? t + pause : t,
      row.runId,
      row.id,
    )
    this.event(
      retry ? 'retry' : 'error',
      spec.name + ' · ' + reason + (retry ? ' · ' + pause + ' ms 后重试' : ' · 无剩余重试'),
      row.runId,
      row.id,
    )
    this.advance(row.runId)
  }
  private reap(now: number) {
    const expired = this.all<JobRecord>("SELECT * FROM jobs WHERE status='running' AND lease<=?", now)
    for (const job of expired) this.failInner(job, job.deadline <= now ? '执行超时' : '工作节点租约失效')
  }
  // Never perform CPU work or await I/O inside the writer transaction.
  claim(worker: string): Lease | undefined {
    return this.tx(() => {
      const t = this.now()
      this.reap(t)
      const settings = this.settings()
      if (
        settings.paused ||
        this.one<{ n: number }>("SELECT count(*) n FROM jobs WHERE status='running'")!.n >=
          settings.concurrency
      )
        return
      const row = this.one<JobRecord>(
        `SELECT j.* FROM jobs j JOIN runs r ON j.runId=r.id
        WHERE j.status IN ('ready','retry') AND r.status IN ('queued','running') AND r.due<=? AND j.available<=?
        ORDER BY r.priority DESC,j.available ASC,r.id ASC,j.position ASC LIMIT 1`,
        t,
        t,
      )
      if (!row) return
      const step: Step = JSON.parse(row.spec)
      const token = randomUUID(),
        deadline = t + step.timeout
      this.exec(
        `UPDATE jobs SET status='running',attempt=attempt+1,started=?,ended=NULL,worker=?,
        token=?,lease=?,deadline=?,error=NULL WHERE runId=? AND id=?`,
        t,
        worker,
        token,
        Math.min(deadline, t + LEASE_MS),
        deadline,
        row.runId,
        row.id,
      )
      this.exec("UPDATE runs SET started=coalesce(started,?),status='running' WHERE id=?", t, row.runId)
      this.event(
        'started',
        `${step.name} · 第 ${row.cycle} 轮 / 第 ${row.attempt + 1} 次 · ${worker}`,
        row.runId,
        row.id,
      )
      return { runId: row.runId, step, token, deadline, attempt: row.attempt + 1, bypass: !!row.bypass }
    })
  }
  finish(lease: Lease, outcome: { rows: Row[] } | { error: string }): boolean {
    const encoded = 'rows' in outcome ? JSON.stringify(outcome.rows) : ''
    return this.tx(() => {
      const row = this.one<JobRecord>(
        "SELECT * FROM jobs WHERE runId=? AND id=? AND token=? AND status='running'",
        lease.runId,
        lease.step.id,
        lease.token,
      )
      if (!row) return false
      const t = this.now()
      if (row.lease <= t) {
        this.failInner(row, row.deadline <= t ? '执行超时' : '工作节点租约失效')
        return false
      }
      if ('error' in outcome) this.failInner(row, outcome.error.slice(0, 300))
      else {
        this.exec('INSERT INTO results(runId,step,data) VALUES(?,?,?)', row.runId, row.id, encoded)
        this.exec(
          `UPDATE jobs SET status='succeeded',ended=?,count=?,lease=NULL,token=NULL,deadline=NULL
          WHERE runId=? AND id=?`,
          t,
          outcome.rows.length,
          row.runId,
          row.id,
        )
        this.event(
          'success',
          `${lease.step.name} · 输出 ${outcome.rows.length} 行，用时 ${t - row.started!} ms`,
          row.runId,
          row.id,
        )
        this.advance(row.runId)
      }
      return true
    })
  }
  heartbeat(worker: string, leases: Lease[]) {
    return this.tx(() => {
      const now = this.now()
      this.reap(now)
      this.exec('DELETE FROM workers WHERE seen<?', now - 60000)
      this.exec(
        'INSERT INTO workers(name,seen) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET seen=excluded.seen',
        worker,
        now,
      )
      return leases
        .filter(
          (job) =>
            this.exec(
              `UPDATE jobs SET lease=min(deadline,?)
        WHERE token=? AND lease>? AND status='running' AND worker=?`,
              now + LEASE_MS,
              job.token,
              now,
              worker,
            ).changes > 0,
        )
        .map((job) => job.token)
    })
  }
  disconnect(worker: string) {
    this.tx(() => {
      this.exec('DELETE FROM workers WHERE name=?', worker)
      this.exec(`UPDATE jobs SET lease=? WHERE status='running' AND worker=?`, this.now(), worker)
      this.reap(this.now())
    })
  }
}
