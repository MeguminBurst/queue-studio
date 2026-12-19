<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, nextTick } from 'vue'
import { Check, X, LoaderCircle, RotateCcw, Minus, Plus, Maximize2, CircleDashed } from '@lucide/vue'
import { levels, types, labels, type Step, type Job, type Status } from '../shared/model.ts'
import { icons, elapsed, clock } from './ui.ts'

const props = defineProps<{ nodes: Step[]; selected?: string; editable?: boolean }>()
const emit = defineEmits<{ select: [id: string] }>()
const viewport = ref<HTMLElement>()
const width = ref(955),
  scale = ref(1)
let resize: ResizeObserver
onMounted(() => {
  resize = new ResizeObserver((entries) => {
    width.value = entries[0].contentRect.width
    const fit = width.value / graph.value.naturalW
    scale.value = fit >= 0.78 ? Math.min(1, fit) : 1
    nextTick(focusSelected)
  })
  resize.observe(viewport.value!)
  focusSelected()
})
onUnmounted(() => resize?.disconnect())
function focusSelected() {
  const el = viewport.value
  if (!el) return
  const active = el.querySelector<HTMLElement>('.node.selected')
  if (active) {
    const box = active.getBoundingClientRect(),
      view = el.getBoundingClientRect()
    if (box.left < view.left || box.right > view.right)
      el.scrollLeft += box.left - view.left - (view.width - box.width) / 2
    if (box.top < view.top || box.bottom > view.bottom)
      el.scrollTop += box.top - view.top - (view.height - box.height) / 2
  }
}
watch(
  () => props.selected,
  () => nextTick(focusSelected),
)
function status(node: Step): Status | undefined {
  return (node as Job).status
}
function subtitle(step: Step) {
  const j = step as Job
  if (!j.status) return types[j.type]
  if (j.status === 'succeeded') return j.count + ' 行 · ' + elapsed((j.ended ?? 0) - (j.started ?? 0))
  if (j.status === 'running') return '执行中 · ' + elapsed(clock.value - j.started!)
  if (j.status === 'retry') return Math.max(0, Math.ceil((j.available - clock.value) / 1000)) + ' 秒后重试'
  return labels[j.status]
}
function change(n: number) {
  scale.value = Math.min(1.5, Math.max(0.55, Math.round((scale.value + n) * 100) / 100))
}
const graph = computed(() => {
  let groups: Step[][]
  try {
    groups = levels(props.nodes)
  } catch {
    groups = props.nodes.map((s) => [s])
  }
  const layers = groups.length,
    n = Math.max(...groups.map((g) => g.length), 1)
  const gap = 40,
    side = 26,
    h = 66,
    dy = 94
  const w = Math.min(182, Math.max(146, Math.floor((width.value - 2 * side - gap * (layers - 1)) / layers)))
  const total = layers * w + (layers - 1) * gap
  const fullW = Math.max(width.value / scale.value, total + 2 * side)
  const fullH = Math.max(194, n * dy + 44)
  const nodes = groups.flatMap((group, i) =>
    group.map((s, k) => ({
      s,
      layer: i,
      x: (fullW - total) / 2 + i * (w + gap),
      y: fullH / 2 - h / 2 + dy * (k - (group.length - 1) / 2),
    })),
  )
  const edges = nodes.flatMap((to) =>
    to.s.deps.flatMap((id) => {
      const from = nodes.find(({ s }) => s.id === id)
      if (!from) return []
      const x = from.x + w,
        y = from.y + h / 2,
        tx = to.x,
        ty = to.y + h / 2,
        mid = (tx + x) / 2
      const path =
        to.layer === from.layer + 1
          ? `M${x} ${y} C${mid + 6} ${y},${mid - 6} ${ty},${tx} ${ty}`
          : `M${x} ${y} H${x + 14} V14 H${tx - 14} V${ty} H${tx}`
      const state =
        status(from.s) === 'succeeded' ? (status(to.s) === 'running' ? 'flowing' : 'complete') : ''
      return [{ path, state, tx, ty }]
    }),
  )
  return { nodes, edges, w, h, fullW, fullH, naturalW: total + 2 * side }
})
</script>
<template>
  <div class="graph">
    <div class="viewport" ref="viewport">
      <div
        :style="{
          width: graph.fullW * scale + 'px',
          height: graph.fullH * scale + 'px',
          position: 'relative',
          overflow: 'hidden',
        }"
      >
        <div
          class="board"
          :style="{
            width: graph.fullW + 'px',
            height: graph.fullH + 'px',
            transform: 'scale(' + scale + ')',
          }"
        >
          <svg :width="graph.fullW" :height="graph.fullH" aria-hidden="true">
            <g v-for="(e, i) in graph.edges" :key="i" :class="['edge', e.state]">
              <path :d="e.path" />
              <path :d="'M' + (e.tx - 7) + ' ' + (e.ty - 4) + ' l5 4 -5 4'" />
            </g>
          </svg>
          <button
            v-for="{ s, x, y } in graph.nodes"
            :key="s.id"
            type="button"
            :title="s.name + ' · ' + subtitle(s)"
            :data-node="s.id"
            :style="{ left: x + 'px', top: y + 'px', width: graph.w + 'px', height: graph.h + 'px' }"
            :class="['node', status(s), { selected: s.id === selected }]"
            @click="emit('select', s.id)"
          >
            <span :class="['type-icon', s.type]"><component :is="icons[s.type]" :size="17" /></span>
            <span class="node-label">
              <strong>{{ s.name }}</strong>
              <small>{{ subtitle(s) }}</small>
            </span>
            <span v-if="status(s)" class="node-state">
              <Check v-if="status(s) === 'succeeded'" />
              <X v-else-if="status(s) === 'failed'" />
              <LoaderCircle v-else-if="status(s) === 'running'" class="spin" />
              <RotateCcw v-else-if="status(s) === 'retry'" />
              <CircleDashed v-else />
            </span>
          </button>
        </div>
      </div>
    </div>
    <div class="graph-tools">
      <button type="button" title="缩小" @click="change(-0.15)"><Minus /></button>
      <button type="button" title="重置比例" @click="scale = 1">{{ Math.round(scale * 100) }}%</button>
      <button type="button" title="放大" @click="change(0.15)"><Plus /></button>
      <button
        type="button"
        title="适应宽度"
        @click="scale = Math.min(1, Math.max(0.25, width / graph.naturalW))"
      >
        <Maximize2 />
      </button>
    </div>
  </div>
</template>
