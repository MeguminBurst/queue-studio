<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, watch } from 'vue'
import {
  LayoutDashboard,
  Workflow,
  CalendarClock,
  CircleAlert,
  Settings2,
  Pause,
  Play,
  Plus,
  Menu,
  ChevronRight,
  ChevronDown,
  CircleCheck,
  Layers,
  Clock3,
  Activity,
  ArrowUpRight,
  HardDrive,
  Server,
  Terminal,
  X,
  Check,
  RefreshCw,
  Network,
  Timer,
} from '@lucide/vue'
import { type Overview, type RunDetails, type Definition } from '../shared/model.ts'
import { blank } from '../shared/templates.ts'
import { api, at, clock, elapsed, notice, runCode, say, warn } from './ui.ts'
import Badge from './Badge.vue'
import History from './History.vue'
import Graph from './Graph.vue'
import Details from './Details.vue'
import Editor from './Editor.vue'
import Flows from './Flows.vue'
import Plans from './Plans.vue'
import Launch from './Launch.vue'

const nav = [
  { id: 'home', label: '运行中心', icon: LayoutDashboard },
  { id: 'flows', label: '工作流', icon: Workflow },
  { id: 'plans', label: '定时计划', icon: CalendarClock },
  { id: 'failed', label: '异常处理', icon: CircleAlert },
  { id: 'settings', label: '调度设置', icon: Settings2 },
]
const current = ref(''),
  page = ref(1),
  search = ref(''),
  filter = ref(''),
  focusId = ref(0)
const menu = ref(false),
  connected = ref(false),
  loadError = ref(''),
  busy = ref(false)
const overview = ref<Overview>(),
  detail = ref<RunDetails>(),
  definition = ref<Definition>(),
  draft = ref<Definition>()
const editor = ref<InstanceType<typeof Editor>>()
const launch = ref<{ id?: number; periodic: boolean }>()
const parts = computed(() => current.value.replace(/^#\/?/, '').split('/'))
const route = computed(() => parts.value[0] || 'home')
const navId = computed(() =>
  route.value === 'run' ? 'home' : ['new', 'edit', 'draft'].includes(route.value) ? 'flows' : route.value,
)
const title = computed(() => nav.find((x) => x.id === navId.value)?.label ?? '运行中心')
const active = computed(() => overview.value?.flows.filter((f) => !f.archived) ?? [])
const featured = computed(() => detail.value?.run)
const stats = computed(() => {
  const d = overview.value!
  const totals = Object.values(d.stats).reduce((a, b) => a + b, 0)
  const finished = d.stats.succeeded + d.stats.failed
  return [
    {
      label: '累计运行',
      n: totals,
      icon: Layers,
      color: 'violet',
      hint: '共 ' + active.value.length + ' 个工作流',
      status: '',
    },
    {
      label: '运行中',
      n: d.stats.running,
      icon: Activity,
      color: 'blue',
      hint: '排队 ' + d.stats.queued + ' · 暂停 ' + d.stats.paused,
      status: 'running',
    },
    {
      label: '已成功',
      n: d.stats.succeeded,
      icon: CircleCheck,
      color: 'teal',
      hint: '成功率 ' + (finished ? Math.round((d.stats.succeeded / finished) * 1000) / 10 + '%' : '—'),
      status: 'succeeded',
    },
    {
      label: '待处理失败',
      n: d.stats.failed,
      icon: CircleAlert,
      color: 'coral',
      hint: d.retrying + ' 个节点等待重试',
      status: 'failed',
    },
  ]
})
const state = computed(() =>
  !connected.value
    ? '连接中断'
    : overview.value?.paused
      ? '调度已暂停'
      : overview.value?.online
        ? '调度正常'
        : '等待工作进程',
)
let generation = 0,
  routeSeq = 0,
  timer: number,
  refreshTimer: number
let source: EventSource
async function refresh() {
  const seq = ++generation
  const query = new URLSearchParams({
    q: search.value,
    status: route.value === 'failed' ? 'failed' : filter.value,
    page: String(page.value),
  })
  try {
    const data = await api<Overview>('overview?' + query)
    if (seq !== generation) return
    const id =
      route.value === 'run'
        ? Number(parts.value[1])
        : route.value === 'home'
          ? focusId.value || data.runs[0]?.id
          : 0
    const next = id ? await api<RunDetails>('runs/' + id) : undefined
    if (seq !== generation) return
    overview.value = data
    detail.value = next
    loadError.value = ''
  } catch (e) {
    if (seq === generation) loadError.value = (e as Error).message
  }
}
function soon() {
  clearTimeout(refreshTimer)
  refreshTimer = window.setTimeout(refresh, 70)
}
async function navigate() {
  const dest = location.hash || '#/'
  if (dest === current.value) return
  if (editor.value && !editor.value.canLeave()) {
    history.replaceState(null, '', current.value)
    return
  }
  const seq = ++routeSeq
  current.value = dest
  menu.value = false
  launch.value = undefined
  search.value = ''
  filter.value = ''
  page.value = 1
  focusId.value = 0
  detail.value = undefined
  definition.value = undefined
  window.scrollTo(0, 0)
  document.title = title.value + ' · Queue Studio'
  if (
    !['home', 'flows', 'new', 'draft', 'edit', 'plans', 'failed', 'settings', 'run'].includes(route.value) ||
    (['run', 'edit'].includes(route.value) && !/^[1-9]\d*$/.test(parts.value[1] ?? ''))
  ) {
    location.replace('#/')
    return
  }
  if (route.value === 'new') definition.value = { id: 0, version: 0, updated: 0, flow: blank() }
  if (route.value === 'draft') {
    if (!draft.value) {
      location.replace('#/flows')
      return
    }
    definition.value = draft.value
  }
  void refresh()
  if (route.value === 'edit') {
    try {
      const val = await api<Definition>('flows/' + parts.value[1])
      if (routeSeq === seq) definition.value = val
    } catch (e) {
      if (routeSeq === seq) {
        warn(e)
        location.hash = '/flows'
      }
    }
  }
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') menu.value = false
}
onMounted(() => {
  window.addEventListener('hashchange', navigate)
  window.addEventListener('keydown', keydown)
  void navigate()
  source = new EventSource('/api/events')
  source.onopen = () => {
    connected.value = true
  }
  source.onerror = () => {
    connected.value = false
  }
  source.onmessage = soon
  timer = window.setInterval(refresh, 5000)
})
onUnmounted(() => {
  source.close()
  clearInterval(timer)
  clearTimeout(refreshTimer)
  window.removeEventListener('hashchange', navigate)
  window.removeEventListener('keydown', keydown)
})
watch([filter, search], () => {
  page.value = 1
  focusId.value = 0
  soon()
})
function filterRuns(status: string) {
  filter.value = filter.value === status ? '' : status
  search.value = ''
}
function openRun(id: number) {
  location.hash = '/run/' + id
}
function historyPage(n: number) {
  page.value = n
  focusId.value = 0
  void refresh()
}
function start(id?: number, periodic = false) {
  if (!active.value.length) {
    say('请先创建或还原一个工作流', true)
    return
  }
  if (id && !active.value.some((f) => f.id === id)) {
    say('工作流已归档，请先还原', true)
    return
  }
  launch.value = { id, periodic }
}
function created(id: number, plan: boolean) {
  launch.value = undefined
  if (plan) {
    void refresh()
    return
  }
  location.hash = '/run/' + id
  void refresh()
}
async function saveSettings(data: { paused?: boolean; concurrency?: number }) {
  busy.value = true
  try {
    await api('settings', 'PATCH', data)
    say('已更新调度设置')
    await refresh()
  } catch (e) {
    warn(e)
  } finally {
    busy.value = false
  }
}
async function saved(id: number, run: boolean) {
  draft.value = undefined
  location.hash = '/flows'
  if (run) {
    const data = await api<Overview>('overview')
    overview.value = data
    if (location.hash === '#/flows') start(id)
  }
}
function openDraft(d: Definition) {
  draft.value = d
  location.hash = '/draft'
}
function pickFeatured(event: Event) {
  focusId.value = Number((event.target as HTMLSelectElement).value)
  void refresh()
}
function goNode(id: string) {
  location.hash = '/run/' + featured.value?.id + '/' + id
}
</script>

<template>
  <div class="shell">
    <div v-if="menu" class="shade" @click="menu = false"></div>
    <aside :class="{ open: menu }">
      <a class="brand" href="#/" @click="menu = false">
        <img src="/mark.svg" alt="" />
        Queue Studio
      </a>
      <div class="side-label">工作空间</div>
      <nav class="side-nav">
        <a
          v-for="item in nav"
          :key="item.id"
          :href="item.id === 'home' ? '#/' : '#/' + item.id"
          @click="menu = false"
          :class="{ active: navId === item.id }"
        >
          <component :is="item.icon" />
          {{ item.label }}
          <span v-if="item.id === 'failed' && overview?.stats.failed" class="failure-count">
            {{ overview.stats.failed }}
          </span>
        </a>
      </nav>
      <div class="spacer"></div>
      <a v-if="overview" class="worker-card" href="#/settings" @click="menu = false">
        <div class="line">
          <span class="inline">
            <Server />
            工作进程
          </span>
          <span>{{ overview.online }} 在线</span>
        </div>
        <div class="slots">
          <i v-for="i in overview.concurrency" :key="i" :class="{ busy: i <= overview.busy }"></i>
        </div>
        <div class="line">
          <small>并发占用</small>
          <b>{{ overview.busy }} / {{ overview.concurrency }}</b>
        </div>
      </a>
      <footer class="side-bottom">
        <HardDrive />
        本地工作区
        <small>v0.1.0</small>
      </footer>
    </aside>
    <div class="main">
      <header class="topbar">
        <div class="inline">
          <button class="mobile bare square" aria-label="打开菜单" @click="menu = true"><Menu /></button>
          <span class="crumb">
            <Network />
            工作空间
            <ChevronRight />
          </span>
          <b>{{ title }}</b>
          <span :class="['connection', { off: !connected || !overview?.online || overview?.paused }]">
            <i></i>
            {{ state }}
          </span>
        </div>
        <div v-if="overview" class="actions">
          <button :disabled="busy" class="pause-global" @click="saveSettings({ paused: !overview.paused })">
            <Play v-if="overview.paused" />
            <Pause v-else />
            {{ overview.paused ? '恢复调度' : '暂停调度' }}
          </button>
          <button v-if="!['edit', 'draft', 'new'].includes(route)" class="primary" @click="start()">
            <Plus />
            发起运行
          </button>
        </div>
      </header>
      <main class="stack">
        <div v-if="loadError" class="warning line">
          <span>载入失败 · {{ loadError }}</span>
          <button @click="refresh">
            <RefreshCw />
            重试
          </button>
        </div>
        <template v-if="overview">
          <p class="warning" v-if="overview.paused">全局调度已暂停。当前节点执行结束后，将等待恢复调度。</p>
          <p class="warning" v-else-if="!overview.online">
            未检测到活动工作进程。新任务将留在队列，等待工作进程连接。
          </p>
          <header v-if="!['run', 'new', 'edit', 'draft'].includes(route)" class="line heading wrap">
            <h1>{{ title }}</h1>
            <span class="inline dim live-time">
              <Clock3 />
              本地时间
              <span class="mono">{{ at(clock) }}</span>
            </span>
          </header>
          <template v-if="route === 'home'">
            <div class="metrics">
              <button
                v-for="m in stats"
                :key="m.label"
                class="metric panel"
                :class="{ chosen: filter && filter === m.status }"
                @click="filterRuns(m.status)"
              >
                <div>
                  <small>{{ m.label }}</small>
                  <strong>{{ m.n }}</strong>
                  <span>{{ m.hint }}</span>
                </div>
                <span :class="['tile-icon', m.color]"><component :is="m.icon" /></span>
              </button>
            </div>
            <section class="panel focus" v-if="featured && detail">
              <header class="panel-head">
                <div class="inline wrap">
                  <h2>运行拓扑</h2>
                  <span class="divider"></span>
                  <div class="graph-choice">
                    <b>{{ featured.name }}</b>
                    <span class="mono dim">{{ runCode(featured.id) }}</span>
                    <ChevronDown />
                    <select aria-label="切换运行拓扑" :value="featured.id" @change="pickFeatured">
                      <option v-for="r in overview.runs" :key="r.id" :value="r.id">
                        {{ r.name }} {{ runCode(r.id) }}
                      </option>
                    </select>
                  </div>
                  <Badge :status="featured.status" />
                </div>
                <a :href="'#/run/' + featured.id" class="link inline">
                  查看详情
                  <ArrowUpRight />
                </a>
              </header>
              <Graph :nodes="detail.jobs" @select="goNode" />
              <footer class="graph-foot line wrap">
                <div class="inline wrap">
                  <span class="inline">
                    <Timer />
                    {{
                      featured.started ? elapsed((featured.ended ?? clock) - featured.started) : '尚未启动'
                    }}
                  </span>
                  <span>完成 {{ featured.completed }}/{{ featured.total }} 个节点</span>
                  <span>重试 {{ featured.retries }} 次</span>
                </div>
                <button class="bare" @click="start(featured.flowId)">
                  <Play />
                  再次运行
                </button>
              </footer>
            </section>
          </template>
          <p v-if="route === 'failed'" class="hint">
            进入失败记录，检查出错的节点与上游数据。修复模拟故障后，可沿用成功分支的输出继续执行。
          </p>
          <History
            v-if="route === 'home' || route === 'failed'"
            :data="overview"
            v-model:search="search"
            v-model:filter="filter"
            :failed="route === 'failed'"
            @page="historyPage"
            @open="openRun"
          />
          <Details
            v-if="route === 'run' && detail"
            :key="current"
            :detail="detail"
            :initial="parts[2]"
            @changed="refresh"
            @duplicate="start(detail.run.flowId)"
          />
          <Flows
            v-if="route === 'flows'"
            :flows="overview.flows"
            @changed="refresh"
            @launch="start"
            @draft="openDraft"
          />
          <Editor v-if="definition" ref="editor" :definition="definition" @saved="saved" />
          <Plans
            v-if="route === 'plans'"
            :plans="overview.schedules"
            @create="start(undefined, true)"
            @changed="refresh"
          />
          <template v-if="route === 'settings'">
            <section class="panel panel-body stack">
              <div class="line wrap">
                <h2>全局并发上限</h2>
                <span class="dim">执行中 {{ overview.busy }} / {{ overview.concurrency }}</span>
              </div>
              <div class="actions concurrency">
                <button
                  v-for="i in 8"
                  :key="i"
                  :disabled="busy"
                  :class="{ primary: i === overview.concurrency }"
                  @click="saveSettings({ concurrency: i })"
                >
                  {{ i }}
                </button>
              </div>
              <p class="dim">所有连接同一数据库的工作进程共享上限。降低上限不会打断已领取的节点。</p>
            </section>
            <section class="panel">
              <header class="panel-head">
                <h2>
                  工作进程
                  <small class="count">{{ overview.online }}</small>
                </h2>
                <small>每秒心跳 · 租约 6.5 秒</small>
              </header>
              <div class="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>进程名称</th>
                      <th>执行中</th>
                      <th>最近心跳</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="w in overview.workers" :key="w.name">
                      <td class="mono">{{ w.name }}</td>
                      <td>{{ w.busy }} 个节点</td>
                      <td>{{ at(w.seen, true) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p class="footnote">
                进程失联后，未完成的节点会在租约到期时消耗一次尝试，并按剩余重试次数决定是否重新排队。
              </p>
            </section>
            <div class="panel panel-body stack">
              <h2 class="inline">
                <Terminal />
                独立工作进程
              </h2>
              <p class="dim">在项目目录的另一个终端启动，使用与服务端相同的数据库路径。</p>
              <code>node server/main.ts --worker --db data/workspace.sqlite</code>
              <small>命令示例使用默认数据库。当前版本面向本机使用，数据和版本记录保存在 SQLite 中。</small>
            </div>
          </template>
          <Launch
            v-if="launch"
            :initial="launch.id"
            :periodic="launch.periodic"
            :flows="active"
            @close="launch = undefined"
            @created="created"
          />
        </template>
        <div v-else-if="!loadError" class="empty">
          <RefreshCw class="spin" />
          正在连接本地服务
        </div>
      </main>
    </div>
    <div v-if="notice.message" role="status" class="toast" :class="{ bad: notice.bad }">
      <CircleAlert v-if="notice.bad" />
      <Check v-else />
      {{ notice.message }}
      <button class="bare square" aria-label="关闭提示" @click="notice.message = ''"><X /></button>
    </div>
  </div>
</template>
