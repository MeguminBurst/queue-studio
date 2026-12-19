import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { Problem, columns, requireThat } from '../shared/model.ts'
import { toCSV } from '../shared/data.ts'
import type { Store } from './store.ts'

async function body(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
    throw new Problem('需要 application/json 请求体', 415)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 1_100_000) throw new Problem('请求体超过 1.1 MB', 413)
    chunks.push(chunk)
  }
  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new Problem('JSON 格式无效')
  }
  requireThat(value && typeof value === 'object' && !Array.isArray(value), '请求体应为对象')
  return value
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

const mime: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
}
async function asset(path: string, res: ServerResponse) {
  const file = path === '/' ? 'index.html' : path.slice(1)
  if (!/^(index\.html|mark\.svg|assets\/[\w.-]+\.(js|css|svg|woff2|png))$/.test(file))
    throw new Problem('未找到页面', 404)
  let data
  try {
    data = await readFile(fileURLToPath(new URL('../public/' + file, import.meta.url)))
  } catch {
    throw new Problem('找不到界面资源，请先运行 npm run build', 404)
  }
  res.writeHead(200, { 'Content-Type': mime[extname(file)] })
  res.end(data)
}

export function createApi(store: Store) {
  const streams = new Set<ServerResponse>()
  let lastVisit = Date.now()
  let cursor = store.seq(),
    ticks = 0
  const timer = setInterval(() => {
    if (!streams.size) return
    try {
      const next = store.seq()
      if (next !== cursor || ++ticks >= 48) {
        const message = next === cursor ? ': heartbeat\n\n' : 'data: ' + next + '\n\n'
        for (const res of streams) {
          if (res.writableLength > 32768) res.destroy()
          else res.write(message)
        }
        cursor = next
        ticks = 0
      }
    } catch (error) {
      console.error('Event stream error', error)
    }
  }, 250).unref()
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    )
    const host = req.headers.host,
      port = req.socket.localPort
    const suffix = port === 80 ? '' : ':' + port
    if (
      !host ||
      !['127.0.0.1' + suffix, 'localhost' + suffix].includes(host) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate')
    ) {
      throw new Problem('请通过本机地址访问', 403)
    }
    lastVisit = Date.now()
    const url = new URL(req.url!, 'http://' + host)
    const path = url.pathname,
      q = url.searchParams
    const read = req.method === 'GET',
      post = req.method === 'POST',
      patch = req.method === 'PATCH'
    if (read && !path.startsWith('/api/')) return asset(path, res)
    if (read && path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.write('retry: 1500\ndata: ' + store.seq() + '\n\n')
      streams.add(res)
      res.once('close', () => {
        streams.delete(res)
        lastVisit = Date.now()
      })
      return
    }
    if (read && path === '/api/overview')
      return json(
        res,
        store.overview((q.get('q') ?? '').trim().slice(0, 100), q.get('status') ?? '', Number(q.get('page'))),
      )
    if (post && path === '/api/flows') return json(res, store.save((await body(req)).flow), 201)
    const flow = path.match(/^\/api\/flows\/(\d+)$/)
    if (flow) {
      const id = Number(flow[1])
      if (read)
        return json(res, store.definition(id, q.has('version') ? Number(q.get('version')) : undefined))
      if (req.method === 'PUT') {
        const data = await body(req)
        return json(res, store.save(data.flow, id, data.version))
      }
      if (patch) {
        store.archive(id, (await body(req)).archived)
        return json(res, { ok: true })
      }
    }
    if (post && path === '/api/runs') {
      const key = req.headers['idempotency-key']
      const run = store.enqueue(
        await body(req),
        typeof key === 'string' ? key : undefined,
        req.headers['x-queue-studio'] === 'web' ? '控制台' : 'API',
      )
      return json(res, run, run.duplicate ? 200 : 201)
    }
    const run = path.match(/^\/api\/runs\/(\d+)(?:\/(pause|resume|retry|cancel))?$/)
    if (run) {
      if (read && !run[2]) return json(res, store.detail(Number(run[1])))
      if (post && run[2]) return json(res, store.control(Number(run[1]), run[2], (await body(req)).bypass))
    }
    const peers = path.match(/^\/api\/runs\/(\d+)\/peers$/)
    if (read && peers) return json(res, store.peers(Number(peers[1])))
    const compare = path.match(/^\/api\/runs\/(\d+)\/compare\/(\d+)\/([a-zA-Z][a-zA-Z0-9_-]*)$/)
    if (read && compare)
      return json(res, store.compare(Number(compare[1]), Number(compare[2]), compare[3], q.get('key') ?? ''))
    const result = path.match(/^\/api\/runs\/(\d+)\/results\/([a-zA-Z][a-zA-Z0-9_-]*)$/)
    if (read && result) {
      const rows = store.result(Number(result[1]), result[2]),
        format = q.get('format') ?? 'preview'
      if (format === 'preview')
        return json(res, { total: rows.length, columns: columns(rows), rows: rows.slice(0, 100) })
      requireThat(format === 'json' || format === 'csv', '仅支持 preview、json、csv')
      res.setHeader('Content-Disposition', `attachment; filename="run-${result[1]}-${result[2]}.${format}"`)
      if (format === 'json') return json(res, rows)
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' })
      res.end(toCSV(rows))
      return
    }
    if (patch && path === '/api/settings') return json(res, store.configure(await body(req)))
    if (post && path === '/api/schedules') return json(res, store.schedule(await body(req)), 201)
    const plan = path.match(/^\/api\/schedules\/(\d+)\/(pause|resume|delete)$/)
    if (post && plan) {
      await body(req)
      store.changeSchedule(Number(plan[1]), plan[2])
      return json(res, { ok: true })
    }
    throw new Problem('没有此接口', 404)
  }
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!(error instanceof Problem)) console.error(error)
      if (res.headersSent) {
        res.end()
        return
      }
      if (error instanceof Problem) json(res, { error: error.message }, error.status)
      else json(res, { error: '服务器繁忙或内部错误' }, 500)
    })
  })
  function endStreams() {
    clearInterval(timer)
    for (const res of streams) res.end()
  }
  server.once('close', endStreams)
  return { server, endStreams, quietFor: () => (streams.size ? 0 : Date.now() - lastVisit) }
}
