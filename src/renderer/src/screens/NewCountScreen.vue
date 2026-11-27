<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { go } from '../router'

const name = ref(`Year-end ${new Date().getFullYear()}`)
const nameInput = ref<HTMLInputElement | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)

onMounted(() => nameInput.value?.select())

async function start(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    const session = await window.tally.sessions.create(name.value)
    go({ name: 'scan', sessionId: session.id })
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    busy.value = false
  }
}
</script>

<template>
  <div class="screen">
    <header class="app-header">
      <button type="button" class="link-btn" @click="go({ name: 'sessions' })">Sessions</button>
      <span aria-hidden="true" class="sep">/</span>
      <span class="title">New count</span>
    </header>

    <main>
      <form class="card panel" @submit.prevent="start">
        <div>
          <h1>Start a new count</h1>
          <p class="lede">Tally downloads your products and on-hand numbers once, then scans work offline.</p>
        </div>

        <div class="field">
          <label for="name" class="field-label">Count name</label>
          <input id="name" ref="nameInput" v-model="name" class="text-input" autocomplete="off" />
        </div>

        <!-- Milestone 3 replaces this with the Shopify connection, location and download progress checks. -->
        <div class="checks">
          <span class="check-dot" />
          <span>Shopify isn't connected yet. This count will record codes only, without product details.</span>
        </div>

        <p v-if="error" class="error" role="alert">{{ error }}</p>

        <div class="actions">
          <button type="button" class="btn btn-lg" @click="go({ name: 'sessions' })">Cancel</button>
          <button type="submit" class="btn btn-primary btn-lg" :disabled="busy">Start scanning</button>
        </div>
      </form>
    </main>
  </div>
</template>

<style scoped>
.screen {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.sep {
  color: var(--faint);
}
.title {
  font-size: 15px;
  font-weight: 600;
}
main {
  flex: 1;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 64px 20px;
  overflow: auto;
}
.panel {
  width: 560px;
  padding: 32px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}
h1 {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
}
.lede {
  margin: 6px 0 0;
  font-size: 15px;
  color: var(--muted);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.checks {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--bg);
  font-size: 14px;
  color: var(--muted);
}
.check-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 4px;
  background: var(--faint);
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
.error {
  margin: 0;
  color: var(--short);
}
</style>
