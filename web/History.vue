<script setup lang="ts">
import { ChevronLeft, ChevronRight, Search, ArrowUpRight, RotateCcw } from '@lucide/vue'
import { labels, type Overview } from '../shared/model.ts'
import { at, elapsed, clock, runCode } from './ui.ts'
import Badge from './Badge.vue'
defineProps<{ data: Overview; failed: boolean }>()
const search = defineModel<string>('search', { required: true })
const filter = defineModel<string>('filter', { required: true })
const emit = defineEmits<{ page: [n: number]; open: [id: number] }>()
const states = ['queued', 'running', 'paused', 'succeeded', 'failed', 'cancelled'] as const
</script>
<template>
  <section class="panel history">
    <header class="panel-head">
      <h2>
        {{ failed ? '等待处理' : '运行记录' }}
        <small class="count">{{ data.total }}</small>
      </h2>
      <div class="actions filters">
        <div class="search">
          <Search />
          <input
            type="search"
            aria-label="搜索运行"
            v-model="search"
            placeholder="搜索工作流或编号"
            maxlength="100"
          />
        </div>
        <select v-if="!failed" aria-label="状态筛选" v-model="filter">
          <option value="">全部状态</option>
          <option v-for="s in states" :key="s" :value="s">{{ labels[s] }}</option>
        </select>
      </div>
    </header>
    <div class="scroll" v-if="data.runs.length">
      <table class="runs-table">
        <thead>
          <tr>
            <th>运行编号</th>
            <th>工作流</th>
            <th>状态</th>
            <th>节点进度</th>
            <th>总耗时</th>
            <th>创建时间</th>
            <th>来源</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in data.runs" :key="r.id" @click="emit('open', r.id)">
            <td>
              <a :href="'#/run/' + r.id" class="mono link" @click.stop>{{ runCode(r.id) }}</a>
            </td>
            <td>
              <div class="run-name">
                <b :title="r.name">{{ r.name }}</b>
                <small>v{{ r.version }}</small>
              </div>
            </td>
            <td><Badge :status="r.status" /></td>
            <td>
              <div class="inline progress-line">
                <div class="track">
                  <div :class="r.status" :style="{ width: (r.completed / r.total) * 100 + '%' }"></div>
                </div>
                {{ r.completed }}/{{ r.total }}
              </div>
            </td>
            <td>
              {{
                r.started === null
                  ? r.due > clock
                    ? '待启动'
                    : '—'
                  : elapsed((r.ended ?? clock) - r.started)
              }}
              <span class="retried" v-if="r.retries" :title="'自动重试 ' + r.retries + ' 次'">
                <RotateCcw />
                {{ r.retries }}
              </span>
            </td>
            <td class="mono">{{ at(r.created, true) }}</td>
            <td>{{ r.origin }}</td>
            <td>
              <a @click.stop class="bare square" :aria-label="'查看运行 ' + r.id" :href="'#/run/' + r.id">
                <ArrowUpRight />
              </a>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="empty">
      {{
        search || filter
          ? '没有匹配的运行记录'
          : failed
            ? '暂无失败的运行'
            : '还没有运行记录，点击右上角「发起运行」开始。'
      }}
    </div>
    <footer v-if="data.pages > 1" class="pager actions">
      <button
        class="square"
        aria-label="上一页"
        :disabled="data.page === 1"
        @click="emit('page', data.page - 1)"
      >
        <ChevronLeft />
      </button>
      <span>{{ data.page }} / {{ data.pages }}</span>
      <button
        class="square"
        aria-label="下一页"
        :disabled="data.pages === data.page"
        @click="emit('page', data.page + 1)"
      >
        <ChevronRight />
      </button>
    </footer>
  </section>
</template>
