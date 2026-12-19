<script setup lang="ts">
import { Plus, Pause, Play, Trash2, CalendarClock } from '@lucide/vue'
import type { Schedule } from '../shared/model.ts'
import { api, warn, at, elapsed, runCode, clock } from './ui.ts'
import Badge from './Badge.vue'
defineProps<{ plans: Schedule[] }>()
const emit = defineEmits<{ changed: []; create: [] }>()
async function change(id: number, action: string) {
  if (action === 'delete' && !confirm('删除此计划？已有运行记录会保留。')) return
  try {
    await api('schedules/' + id + '/' + action, 'POST', {})
    emit('changed')
  } catch (e) {
    warn(e)
  }
}
</script>
<template>
  <section class="panel">
    <header class="panel-head">
      <h2>
        按固定间隔执行
        <small class="count">{{ plans.length }}</small>
      </h2>
      <button class="primary" @click="emit('create')">
        <Plus />
        新建计划
      </button>
    </header>
    <div v-if="plans.length" class="scroll">
      <table>
        <thead>
          <tr>
            <th>工作流</th>
            <th>状态</th>
            <th>间隔</th>
            <th>优先级</th>
            <th>最近一次</th>
            <th>下次触发</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in plans" :key="p.id">
            <td>
              <small>#{{ p.id }}</small>
              {{ p.name }}
              <small>v{{ p.version }}</small>
            </td>
            <td><Badge :status="p.enabled ? 'running' : 'paused'" /></td>
            <td>{{ elapsed(p.seconds * 1000) }}</td>
            <td>{{ p.priority }}</td>
            <td>
              <a class="link" v-if="p.lastRun" :href="'#/run/' + p.lastRun">
                {{ runCode(p.lastRun) }} · {{ at(p.lastAt) }}
              </a>
              <template v-else>—</template>
            </td>
            <td>
              {{
                !p.enabled
                  ? '—'
                  : p.nextAt > clock
                    ? at(p.nextAt, true) + ' · ' + elapsed(p.nextAt - clock)
                    : '等待调度'
              }}
            </td>
            <td>
              <div class="actions">
                <button class="sm" v-if="p.enabled" @click="change(p.id, 'pause')">
                  <Pause />
                  暂停
                </button>
                <button class="sm" v-else :disabled="!!p.archived" @click="change(p.id, 'resume')">
                  <Play />
                  {{ p.archived ? '已归档' : '启用' }}
                </button>
                <button class="square bare danger" title="删除计划" @click="change(p.id, 'delete')">
                  <Trash2 />
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="empty">
      <CalendarClock :size="32" />
      <b>还没有定时计划</b>
      选择一个工作流并设置间隔，调度进程会自动提交运行。
    </div>
    <p class="footnote">
      计划始终使用创建时的版本。服务恢复时错过的周期合并为一次。如果上次计划运行还未结束，本次自动跳过。重新启用时从现在开始计时。
    </p>
  </section>
</template>
