import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { Store, type Lease } from './store.ts'
import type { Row } from '../shared/model.ts'

interface Active {
  lease: Lease
  thread: Worker
}
export class Scheduler {
  store: Store
  name: string
  active = new Map<string, Active>()
  private timer?: NodeJS.Timeout
  private wakeup?: NodeJS.Immediate
  private renewed = 0
  constructor(store: Store, name = 'worker-' + randomUUID().slice(0, 8)) {
    this.store = store
    this.name = name
  }
  start() {
    if (this.timer) return
    this.timer = setInterval(() => this.tick(), 140)
    this.tick()
  }
  stop() {
    if (!this.timer) return
    clearInterval(this.timer)
    if (this.wakeup) clearImmediate(this.wakeup)
    this.wakeup = undefined
    this.timer = undefined
    for (const { thread } of this.active.values()) void thread.terminate()
    this.active.clear()
    this.store.disconnect(this.name)
    this.renewed = 0
  }
  private tick() {
    try {
      const now = Date.now()
      if (now - this.renewed >= 1000 || [...this.active.values()].some((x) => x.lease.deadline <= now)) {
        const live = this.store.heartbeat(
          this.name,
          [...this.active.values()].map((x) => x.lease),
        )
        this.store.dispatchDue()
        this.renewed = now
        for (const [token, { thread }] of this.active) {
          if (!live.includes(token)) {
            this.active.delete(token)
            void thread.terminate()
          }
        }
      }
      // Share capacity with peers before requesting a transactional claim.
      const target = this.store.localTarget()
      for (let i = 0; i < 8 && this.active.size < target; i++) {
        const job = this.store.claim(this.name)
        if (!job) break
        this.launch(job)
      }
    } catch (error) {
      console.error('Polling error', error)
    }
  }
  private launch(lease: Lease) {
    const { token, step, attempt, bypass } = lease
    const finish = (outcome: { rows: Row[] } | { error: string }) => {
      if (!this.active.delete(token)) return
      try {
        this.store.finish(lease, outcome)
      } catch (error) {
        console.error('Could not commit task outcome', error)
      }
      if (this.timer && !this.wakeup)
        this.wakeup = setImmediate(() => {
          this.wakeup = undefined
          this.tick()
        })
    }
    try {
      const thread = new Worker(new URL('./task.ts', import.meta.url), {
        workerData: { step, inputs: this.store.inputs(lease), attempt, bypass },
        resourceLimits: { maxOldGenerationSizeMb: 128 },
      })
      this.active.set(token, { thread, lease })
      thread.once('message', finish)
      thread.once('error', (err) => finish({ error: err instanceof Error ? err.message : '工作线程出错' }))
      thread.once('exit', (code) => finish({ error: '工作线程提前退出 · ' + code }))
    } catch (err) {
      this.store.finish(lease, { error: err instanceof Error ? err.message : '无法启动工作线程' })
    }
  }
}
