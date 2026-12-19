<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ArrowLeft,
  Plus,
  Save,
  Play,
  Trash2,
  Upload,
  FlaskConical,
  Copy,
  AlertCircle,
  ChevronDown,
} from '@lucide/vue'
import {
  types,
  step,
  validate,
  operations,
  aggregates,
  columns,
  levels,
  type Step,
  type Flow,
  type Definition,
  type Row,
  type Kind,
} from '../shared/model.ts'
import { parseData } from '../shared/data.ts'
import { transform } from '../shared/transform.ts'
import { api, loadText, say, warn, icons } from './ui.ts'
import Graph from './Graph.vue'
import DataTable from './DataTable.vue'

const props = defineProps<{ definition: Definition }>()
const emit = defineEmits<{ saved: [id: number, run: boolean] }>()
const flow = ref<Flow>(JSON.parse(JSON.stringify(props.definition.flow)))
const raw = ref(JSON.stringify(flow.value.rows, null, 2))
const selected = ref(flow.value.steps[0].id),
  addType = ref<Kind>('filter')
const current = computed(() => flow.value.steps.find((s) => s.id === selected.value)!)
const dirty = ref(false),
  saving = ref(false),
  error = ref('')
const file = ref<HTMLInputElement>()
const tab = ref<'data' | 'preview'>('data')
const preview = ref<Row[]>(),
  previewName = ref('')
const parsed = computed(() => {
  try {
    return { rows: parseData(raw.value), error: '' }
  } catch (e) {
    return { rows: [] as Row[], error: (e as Error).message }
  }
})
watch(
  [flow, raw],
  () => {
    dirty.value = true
    error.value = ''
    preview.value = undefined
  },
  { deep: true },
)
watch(selected, () => {
  preview.value = undefined
})
const sources = computed(() => {
  const excluded = new Set([selected.value])
  for (let i = 0; i < flow.value.steps.length; i++)
    for (const s of flow.value.steps) if (s.deps.some((d) => excluded.has(d))) excluded.add(s.id)
  return flow.value.steps.filter((s) => !excluded.has(s.id))
})
function outputColumns(id: string, steps: Step[], seen = new Set<string>()): string[] {
  if (seen.has(id)) return []
  seen.add(id)
  const s = steps.find((x) => x.id === id)
  if (!s) return []
  if (s.type === 'input') return columns(parsed.value.rows)
  if (s.type === 'group') return ['dimension', 'key', 'rows', 'value']
  return [...new Set(s.deps.flatMap((d) => outputColumns(d, steps, seen)))]
}
const fields = computed(() => current.value.deps.flatMap((d) => outputColumns(d, flow.value.steps)))
function append() {
  const type = addType.value,
    base = current.value
  const cols = outputColumns(base.id, flow.value.steps)
  const field = cols[0] ?? ''
  const defaults: Partial<Record<Kind, Record<string, string>>> = {
    filter: { field, op: 'exists', value: '' },
    distinct: { field },
    group: { field, op: 'count', measure: cols[1] ?? '' },
    sort: { field, order: 'desc' },
    limit: { limit: '10' },
  }
  const deps = [base.id]
  if (type === 'merge') {
    const extra = [...flow.value.steps].reverse().find((x) => x.id !== base.id)
    if (extra) deps.push(extra.id)
  }
  let i = flow.value.steps.length + 1
  while (flow.value.steps.some((s) => s.id === 'n' + i)) i++
  const node = step(type, types[type], 'n' + i, deps, defaults[type])
  flow.value.steps.push(node)
  selected.value = node.id
}
function remove() {
  const target = current.value
  if (target.type === 'input') return
  const downstream = flow.value.steps.filter((s) => s.deps.includes(target.id))
  if (downstream.length && !confirm('删除节点并将下游连接到它的第一个上游？请检查下游配置。')) return
  const parent = target.deps[0] ?? flow.value.steps[0].id
  downstream.forEach((s) => (s.deps = Array.from(new Set(s.deps.map((k) => (k === target.id ? parent : k))))))
  selected.value = parent
  flow.value.steps = flow.value.steps.filter((s) => s.id !== target.id)
}
function validated() {
  if (parsed.value.error) throw new Error(parsed.value.error)
  return validate({ ...flow.value, rows: parsed.value.rows })
}
function testPreview() {
  try {
    const f = validated()
    const results = new Map<string, Row[]>()
    const required = new Set([selected.value])
    for (const s of [...levels(f.steps).flat()].reverse())
      if (required.has(s.id)) s.deps.forEach((d) => required.add(d))
    for (const node of f.steps) {
      if (!required.has(node.id)) continue
      try {
        results.set(
          node.id,
          transform(node, node.type === 'input' ? [f.rows] : node.deps.map((d) => results.get(d)!)),
        )
      } catch (e) {
        throw new Error(node.name + ' · ' + (e as Error).message)
      }
    }
    preview.value = results.get(selected.value)
    previewName.value = current.value.name
    error.value = ''
    tab.value = 'preview'
  } catch (e) {
    error.value = (e as Error).message
  }
}
async function upload(event: Event) {
  try {
    const text = await loadText(event.target as HTMLInputElement)
    if (text !== undefined) {
      raw.value = text
      tab.value = 'data'
    }
  } catch (e) {
    warn(e)
  }
}
async function save(run = false, copy = false) {
  if (saving.value) return
  saving.value = true
  try {
    const data = validated()
    const existing = props.definition.id && !copy
    if (copy) data.name = data.name.slice(0, 54) + ' 副本'
    const next = await api<Definition>(
      'flows' + (existing ? '/' + props.definition.id : ''),
      existing ? 'PUT' : 'POST',
      { flow: data, version: props.definition.version },
    )
    dirty.value = false
    say('工作流已保存 · v' + next.version)
    emit('saved', next.id, run)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    saving.value = false
  }
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value) {
    event.preventDefault()
    event.returnValue = true
  }
}
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onUnmounted(() => window.removeEventListener('beforeunload', beforeUnload))
defineExpose({ canLeave: () => !dirty.value || confirm('还有未保存的修改，确认离开编辑器？') })
</script>
<template>
  <div class="stack editor">
    <div class="line wrap">
      <div class="inline wrap">
        <a href="#/flows" class="btn square" aria-label="返回工作流"><ArrowLeft /></a>
        <h1>{{ definition.id ? '编辑工作流' : '新建工作流' }}</h1>
        <span v-if="definition.id" class="version">v{{ definition.version }}</span>
        <small v-if="dirty">有未保存的修改</small>
      </div>
      <div class="actions wrap">
        <button v-if="definition.id" @click="save(false, true)" :disabled="saving">
          <Copy />
          另存副本
        </button>
        <button @click="save()" :disabled="saving">
          <Save />
          保存
        </button>
        <button class="primary" @click="save(true)" :disabled="saving">
          <Play />
          保存并运行
        </button>
      </div>
    </div>
    <div class="panel panel-body edit-top">
      <label>
        工作流名称
        <input maxlength="60" v-model="flow.name" />
      </label>
      <label>
        说明
        <input maxlength="240" v-model="flow.description" placeholder="说明用途和预期结果" />
      </label>
    </div>
    <p v-if="error" role="alert" class="warning">
      <AlertCircle />
      {{ error }}
    </p>
    <div class="edit-grid">
      <div class="stack">
        <section class="panel">
          <div class="panel-head">
            <h2>
              节点编排
              <small class="count">{{ flow.steps.length }}/16</small>
            </h2>
            <div class="actions">
              <select v-model="addType" aria-label="要添加的操作">
                <template v-for="(value, t) in types" :key="t">
                  <option v-if="t !== 'input'" :value="t">{{ value }}</option>
                </template>
              </select>
              <button class="primary" :disabled="flow.steps.length >= 16" @click="append">
                <Plus />
                添加节点
              </button>
            </div>
          </div>
          <Graph :nodes="flow.steps" :selected="selected" @select="selected = $event" editable />
          <p class="footnote">选中上游再添加节点。从同一节点添加多个下游即可并行执行。</p>
        </section>
        <section class="panel">
          <nav class="tabs">
            <button :class="{ active: tab === 'data' }" @click="tab = 'data'">
              输入数据
              <small>{{ parsed.rows.length }} 行</small>
            </button>
            <button :class="{ active: tab === 'preview' }" @click="testPreview">
              <FlaskConical />
              试算所选节点
            </button>
          </nav>
          <div class="panel-body stack" v-if="tab === 'data'">
            <div class="line wrap">
              <small>UTF-8 CSV 或 JSON 数组 · 最多 5,000 行</small>
              <input
                type="file"
                hidden
                ref="file"
                accept=".csv,.json,text/csv,application/json"
                @change="upload"
              />
              <button class="sm" @click="file?.click()">
                <Upload />
                导入文件
              </button>
            </div>
            <textarea v-model="raw" spellcheck="false" rows="8" aria-label="输入数据" class="mono"></textarea>
            <p class="warning" v-if="parsed.error">{{ parsed.error }}</p>
            <small v-else>可用列 · {{ columns(parsed.rows).join('、') }}</small>
          </div>
          <div v-else class="panel-body stack">
            <small>仅试算数据变换，跳过等待、超时和故障模拟，不会创建运行记录。</small>
            <template v-if="preview">
              <b>{{ previewName }} · 共 {{ preview.length }} 行，最多预览 20 行</b>
              <DataTable :columns="columns(preview)" :rows="preview.slice(0, 20)" />
            </template>
            <button v-else @click="testPreview">配置已修改，重新试算</button>
          </div>
        </section>
      </div>
      <section class="panel inspector">
        <header class="panel-head">
          <h2 class="inline">
            <span :class="['type-icon', current.type]"><component :is="icons[current.type]" /></span>
            {{ types[current.type] }}
          </h2>
          <button class="bare square danger" title="删除节点" v-if="current.type !== 'input'" @click="remove">
            <Trash2 />
          </button>
        </header>
        <div class="panel-body form-stack">
          <label>
            节点名称
            <input v-model="current.name" maxlength="40" />
          </label>
          <fieldset v-if="current.type === 'merge'">
            <legend>选择至少两个上游</legend>
            <label v-for="s in sources" :key="s.id" class="check">
              <input type="checkbox" v-model="current.deps" :value="s.id" />
              {{ s.name }}
            </label>
            <small>按勾选顺序纵向合并数据行。</small>
          </fieldset>
          <label v-else-if="current.type !== 'input'">
            上游节点
            <select v-model="current.deps[0]">
              <option v-for="s in sources" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <p v-else class="hint">在「输入数据」中粘贴 CSV、JSON 或导入文件。这里的数据会随版本保存。</p>
          <datalist id="field-list"><option v-for="col in fields" :key="col" :value="col"></option></datalist>
          <label v-if="['filter', 'sort', 'distinct', 'group'].includes(current.type)">
            {{ current.type === 'group' ? '分组列' : '列名' }}
            <input v-model="current.config.field" list="field-list" placeholder="选择或填写列名" />
          </label>
          <template v-if="current.type === 'filter'">
            <label>
              判断条件
              <select v-model="current.config.op">
                <option v-for="(s, key) in operations" :key="key" :value="key">{{ s }}</option>
              </select>
            </label>
            <label v-if="current.config.op !== 'exists'">
              比较值
              <input v-model="current.config.value" />
            </label>
          </template>
          <template v-if="current.type === 'group'">
            <label>
              聚合方式
              <select v-model="current.config.op">
                <option v-for="(s, key) in aggregates" :key="key" :value="key">{{ s }}</option>
              </select>
            </label>
            <label v-if="current.config.op !== 'count'">
              数值列
              <input list="field-list" v-model="current.config.measure" />
            </label>
            <small>输出列为 dimension、key、rows 和 value。</small>
          </template>
          <label v-if="current.type === 'sort'">
            方向
            <select v-model="current.config.order">
              <option value="asc">升序</option>
              <option value="desc">降序</option>
            </select>
          </label>
          <label v-if="current.type === 'limit'">
            保留行数
            <input type="text" inputmode="numeric" v-model="current.config.limit" />
          </label>
          <details open>
            <summary class="line">
              执行与重试
              <ChevronDown />
            </summary>
            <div class="two-cols">
              <label>
                超时（ms）
                <input v-model.number="current.timeout" type="number" min="100" max="120000" />
              </label>
              <label>
                等待（ms）
                <input v-model.number="current.delay" type="number" min="0" max="60000" />
              </label>
              <label>
                最多重试
                <input v-model.number="current.retries" type="number" min="0" max="5" />
              </label>
              <label>
                初始退避（ms）
                <input v-model.number="current.backoff" type="number" min="100" max="60000" />
              </label>
            </div>
          </details>
          <label>
            模拟前几次失败
            <input type="number" min="0" max="6" v-model.number="current.failFirst" />
          </label>
          <small>填 0 关闭模拟。大于重试次数时，该节点会耗尽所有尝试。</small>
        </div>
      </section>
    </div>
  </div>
</template>
