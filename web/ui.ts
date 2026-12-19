import { ref, type Component } from 'vue'
import {
  Filter,
  Database,
  GitMerge,
  ArrowUpDown,
  Rows3,
  Scissors,
  Sigma,
  Copy,
  ArrowRight,
} from '@lucide/vue'
import type { Kind } from '../shared/model.ts'

export const icons: Record<Kind, Component> = {
  input: Database,
  filter: Filter,
  distinct: Copy,
  trim: Scissors,
  group: Sigma,
  sort: ArrowUpDown,
  merge: GitMerge,
  limit: Rows3,
  pass: ArrowRight,
}
export const clock = ref(Date.now())
setInterval(() => {
  clock.value = Date.now()
}, 500)
const pad = (x: number) => String(x).padStart(2, '0')
export function at(ms: number | null, date = false) {
  if (ms === null) return '—'
  const d = new Date(ms)
  return (
    (date ? pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' : '') +
    [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join(':')
  )
}
export function elapsed(value: number) {
  const n = Math.max(0, value)
  if (n < 1000) return Math.round(n) + ' ms'
  if (n < 60000) return (n / 1000).toFixed(1) + ' 秒'
  if (n < 3600000) return Math.floor(n / 60000) + ' 分 ' + Math.floor((n / 1000) % 60) + ' 秒'
  return Math.floor(n / 3600000) + ' 时 ' + Math.floor((n / 60000) % 60) + ' 分'
}
export const runCode = (id: number) => '#' + String(id).padStart(4, '0')
export const notice = ref({ message: '', bad: false })
let timeout: number
export function say(message: string, bad = false) {
  notice.value = { message, bad }
  clearTimeout(timeout)
  timeout = window.setTimeout(
    () => {
      notice.value.message = ''
    },
    bad ? 6000 : 3200,
  )
}
export function warn(error: unknown) {
  say(error instanceof Error ? error.message : '操作失败', true)
}
export async function api<T>(path: string, method = 'GET', data?: unknown, key?: string): Promise<T> {
  const response = await fetch('/api/' + path, {
    method,
    headers: {
      'X-Queue-Studio': 'web',
      ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: data !== undefined ? JSON.stringify(data) : undefined,
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || '请求失败')
  return value
}
export function exportJSON(data: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export async function loadText(input: HTMLInputElement) {
  const file = input.files?.[0]
  if (!file) return
  input.value = ''
  if (file.size > 5000000) throw new Error('文件过大，请选择 5 MB 以内的文件')
  return (await file.text()).replace(/^\uFEFF/, '')
}
