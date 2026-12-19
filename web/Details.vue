<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowLeft,
  Pause,
  Play,
  Square,
  RotateCcw,
  Download,
  CircleAlert,
  ClipboardList,
  ChartGantt,
  Table2,
  Settings2,
  ExternalLink,
  GitCompareArrows,
} from '@lucide/vue'
import {
  done,
  types,
  operations,
  aggregates,
  type RunDetails,
  type Job,
  type Result,
} from '../shared/model.ts'
import { api, at, clock, elapsed, runCode, say, warn, icons } from './ui.ts'
import Graph from './Graph.vue'
import Badge from './Badge.vue'
import DataTable from './DataTable.vue'
import Compare from './Compare.vue'

const props = defineProps<{ detail: RunDetails; initial?: string }>()
const emit = defineEmits<{ changed: []; duplicate: [] }>()
const run = computed(() => props.detail.run)
const nodes = computed(() => props.detail.jobs)
const choose = () =>
  nodes.value.find((j) => j.id === props.initial) ??
  nodes.value.find((j) => j.status === 'failed') ??
  nodes.value.find((j) => ['running', 'retry'].includes(j.status)) ??
  nodes.value.at(-1)!
const selected = ref(choose().id)
const job = computed(() => nodes.value.find((j) => j.id === selected.value) ?? choose())
const result = ref<Result>(),
  error = ref(''),
  busy = ref(false)
const url = computed(() => `runs/${run.value.id}/results/${job.value.id}`)
const panel = ref<'output' | 'events' | 'timeline' | 'config' | 'compare'>('output')
const showNode = (id: string) => {
  selected.value = id
  panel.value = 'output'
}
watch(
  [url, () => job.value.status],
  async ([path, status], _, cleanup) => {
    let valid = true
    cleanup(() => {
      valid = false
    })
    error.value = ''
    result.value = undefined
    if (status !== 'succeeded') return
    try {
      const next = await api<Result>(String(path))
      if (valid) result.value = next
    } catch (e) {
      if (valid) error.value = (e as Error).message
    }
  },
  { immediate: true },
)
async function act(action: string, bypass = false) {
  if (action === 'cancel' && !confirm('取消本次运行的所有未完成节点？已完成的结果将保留。')) return
  busy.value = true
  try {
    await api('runs/' + run.value.id + '/' + action, 'POST', { bypass })
    say(action === 'retry' ? '已保留成功结果，重新调度失败分支' : '运行状态已更新')
    emit('changed')
  } catch (e) {
    warn(e)
  } finally {
    busy.value = false
  }
}
const injected = computed(() =>
  nodes.value.some((x) => x.status === 'failed' && x.error?.includes('模拟故障')),
)
const params = computed(() => {
  const { field, op, value, measure, limit, order } = job.value.config
  return [
    field,
    operations[op] ?? aggregates[op],
    value,
    measure,
    limit,
    order === 'asc' ? '升序' : order === 'desc' ? '降序' : '',
  ]
    .filter(Boolean)
    .join(' · ')
})
interface Span {
  id: string
  start: number
  end: number | null
  state: string
}
const traces = computed(() => {
  const spans: Span[] = [],
    running = new Map<string, Span>()
  for (const e of [...props.detail.events].reverse()) {
    if (e.kind === 'cancelled') {
      running.forEach((s) => {
        s.state = 'cancelled'
        s.end = e.at
      })
      running.clear()
    }
    if (!e.step) continue
    if (e.kind === 'started') {
      const span = { id: e.step, start: e.at, end: null, state: 'running' }
      spans.push(span)
      running.set(e.step, span)
    } else if (['retry', 'error', 'success'].includes(e.kind)) {
      const span = running.get(e.step)
      if (span) {
        span.end = e.at
        span.state = e.kind === 'success' ? 'succeeded' : e.kind === 'retry' ? 'retry' : 'failed'
        running.delete(e.step)
      }
    }
  }
  const start = run.value.started ?? run.value.created,
    end = run.value.ended ?? clock.value
  const duration = Math.max(1, end - start)
  return nodes.value.map((n) => ({
    n,
    bars: spans
      .filter((s) => s.id === n.id)
      .map((s) => ({
        left: (100 * (s.start - start)) / duration + '%',
        width: Math.max(0.45, (100 * ((s.end ?? clock.value) - s.start)) / duration) + '%',
        label: at(s.start) + ' · ' + elapsed((s.end ?? clock.value) - s.start),
        state: s.state,
      })),
  }))
})
const duration = (j: Job) => (j.started === null ? '—' : elapsed((j.ended ?? clock.value) - j.started))
</script>
<template>
  <div class="stack">
    <div class="line wrap">
      <div class="inline wrap">
        <a class="btn square" href="#/" aria-label="返回运行中心"><ArrowLeft /></a>
        <h1>{{ run.name }}</h1>
        <span class="mono dim">{{ runCode(run.id) }}</span>
        <Badge :status="run.status" />
      </div>
      <div class="actions wrap">
        <template v-if="!done(run.status)">
          <button :disabled="busy" v-if="run.status === 'paused'" @click="act('resume')">
            <Play />
            继续运行
          </button>
          <button :disabled="busy" v-else @click="act('pause')">
            <Pause />
            暂停运行
          </button>
          <button :disabled="busy" class="danger" @click="act('cancel')">
            <Square />
            取消运行
          </button>
        </template>
        <template v-if="run.status === 'failed'">
          <button :disabled="busy" @click="act('retry')">
            <RotateCcw />
            重试失败分支
          </button>
          <button v-if="injected" class="primary" :disabled="busy" @click="act('retry', true)">
            <Play />
            排除模拟故障并续跑
          </button>
        </template>
        <button v-else-if="done(run.status)" @click="emit('duplicate')">
          <Play />
          再次运行
        </button>
      </div>
    </div>
    <section class="panel">
      <header class="run-meta">
        <div>
          <small>工作流版本</small>
          <b>v{{ run.version }} · {{ run.origin }}</b>
        </div>
        <div>
          <small>创建时间</small>
          <b>{{ at(run.created, true) }}</b>
        </div>
        <div>
          <small>优先级</small>
          <b>{{ run.priority }} / 9</b>
        </div>
        <div>
          <small>节点完成</small>
          <b>{{ run.completed }} / {{ run.total }}</b>
        </div>
        <div>
          <small>自动重试</small>
          <b>{{ run.retries }} 次</b>
        </div>
        <div>
          <small>运行耗时</small>
          <b>{{ run.started === null ? '—' : elapsed((run.ended ?? clock) - run.started) }}</b>
        </div>
      </header>
      <p class="warning" v-if="run.status === 'failed'">
        <CircleAlert />
        失败节点已停止自动重试。续跑时将复用已完成节点的输出。{{
          injected ? '本次失败由演示工作流中的故障注入触发。' : ''
        }}
      </p>
      <p class="warning" v-else-if="run.status === 'paused'">已暂停领取新节点，正在执行的节点将继续。</p>
      <p class="warning" v-else-if="run.status === 'queued' && run.due > clock">
        预计 {{ at(run.due, true) }} 开始调度，剩余 {{ elapsed(run.due - clock) }}
      </p>
      <Graph :nodes="nodes" :selected="job.id" @select="showNode" />
    </section>
    <section class="panel">
      <nav class="tabs">
        <button :class="{ active: panel === 'output' }" @click="panel = 'output'">
          <Table2 />
          节点输出
        </button>
        <button :class="{ active: panel === 'timeline' }" @click="panel = 'timeline'">
          <ChartGantt />
          执行时间线
        </button>
        <button :class="{ active: panel === 'compare' }" @click="panel = 'compare'">
          <GitCompareArrows />
          对比运行
        </button>
        <button :class="{ active: panel === 'events' }" @click="panel = 'events'">
          <ClipboardList />
          事件记录
          <small>{{ detail.events.length }}</small>
        </button>
        <button :class="{ active: panel === 'config' }" @click="panel = 'config'">
          <Settings2 />
          节点配置
        </button>
      </nav>
      <Compare v-if="panel === 'compare'" :detail="detail" :initial="job.id" />
      <div v-else-if="panel === 'events'" class="eventlog">
        <div v-for="e in detail.events" :key="e.id" class="event">
          <time class="mono">{{ at(e.at) }}.{{ String(e.at % 1000).padStart(3, '0') }}</time>
          <i :class="e.kind"></i>
          <button type="button" v-if="e.step" class="bare" @click="showNode(e.step)">
            {{ e.message }}
            <ExternalLink />
          </button>
          <b v-else>{{ e.message }}</b>
        </div>
        <p v-if="detail.events.length === 500" class="dim">仅显示最近 500 条事件。</p>
      </div>
      <div v-else-if="panel === 'timeline'" class="panel-body timeline">
        <div class="line">
          <small>每个色块代表一次执行尝试</small>
          <small>
            含等待时间 · {{ run.started ? elapsed((run.ended ?? clock) - run.started) : '尚未启动' }}
          </small>
        </div>
        <div v-for="row in traces" :key="row.n.id" class="trace">
          <button class="bare" @click="showNode(row.n.id)" :title="row.n.name">{{ row.n.name }}</button>
          <div class="bars">
            <i
              v-for="(bar, i) in row.bars"
              :key="i"
              :title="bar.label"
              :class="bar.state"
              :style="{ left: bar.left, width: bar.width }"
            ></i>
          </div>
          <small>{{ duration(row.n) }}</small>
        </div>
        <div class="actions wrap">
          <Badge status="succeeded" />
          <Badge status="running" />
          <Badge status="retry" />
          <Badge status="failed" />
        </div>
      </div>
      <div v-else class="panel-body stack">
        <div class="line wrap">
          <div class="inline wrap">
            <span :class="['type-icon', job.type]"><component :is="icons[job.type]" /></span>
            <h2>{{ job.name }}</h2>
            <Badge :status="job.status" />
            <small>
              第 {{ job.cycle }} 轮 · 尝试 {{ job.attempt }}/{{ job.retries + 1 }} · {{ duration(job) }}
            </small>
          </div>
          <div v-if="panel === 'output' && result" class="actions">
            <small>共 {{ result.total }} 行{{ result.total > 100 ? '，预览前 100 行' : '' }}</small>
            <a class="btn sm" :href="'/api/' + url + '?format=csv'" download>
              <Download />
              CSV
            </a>
            <a class="btn sm" :href="'/api/' + url + '?format=json'" download>
              <Download />
              JSON
            </a>
          </div>
        </div>
        <div v-if="panel === 'config'" class="config-list">
          <div>
            <small>处理方式</small>
            {{ types[job.type] }} {{ params }}
          </div>
          <div>
            <small>工作进程</small>
            {{ job.worker ?? '尚未分配' }}
          </div>
          <div>
            <small>执行超时</small>
            {{ elapsed(job.timeout) }}
          </div>
          <div>
            <small>等待时间</small>
            {{ elapsed(job.delay) }}
          </div>
          <div>
            <small>初始退避</small>
            {{ elapsed(job.backoff) }}
          </div>
          <div>
            <small>模拟失败</small>
            {{ job.bypass ? '本轮已关闭' : job.failFirst + ' 次' }}
          </div>
        </div>
        <DataTable v-else-if="result" :rows="result.rows" :columns="result.columns" />
        <div v-else class="empty">
          {{
            error ||
            job.error ||
            (job.status === 'skipped'
              ? '有上游节点执行失败，本节点已跳过。'
              : job.status === 'succeeded'
                ? '正在读取结果…'
                : '暂无输出，请点击已成功的节点查看结果。')
          }}
        </div>
      </div>
    </section>
  </div>
</template>
