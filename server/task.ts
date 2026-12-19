import { parentPort, workerData } from 'node:worker_threads'
import { setTimeout as wait } from 'node:timers/promises'
import { transform } from '../shared/transform.ts'
import type { Step, Row } from '../shared/model.ts'

const {
  step,
  inputs,
  attempt,
  bypass,
}: {
  step: Step
  inputs: Row[][]
  attempt: number
  bypass: boolean
} = workerData

try {
  if (step.delay) await wait(step.delay)
  if (!bypass && attempt <= step.failFirst) throw new Error('模拟故障 · 第 ' + attempt + ' 次尝试')
  const rows = transform(step, inputs)
  parentPort!.postMessage({ rows })
} catch (err) {
  parentPort!.postMessage({ error: err instanceof Error ? err.message : '执行错误' })
}
