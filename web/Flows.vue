<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  Play,
  ArrowRight,
  Archive,
  ArchiveRestore,
  Download,
  Copy,
  SquarePen,
  Upload,
  Plus,
  Layers,
} from '@lucide/vue'
import { type FlowBrief, type Definition, validate } from '../shared/model.ts'
import { api, loadText, exportJSON, warn, at, say, icons } from './ui.ts'
const props = defineProps<{ flows: FlowBrief[] }>()
const emit = defineEmits<{ changed: []; launch: [id: number]; draft: [value: Definition] }>()
const archived = ref(false),
  file = ref<HTMLInputElement>()
const list = computed(() => props.flows.filter((f) => !!f.archived === archived.value))
async function toggle(f: FlowBrief) {
  if (!f.archived && !confirm('归档后将停用关联计划。正在执行的任务不受影响。')) return
  try {
    await api('flows/' + f.id, 'PATCH', { archived: !f.archived })
    say(f.archived ? '已还原工作流' : '已归档工作流')
    emit('changed')
  } catch (e) {
    warn(e)
  }
}
async function get(id: number, version: number, saveFile = false) {
  try {
    const { flow } = await api<Definition>('flows/' + id + '?version=' + version)
    if (saveFile) exportJSON(flow, 'workflow-' + id + '-v' + version)
    else {
      flow.name = flow.name.slice(0, 55) + ' 副本'
      emit('draft', { id: 0, version: 0, updated: 0, flow })
    }
  } catch (e) {
    warn(e)
  }
}
function copyVersion(id: number, event: Event) {
  const select = event.target as HTMLSelectElement
  void get(id, Number(select.value))
  select.value = ''
}
async function importFlow(e: Event) {
  try {
    const text = await loadText(e.target as HTMLInputElement)
    if (text) emit('draft', { id: 0, version: 0, updated: 0, flow: validate(JSON.parse(text)) })
  } catch (e) {
    warn(e)
  }
}
</script>
<template>
  <div class="stack">
    <div class="line wrap">
      <div class="segmented">
        <button :class="{ active: !archived }" @click="archived = false">使用中</button>
        <button :class="{ active: archived }" @click="archived = true">已归档</button>
      </div>
      <div class="actions">
        <input hidden type="file" ref="file" accept=".json" @change="importFlow" />
        <button @click="file?.click()">
          <Upload />
          导入工作流
        </button>
        <a href="#/new" class="btn primary">
          <Plus />
          新建工作流
        </a>
      </div>
    </div>
    <div v-if="list.length" class="flow-grid">
      <section v-for="f in list" :key="f.id" class="panel flow-card">
        <div class="line">
          <div class="inline">
            <span class="type-icon"><Layers /></span>
            <h2>{{ f.name }}</h2>
            <span class="version">v{{ f.version }}</span>
          </div>
          <button class="square bare" :title="archived ? '还原工作流' : '归档工作流'" @click="toggle(f)">
            <ArchiveRestore v-if="archived" />
            <Archive v-else />
          </button>
        </div>
        <p>{{ f.description || '暂无说明' }}</p>
        <div class="inline chain">
          <template v-for="(type, i) in f.types.slice(0, 5)" :key="i">
            <ArrowRight v-if="i" />
            <span class="type-icon" :class="type"><component :is="icons[type]" /></span>
          </template>
          <small v-if="f.steps > 5">+{{ f.steps - 5 }}</small>
        </div>
        <div class="line">
          <small>{{ f.steps }} 个节点 · {{ f.rows }} 行</small>
          <small>更新于 {{ at(f.updated, true) }}</small>
        </div>
        <footer class="line">
          <div class="actions">
            <button class="bare square" title="复制工作流" @click="get(f.id, f.version)"><Copy /></button>
            <button
              class="bare square"
              title="导出当前版本（含输入数据）"
              @click="get(f.id, f.version, true)"
            >
              <Download />
            </button>
            <select
              v-if="f.version > 1"
              title="从历史版本创建副本"
              class="revisions"
              @change="copyVersion(f.id, $event)"
            >
              <option value="" disabled selected>历史版本</option>
              <option v-for="i in f.version - 1" :key="i" :value="f.version - i">
                复制 v{{ f.version - i }}
              </option>
            </select>
          </div>
          <div class="actions" v-if="!archived">
            <a class="btn sm" :href="'#/edit/' + f.id">
              <SquarePen />
              编辑
            </a>
            <button class="primary sm" @click="emit('launch', f.id)">
              <Play />
              运行
            </button>
          </div>
        </footer>
      </section>
    </div>
    <div class="panel empty" v-else>{{ archived ? '没有归档的工作流' : '可创建或导入一个工作流' }}</div>
  </div>
</template>
