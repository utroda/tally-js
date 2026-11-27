<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { fmtNumber } from '../format'

const props = defineProps<{
  title: string
  subtitle: string | null
  code: string
  current: number
  onHand: number | null
  /** Bumped by the parent when a scan arrives while this dialog is open. */
  blockedScans: number
}>()

const emit = defineEmits<{ cancel: []; confirm: [value: number] }>()

const MAX_COUNT = 99_999
const initial = String(props.onHand ?? props.current)
const value = ref(initial)
const input = ref<HTMLInputElement | null>(null)
const scanWarning = ref(false)

const parsed = computed(() => {
  const v = value.value.trim()
  if (!/^\d+$/.test(v)) return null
  const n = Number(v)
  return n <= MAX_COUNT ? n : null
})

onMounted(() => input.value?.select())

// A scanner fired into this dialog: its keystrokes may have landed in the
// input, so restore the value and say why.
watch(
  () => props.blockedScans,
  () => {
    value.value = initial
    scanWarning.value = true
    input.value?.select()
  }
)

function submit(): void {
  if (parsed.value !== null) emit('confirm', parsed.value)
}
</script>

<template>
  <div class="backdrop" @click.self="emit('cancel')" @keydown.esc="emit('cancel')">
    <form role="dialog" aria-modal="true" aria-labelledby="ow-title" class="dialog" @submit.prevent="submit">
      <div>
        <h2 id="ow-title">Overwrite count?</h2>
        <p class="sub">
          {{ title }}<template v-if="subtitle"> · {{ subtitle }}</template> ·
          <span class="mono">{{ code }}</span>
        </p>
      </div>
      <div class="tiles">
        <div class="tile">
          <div class="tile-label">Current count</div>
          <div class="tile-value">{{ fmtNumber(current) }}</div>
        </div>
        <div class="tile">
          <div class="tile-label">Shopify on-hand</div>
          <div class="tile-value muted">{{ onHand === null ? '—' : fmtNumber(onHand) }}</div>
        </div>
      </div>
      <div class="field">
        <label for="newcount" class="field-label">New count</label>
        <input id="newcount" ref="input" v-model="value" inputmode="numeric" autocomplete="off" class="big-input" />
        <span v-if="scanWarning" class="warn" role="alert">A scan was ignored while this dialog is open. Finish or cancel first.</span>
        <span class="hint">Replaces the scanned total. Later scans of this item add to the new number.</span>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-lg" @click="emit('cancel')">Cancel</button>
        <button type="submit" class="btn btn-primary btn-lg" :disabled="parsed === null">Overwrite</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  background: rgba(22, 24, 29, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
}
.dialog {
  width: 440px;
  padding: 28px;
  background: var(--surface);
  border-radius: 16px;
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.25);
  display: flex;
  flex-direction: column;
  gap: 18px;
}
h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
}
.sub {
  margin: 6px 0 0;
  font-size: 14px;
  color: var(--muted);
}
.tiles {
  display: flex;
  gap: 16px;
}
.tile {
  flex: 1;
  padding: 12px 14px;
  background: var(--bg);
  border-radius: 10px;
}
.tile-label {
  font-size: 12px;
  color: var(--muted);
}
.tile-value {
  font-size: 24px;
  font-weight: 700;
}
.tile-value.muted {
  color: var(--muted);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.big-input {
  height: 48px;
  padding: 0 14px;
  border: 2px solid var(--accent);
  border-radius: 10px;
  font-size: 22px;
  font-weight: 700;
  color: var(--text);
  outline: none;
}
.warn {
  font-size: 13px;
  font-weight: 600;
  color: var(--unknown);
}
.hint {
  font-size: 12px;
  color: var(--muted);
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
</style>
