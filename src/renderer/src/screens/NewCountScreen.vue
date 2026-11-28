<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ShopifyStatus, ShopifyTestResult } from '@shared/types'
import { useCatalogDownload } from '../composables/useCatalogDownload'
import { errorMessage } from '../errors'
import { fmtNumber } from '../format'
import { go } from '../router'

const name = ref(`Year-end ${new Date().getFullYear()}`)
const nameInput = ref<HTMLInputElement | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)

const status = ref<ShopifyStatus | null>(null)
const connection = ref<'checking' | 'ok' | 'error' | 'not-set-up'>('checking')
const connectionError = ref<string | null>(null)
const shop = ref<ShopifyTestResult | null>(null)
const download = useCatalogDownload()

const configured = computed(() => Boolean(status.value?.domain && status.value.clientId && status.value.hasSecret))
const percent = computed(() =>
  download.total.value ? Math.min(100, Math.round((download.done.value / download.total.value) * 100)) : 0
)
const canStart = computed(() => download.state.value === 'done' && !busy.value)

onMounted(async () => {
  nameInput.value?.select()
  status.value = await window.tally.shopify.status()
  if (!configured.value) {
    connection.value = 'not-set-up'
    return
  }
  await connectAndDownload()
})

async function connectAndDownload(): Promise<void> {
  connection.value = 'checking'
  connectionError.value = null
  try {
    shop.value = await window.tally.shopify.test()
    status.value = await window.tally.shopify.status()
    connection.value = 'ok'
  } catch (e) {
    connection.value = 'error'
    connectionError.value = errorMessage(e)
    return
  }
  if (status.value?.locationId) await download.start()
}

async function start(withShopify: boolean): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    const downloadId = withShopify ? (download.downloadId.value ?? undefined) : undefined
    const session = await window.tally.sessions.create(name.value, downloadId)
    go({ name: 'scan', sessionId: session.id })
  } catch (e) {
    error.value = errorMessage(e)
    busy.value = false
  }
}

function cancel(): void {
  download.cancel()
  go({ name: 'sessions' })
}

function openSettings(): void {
  download.cancel()
  go({ name: 'settings', back: { name: 'new-count' } })
}
</script>

<template>
  <div class="screen">
    <header class="app-header">
      <button type="button" class="link-btn" @click="cancel">Sessions</button>
      <span aria-hidden="true" class="sep">/</span>
      <span class="title">New count</span>
    </header>

    <main>
      <form class="card panel" @submit.prevent="canStart && start(true)">
        <div>
          <h1>Start a new count</h1>
          <p class="lede">Tally downloads your products and on-hand numbers once, then scans work offline.</p>
        </div>

        <div class="field">
          <label for="name" class="field-label">Count name</label>
          <input id="name" ref="nameInput" v-model="name" class="text-input" autocomplete="off" />
        </div>

        <div class="checks">
          <!-- Not set up -->
          <template v-if="connection === 'not-set-up'">
            <div class="check muted-check">
              <span class="icon dot-icon" aria-hidden="true" />
              <span>Shopify isn't set up on this Mac yet.</span>
              <button type="button" class="link-btn accent" @click="openSettings">Open Settings</button>
            </div>
          </template>

          <!-- Connection -->
          <template v-else>
            <div class="check" :class="{ bad: connection === 'error' }">
              <svg v-if="connection === 'ok'" class="icon ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
              <svg v-else-if="connection === 'checking'" class="icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" /></svg>
              <svg v-else class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              <span v-if="connection === 'ok'">Connected to {{ shop?.shopName }} ({{ status?.domain }})</span>
              <span v-else-if="connection === 'checking'">Connecting to {{ status?.domain }}…</span>
              <span v-else>{{ connectionError }}</span>
            </div>

            <!-- Location -->
            <div v-if="connection === 'ok'" class="check" :class="{ bad: !status?.locationId }">
              <svg v-if="status?.locationId" class="icon ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
              <svg v-else class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              <span v-if="status?.locationId">Location: {{ status.locationName }}</span>
              <span v-else>Choose a location in Settings.</span>
              <button v-if="!status?.locationId" type="button" class="link-btn accent" @click="openSettings">Open Settings</button>
            </div>

            <!-- Download -->
            <div v-if="download.state.value !== 'idle'" class="download">
              <div class="check" :class="{ bad: download.state.value === 'error' }">
                <svg v-if="download.state.value === 'done'" class="icon ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
                <svg v-else-if="download.state.value === 'running'" class="icon spin accent-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" /></svg>
                <svg v-else class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                <span v-if="download.state.value === 'error'">Download failed: {{ download.error.value }}</span>
                <span v-else-if="download.state.value === 'done'">Downloaded products and on-hand</span>
                <span v-else-if="download.phase.value === 'fetching'">Downloading the export file…</span>
                <span v-else-if="download.phase.value === 'paging'">Downloading products page by page (slower)</span>
                <span v-else>Shopify is exporting products and on-hand</span>
                <span class="progress-count">
                  <template v-if="download.total.value">{{ fmtNumber(download.done.value) }} of {{ fmtNumber(download.total.value) }}</template>
                  <template v-else-if="download.state.value === 'running'">Starting…</template>
                </span>
              </div>
              <div
                v-if="download.state.value === 'running'"
                role="progressbar"
                aria-label="Download progress"
                :aria-valuenow="percent"
                aria-valuemin="0"
                aria-valuemax="100"
                class="bar"
              >
                <div class="bar-fill" :style="{ width: `${percent}%` }" />
              </div>
            </div>

            <div v-if="connection === 'error' || download.state.value === 'error'" class="retry">
              <button type="button" class="btn btn-sm" @click="connectAndDownload">Try again</button>
              <button type="button" class="link-btn accent" @click="openSettings">Open Settings</button>
            </div>
          </template>
        </div>

        <p v-if="error" class="error" role="alert">{{ error }}</p>

        <div class="actions">
          <button
            v-if="connection === 'not-set-up' || connection === 'error' || download.state.value === 'error'"
            type="button"
            class="link-btn without"
            :disabled="busy"
            @click="start(false)"
          >
            Start without Shopify (codes only)
          </button>
          <button type="button" class="btn btn-lg" @click="cancel">Cancel</button>
          <button type="submit" class="btn btn-primary btn-lg" :disabled="!canStart">Start scanning</button>
        </div>
        <p v-if="download.state.value === 'running'" class="hint-right">Enabled when the download finishes</p>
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
  width: 600px;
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
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px;
  border-radius: 12px;
  background: var(--bg);
  font-size: 15px;
}
.check {
  display: flex;
  align-items: center;
  gap: 10px;
}
.check.bad {
  color: var(--short);
}
.muted-check {
  color: var(--muted);
}
.icon {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
}
.icon.ok {
  color: var(--found);
}
.accent-icon {
  color: var(--accent);
}
.dot-icon {
  width: 8px;
  height: 8px;
  margin: 0 5px;
  border-radius: 4px;
  background: var(--faint);
}
.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.download {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.progress-count {
  margin-left: auto;
  font-size: 14px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.bar {
  height: 8px;
  border-radius: 4px;
  background: var(--border);
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
.retry {
  display: flex;
  align-items: center;
  gap: 14px;
}
.accent {
  color: var(--accent);
  font-weight: 600;
}
.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}
.without {
  margin-right: auto;
  font-size: 13px;
}
.hint-right {
  margin: -12px 0 0;
  text-align: right;
  font-size: 12px;
  color: var(--muted);
}
.error {
  margin: 0;
  color: var(--short);
}
</style>
