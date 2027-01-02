<script lang="ts">
import { ref } from 'vue'

// One clock for every RelativeTime on screen, ticking only while any is mounted.
const now = ref(Date.now())
let users = 0
let timer: ReturnType<typeof setInterval> | null = null

function start(): void {
  if (users++ === 0) {
    now.value = Date.now()
    timer = setInterval(() => (now.value = Date.now()), 1000)
  }
}
function stop(): void {
  if (--users === 0 && timer) {
    clearInterval(timer)
    timer = null
  }
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { fmtAgo, fmtClock, fmtDate } from '../format'

const props = defineProps<{ iso: string }>()

onMounted(start)
onBeforeUnmount(stop)

const text = computed(() => fmtAgo(props.iso, now.value))
const title = computed(() => `${fmtDate(props.iso)} ${fmtClock(props.iso)}`)
</script>

<template>
  <time :datetime="iso" :title="title">{{ text }}</time>
</template>
