<script setup lang="ts">
import { labels, type Status } from '../shared/model.ts'
defineProps<{ status: Status }>()
</script>
<template>
  <span :class="['badge', status]">
    <i></i>
    {{ labels[status] }}
  </span>
</template>
