<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { Play, X, CalendarClock } from '@lucide/vue'
import type { FlowBrief } from '../shared/model.ts'
import { api, say, elapsed } from './ui.ts'
const props = defineProps<{ flows: FlowBrief[]; initial?: number; periodic: boolean }>()
const emit = defineEmits<{ close: []; created: [id: number, plan: boolean] }>()
const dialog = ref<HTMLDialogElement>(),
  busy = ref(false)
const choice = ref(props.initial ?? props.flows[0]?.id),
  priority = ref(5),
  delay = ref(0),
  seconds = ref(300)
const error = ref('')
const choices = props.flows.slice()
const selected = computed(() => choices.find((f) => f.id === choice.value))
const key = crypto.randomUUID()
onMounted(() => dialog.value!.showModal())
async function launch() {
  if (!selected.value || busy.value) return
  busy.value = true
  try {
    const common = { flowId: choice.value, version: selected.value.version, priority: priority.value }
    const data = props.periodic
      ? { ...common, seconds: seconds.value }
      : { ...common, delaySeconds: delay.value }
    const result = await api<{ id: number }>(
      props.periodic ? 'schedules' : 'runs',
      'POST',
      data,
      props.periodic ? undefined : key,
    )
    say(props.periodic ? '已创建定时计划' : '已加入运行队列')
    emit('created', result.id, props.periodic)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <dialog ref="dialog" @cancel.prevent="emit('close')" class="modal">
    <form @submit.prevent="launch">
      <header class="line">
        <h2>{{ periodic ? '新建定时计划' : '发起运行' }}</h2>
        <button class="bare square" type="button" aria-label="关闭" @click="emit('close')"><X /></button>
      </header>
      <div class="form-stack">
        <label>
          工作流
          <select v-model="choice" required>
            <option v-for="f in choices" :key="f.id" :value="f.id">{{ f.name }} · v{{ f.version }}</option>
          </select>
        </label>
        <div v-if="selected" class="hint">
          <strong>{{ selected.steps }} 个节点 · {{ selected.rows }} 行数据</strong>
          <p>{{ selected.description || '暂无说明' }}</p>
        </div>
        <div class="two-cols">
          <label>
            优先级 · 0 至 9
            <input type="number" min="0" max="9" required v-model.number="priority" />
          </label>
          <label v-if="periodic">
            执行间隔（秒）
            <input type="number" min="30" max="604800" required v-model.number="seconds" />
          </label>
          <label v-else>
            延迟执行（秒）
            <input type="number" min="0" max="604800" required v-model.number="delay" />
          </label>
        </div>
        <p class="dim">
          {{
            periodic
              ? '每 ' + elapsed(seconds * 1000) + ' 运行一次，锁定当前版本。上次运行未结束时跳过该次。'
              : '数字越大越先执行。延迟设为 0 将立即排队。'
          }}
        </p>
        <p class="warning" v-if="error" role="alert">{{ error }}</p>
      </div>
      <footer class="actions">
        <button type="button" @click="emit('close')">取消</button>
        <button class="primary" :disabled="busy || !selected">
          <CalendarClock v-if="periodic" />
          <Play v-else />
          {{ periodic ? '创建计划' : '确认运行' }}
        </button>
      </footer>
    </form>
  </dialog>
</template>
