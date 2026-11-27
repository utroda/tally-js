<script setup lang="ts">
/** Banner for actions whose button exists but whose feature isn't built yet. */
defineProps<{ message: string }>()
const emit = defineEmits<{ dismiss: [] }>()
</script>

<template>
  <div class="stub" role="status">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.01" />
    </svg>
    <span>{{ message }}</span>
    <button type="button" class="dismiss" aria-label="Dismiss" @click="emit('dismiss')">×</button>
  </div>
</template>

<style scoped>
.stub {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--info-bg);
  color: var(--accent-hover);
  font-size: 14px;
  font-weight: 500;
}
.dismiss {
  margin-left: auto;
  border: 0;
  background: none;
  color: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
</style>
