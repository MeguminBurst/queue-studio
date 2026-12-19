import { parseArgs } from 'node:util'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { Store } from './store.ts'
import { Scheduler } from './scheduler.ts'
import { createApi } from './http.ts'

const { values: opt } = parseArgs({
  options: {
    db: { type: 'string', default: 'data/workspace.sqlite' },
    port: { type: 'string', default: '4617' },
    'idle-minutes': { type: 'string', default: '0' },
    demo: { type: 'boolean' },
    open: { type: 'boolean' },
    worker: { type: 'boolean' },
    'server-only': { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
if (opt.help) {
  console.log(
    'node server/main.ts [--db file.sqlite] [--port 4617] [--demo] [--open] [--worker | --server-only] [--idle-minutes 0]',
  )
  process.exit()
}
const file = resolve(opt.db)
const port = Number(opt.port)
const idle = Number(opt['idle-minutes'])
if (!Number.isFinite(idle) || idle < 0) throw new Error('闲置时间无效')
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口号无效')
if (opt.worker && opt['server-only']) throw new Error('请只选择一种进程模式')
mkdirSync(dirname(file), { recursive: true })
const store = new Store(file)
const scheduler = opt['server-only'] ? undefined : new Scheduler(store)
const api = opt.worker ? undefined : createApi(store)
const begin = () => {
  if (api) store.seed(!!opt.demo)
  console.log('Database', file)
  scheduler?.start()
  if (scheduler) console.log('Worker', scheduler.name)
  const address = api?.server.address()
  if (address && typeof address === 'object') {
    const url = 'http://127.0.0.1:' + address.port
    console.log('Queue Studio ' + url)
    if (opt.open) {
      const [cmd, ...args] =
        process.platform === 'win32'
          ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
          : [process.platform === 'darwin' ? 'open' : 'xdg-open']
      execFile(cmd, [...args, url], { windowsHide: true }, (error) => {
        if (error) console.log('请手动打开 ' + url)
      })
    }
  }
}
if (api) {
  api.server.once('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? '端口已占用，请尝试 --port 0' : e.message)
    process.exit(1)
  })
  api.server.listen(port, '127.0.0.1', begin)
} else begin()

let closing = false
function stop() {
  if (closing) return
  closing = true
  scheduler?.stop()
  if (api) {
    api.endStreams()
    api.server.close(() => store.close())
    api.server.closeAllConnections()
  } else store.close()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
// Optional session cleanup for a temporary preview. Leave scheduled and
// pending work alone, even if all browsers disconnect.
if (api && idle > 0) {
  setInterval(() => {
    if (closing || api.quietFor() < idle * 60000) return
    const { stats, schedules } = store.overview()
    if (!stats.running && !stats.queued && !schedules.some((s) => s.enabled)) stop()
  }, 10000).unref()
}
