<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowRight, RefreshCw } from '@lucide/vue'
import type { Run, RunDetails } from '../shared/model.ts'
import type { Comparison } from '../shared/compare.ts'
import { at, api, runCode, elapsed } from './ui.ts'

const props = defineProps<{ detail: RunDetails; initial: string }>()
const peers = ref<Run[]>([]),
  id = ref<number>(),
  step = ref(''),
  key = ref('')
const base = ref<RunDetails>(),
  diff = ref<Comparison>(),
  error = ref(''),
  loading = ref(true)
const current = computed(() => props.detail.run)
const shared = computed(() =>
  props.detail.jobs.filter(
    (j) =>
      j.status === 'succeeded' && base.value?.jobs.some((n) => n.id === j.id && n.status === 'succeeded'),
  ),
)
const runLabel = (r: Run) => runCode(r.id) + ' · v' + r.version + ' · ' + at(r.created, true)
function timing(r: Run) {
  return r.started !== null ? elapsed((r.ended ?? Date.now()) - r.started) : '—'
}
async function load() {
  loading.value = true
  error.value = ''
  try {
    peers.value = await api<Run[]>(`runs/${current.value.id}/peers`)
    id.value = peers.value[0]?.id
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}
onMounted(load)
watch(id, async (n, _, cleanup) => {
  let alive = true
  cleanup(() => {
    alive = false
  })
  base.value = undefined
  step.value = ''
  key.value = ''
  diff.value = undefined
  error.value = ''
  if (!n) return
  try {
    const data = await api<RunDetails>('runs/' + n)
    if (!alive) return
    base.value = data
    step.value = shared.value.find((s) => s.id === props.initial)?.id ?? shared.value.at(-1)?.id ?? ''
  } catch (e) {
    if (alive) error.value = (e as Error).message
  }
})
watch(step, () => {
  key.value = ''
})
watch([step, key, id], async ([node, k, n], _, cleanup) => {
  let alive = true
  cleanup(() => {
    alive = false
  })
  error.value = ''
  if (!node || !n) return
  try {
    const next = await api<Comparison>(
      `runs/${current.value.id}/compare/${n}/${node}?key=${encodeURIComponent(k)}`,
    )
    if (alive) diff.value = next
  } catch (e) {
    if (alive) {
      error.value = (e as Error).message
      diff.value = undefined
    }
  }
})
const kinds = { changed: '修改', added: '新增', removed: '移除' }
</script>
<template>
  <div class="panel-body stack comparison">
    <p v-if="error" class="warning">{{ error }}</p>
    <div v-if="!peers.length" class="empty">
      {{
        loading ? '正在查找历史记录…' : '这个工作流还没有其他成功运行。再运行一次后，可按节点比较两次的输出。'
      }}
      <button class="sm" @click="load">
        <RefreshCw />
        重新查找
      </button>
    </div>
    <template v-else>
      <div class="compare-inputs">
        <label>
          基准运行
          <select v-model="id">
            <option v-for="r in peers" :key="r.id" :value="r.id">{{ runLabel(r) }}</option>
          </select>
        </label>
        <label>
          共同完成的节点
          <select v-model="step">
            <option v-for="node in shared" :key="node.id" :value="node.id">
              {{ node.name }} · {{ node.id }}
            </option>
          </select>
        </label>
        <label>
          对齐方式
          <select v-model="key">
            <option value="">按行号</option>
            <option v-for="k in diff?.keys" :key="k" :value="k">按唯一列 {{ k }}</option>
          </select>
        </label>
      </div>
      <div v-if="base" class="inline wrap hint">
        <b>
          {{ runCode(base.run.id) }} · v{{ base.run.version }} · {{ timing(base.run) }} · 重试
          {{ base.run.retries }} 次
        </b>
        <ArrowRight />
        <b>
          {{ runCode(current.id) }} · v{{ current.version }} · {{ timing(current) }} · 重试
          {{ current.retries }} 次
        </b>
      </div>
      <p v-if="base && !shared.length" class="dim">没有可以对比的已完成节点。</p>
      <template v-if="diff && step">
        <div class="inline wrap diff-counts">
          <b>{{ diff.before }} 行 → {{ diff.after }} 行</b>
          <span class="badge succeeded">新增 {{ diff.added }}</span>
          <span class="badge failed">移除 {{ diff.removed }}</span>
          <span class="badge retry">修改 {{ diff.changed }}</span>
          <span class="badge">不变 {{ diff.unchanged }}</span>
        </div>
        <div v-if="diff.samples.length" class="data-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>{{ key || '行' }}</th>
                <th>变化</th>
                <th>基准输出</th>
                <th>本次输出</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(s, i) in diff.samples" :key="i">
                <td>{{ JSON.stringify(s.key) }}</td>
                <td>{{ kinds[s.kind] }} {{ s.fields.join(', ') }}</td>
                <td class="mono">{{ s.before ? JSON.stringify(s.before) : '—' }}</td>
                <td class="mono">{{ s.after ? JSON.stringify(s.after) : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="hint">所选节点输出一致。</p>
        <small>
          按节点 ID 对比，展示前 20 处差异。排序可能改变行号，优先选择两次结果中都唯一且非空的列。仅列出最近
          50 次成功运行。
        </small>
      </template>
    </template>
  </div>
</template>
