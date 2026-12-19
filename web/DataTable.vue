<script setup lang="ts">
import type { Row } from '../shared/model.ts'
defineProps<{ rows: Row[]; columns: string[] }>()
</script>
<template>
  <div v-if="rows.length" class="data-wrap">
    <table class="data-table">
      <thead>
        <tr>
          <th>行</th>
          <th v-for="col in columns" :key="col">{{ col }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, index) in rows" :key="index">
          <td class="dim">{{ index + 1 }}</td>
          <td
            v-for="col in columns"
            :key="col"
            :title="Object.hasOwn(row, col) ? String(row[col] ?? '') : ''"
          >
            <span v-if="!Object.hasOwn(row, col) || row[col] === null" class="dim">—</span>
            <template v-else>{{ row[col] }}</template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <div v-else class="empty">没有符合条件的数据行</div>
</template>
