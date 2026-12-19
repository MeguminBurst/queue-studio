import { parseArgs } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { integer, done, type Definition, type RunDetails } from '../shared/model.ts'

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '4617' },
    flow: { type: 'string' },
    version: { type: 'string' },
    key: { type: 'string' },
    priority: { type: 'string', default: '5' },
    format: { type: 'string', default: 'json' },
    step: { type: 'string' },
    timeout: { type: 'string', default: '120' },
    help: { type: 'boolean' },
  },
})
if (args.help) {
  console.log(
    'node scripts/submit.ts --flow ID [--step ID] [--version N] [--format json|csv] [--priority 5] [--key KEY] [--timeout 120] [--port 4617]',
  )
  process.exit()
}

async function submit() {
  const port = integer(Number(args.port), 1, 65535, '端口')
  const flowId = integer(Number(args.flow), 1, 2 ** 31, '工作流编号 --flow')
  const priority = integer(Number(args.priority), 0, 9, '优先级')
  const duration = integer(Number(args.timeout), 1, 86400, '等待秒数')
  const version = args.version ? integer(Number(args.version), 1, 2 ** 31, '工作流版本') : undefined
  if (!['csv', 'json'].includes(args.format)) throw new Error('仅支持 csv 或 json')
  const key = args.key ?? randomUUID()
  async function request(path: string, input?: unknown) {
    const response = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      method: input ? 'POST' : 'GET',
      body: input ? JSON.stringify(input) : undefined,
      signal: AbortSignal.timeout(15000),
      headers: input ? { 'Content-Type': 'application/json', 'Idempotency-Key': key } : {},
    })
    if (!response.ok)
      throw new Error(((await response.json()) as { error: string }).error ?? response.statusText)
    return response
  }
  const spec = (await (
    await request('flows/' + flowId + (version ? '?version=' + version : ''))
  ).json()) as Definition
  const steps = spec.flow.steps,
    sinks = steps.filter((s) => !steps.some((n) => n.deps.includes(s.id)))
  const node = args.step ?? (sinks.length === 1 ? sinks[0].id : undefined)
  if (!node || !steps.some((s) => s.id === node))
    throw new Error('请用 --step 明确选择输出节点，可用 ID 为 ' + steps.map((s) => s.id).join(', '))
  console.error('Idempotency-Key', key)
  const { id } = (await (await request('runs', { flowId, version: spec.version, priority })).json()) as {
    id: number
  }
  console.error('Run #' + id)
  const end = Date.now() + duration * 1000
  while (Date.now() < end) {
    const detail = (await (await request('runs/' + id)).json()) as RunDetails
    if (done(detail.run.status)) {
      if (detail.run.status !== 'succeeded')
        throw new Error(detail.run.status + ' · ' + (detail.jobs.find((j) => j.error)?.error ?? '未成功完成'))
      const output = await request('runs/' + id + '/results/' + node + '?format=' + args.format)
      process.stdout.write(new Uint8Array(await output.arrayBuffer()))
      return
    }
    await wait(400)
  }
  throw new Error('客户端等待超时，服务端运行仍会继续')
}
submit().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
