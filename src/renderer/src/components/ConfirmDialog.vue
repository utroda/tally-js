<script setup lang="ts">
import { onMounted, ref } from 'vue'

defineProps<{
  title: string
  message: string
  confirmLabel: string
  /** Style the confirm button as destructive. */
  danger?: boolean
  busy?: boolean
}>()

const emit = defineEmits<{ cancel: []; confirm: [] }>()

// Focus Cancel, not the destructive action, so a stray Enter is harmless.
const cancelButton = ref<HTMLButtonElement | null>(null)
onMounted(() => cancelButton.value?.focus())
</script>

<template>
  <div class="backdrop" @click.self="emit('cancel')" @keydown.esc="emit('cancel')">
    <div role="alertdialog" aria-modal="true" aria-labelledby="cd-title" aria-describedby="cd-msg" class="dialog">
      <div>
        <h2 id="cd-title">{{ title }}</h2>
        <p id="cd-msg">{{ message }}</p>
      </div>
      <slot />
      <div class="actions">
        <button ref="cancelButton" type="button" class="btn btn-lg" @click="emit('cancel')">Cancel</button>
        <button type="button" class="btn btn-lg" :class="danger ? 'btn-danger' : 'btn-primary'" :disabled="busy" @click="emit('confirm')">
          {{ confirmLabel }}
        </button>
      </div>
    </div>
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
p {
  margin: 6px 0 0;
  font-size: 14px;
  line-height: 1.45;
  color: var(--muted);
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
.btn-danger {
  border: 0;
  background: var(--short);
  color: #fff;
}
</style>
