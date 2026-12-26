<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { SessionSummary, ShopifyStatus } from '@shared/types'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { errorMessage } from '../errors'
import { go } from '../router'
import { fmtDate, fmtNumber, fmtTime } from '../format'

const sessions = ref<SessionSummary[]>([])
const shopify = ref<ShopifyStatus | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)

async function load(): Promise<void> {
  try {
    sessions.value = await window.tally.sessions.list()
    error.value = null
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}

// "More actions" menu: one open at a time; any outside click closes it.
const menuFor = ref<string | null>(null)
const closeMenu = () => (menuFor.value = null)
onMounted(() => {
  void load()
  void window.tally.shopify.status().then((s) => (shopify.value = s))
  window.addEventListener('click', closeMenu)
})
onBeforeUnmount(() => window.removeEventListener('click', closeMenu))

function toggleMenu(id: string): void {
  menuFor.value = menuFor.value === id ? null : id
}

// Delete
const deleting = ref<SessionSummary | null>(null)
const deleteBusy = ref(false)
const deleteError = ref<string | null>(null)

function askDelete(s: SessionSummary): void {
  menuFor.value = null
  deleteError.value = null
  deleting.value = s
}

async function confirmDelete(): Promise<void> {
  const target = deleting.value
  if (!target || deleteBusy.value) return
  deleteBusy.value = true
  try {
    await window.tally.sessions.delete(target.id)
    deleting.value = null
    await load()
  } catch (e) {
    deleteError.value = errorMessage(e)
  } finally {
    deleteBusy.value = false
  }
}

function deleteMessage(s: SessionSummary): string {
  const units = `${fmtNumber(s.units)} ${s.units === 1 ? 'unit' : 'units'}`
  const codes = `${fmtNumber(s.codes)} ${s.codes === 1 ? 'code' : 'codes'}`
  return `${units} across ${codes}, started ${fmtDate(s.createdAt)}. The file moves to the Trash, so you can restore it from there.`
}

/** Open counts go to scanning; completed (locked) ones go straight to Review. */
function open(s: SessionSummary): void {
  go(s.closedAt ? { name: 'review', sessionId: s.id } : { name: 'scan', sessionId: s.id })
}

function detail(s: SessionSummary): string {
  const parts = [`Started ${fmtDate(s.createdAt)}`]
  if (s.snapshotAt) parts.push(`snapshot ${fmtTime(s.snapshotAt)}`)
  if (s.lastScanAt) parts.push(`last scan ${fmtTime(s.lastScanAt)}`)
  return parts.join(' · ')
}
</script>

<template>
  <div class="screen">
    <header class="app-header">
      <span class="brand">Tally</span>
      <span class="status">
        <template v-if="shopify?.domain && shopify.clientId">
          <span class="dot on" />{{ shopify.domain }}<template v-if="shopify.locationName"> · {{ shopify.locationName }}</template>
        </template>
        <template v-else><span class="dot" />Shopify not set up</template>
      </span>
      <button type="button" class="btn btn-sm" @click="go({ name: 'settings', back: { name: 'sessions' } })">Settings</button>
    </header>

    <main>
      <p class="hello">Hello world</p>
      <div class="intro">
        <div>
          <h1>Counts</h1>
          <p>Each count is saved on this Mac. Open one to keep scanning or export it again.</p>
        </div>
        <button type="button" class="btn btn-primary btn-lg" @click="go({ name: 'new-count' })">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          New count
        </button>
      </div>

      <p v-if="error" class="error" role="alert">Couldn't load counts: {{ error }}</p>

      <section v-else-if="!loading && sessions.length === 0" class="card empty">
        <h2>No counts yet</h2>
        <p>Start a new count to begin scanning.</p>
      </section>

      <section v-else-if="sessions.length" class="card list">
        <div v-for="s in sessions" :key="s.id" class="row" @click="open(s)">
          <span class="row-main">
            <span class="row-title">
              <span class="name">{{ s.name }}</span>
              <span v-if="s.closedAt" class="pill closed">Completed</span>
              <span v-else class="pill open">In progress</span>
            </span>
            <span class="row-detail">{{ detail(s) }}</span>
          </span>
          <span class="stat">
            <span class="stat-value">{{ fmtNumber(s.units) }}</span>
            <span class="stat-label">units</span>
          </span>
          <span v-if="s.mismatched !== null" class="stat stat-wide">
            <span class="stat-value" :class="{ bad: s.mismatched > 0 }">{{ fmtNumber(s.mismatched) }}</span>
            <span class="stat-label">mismatched</span>
          </span>
          <span v-else class="stat stat-wide">
            <span class="stat-value">{{ fmtNumber(s.codes) }}</span>
            <span class="stat-label">codes</span>
          </span>
          <button type="button" class="btn" @click.stop="open(s)">{{ s.closedAt ? 'Review' : 'Continue' }}</button>
          <span class="menu-wrap">
            <button
              type="button"
              class="btn icon-btn"
              :aria-label="`More actions for ${s.name}`"
              aria-haspopup="menu"
              :aria-expanded="menuFor === s.id"
              @click.stop="toggleMenu(s.id)"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
              </svg>
            </button>
            <span v-if="menuFor === s.id" role="menu" class="menu" @click.stop>
              <button type="button" role="menuitem" class="menu-item danger" @click="askDelete(s)">Delete count…</button>
            </span>
          </span>
        </div>
      </section>

      <p v-if="deleteError" class="error" role="alert">Couldn't delete: {{ deleteError }}</p>
      <p class="footnote">Counts never change anything in Shopify. Files live in ~/Library/Application Support/Tally.</p>
    </main>

    <ConfirmDialog
      v-if="deleting"
      :title="`Delete “${deleting.name}”?`"
      :message="deleteMessage(deleting)"
      confirm-label="Delete count"
      danger
      :busy="deleteBusy"
      @cancel="deleting = null"
      @confirm="confirmDelete"
    />
  </div>
</template>

<style scoped>
.screen {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.brand {
  font-size: 15px;
  font-weight: 700;
}
.status {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--muted);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 4px;
  background: var(--faint);
}
.dot.on {
  background: var(--found);
}
.stat-value.bad {
  color: var(--short);
}
main {
  flex: 1;
  min-height: 0;
  width: min(960px, 100% - 40px);
  margin: 0 auto;
  padding: 48px 0;
  display: flex;
  flex-direction: column;
  gap: 24px;
  overflow: auto;
}
.hello {
  margin: 0;
  font-size: 20px;
  color: var(--faint);
}
.intro {
  display: flex;
  align-items: flex-end;
  gap: 16px;
}
.intro .btn {
  margin-left: auto;
}
h1 {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
}
.intro p {
  margin: 6px 0 0;
  font-size: 15px;
  color: var(--muted);
}
.list {
  overflow: visible;
}
.row:first-child {
  border-radius: 16px 16px 0 0;
}
.row:last-child {
  border-radius: 0 0 16px 16px;
}
.row:only-child {
  border-radius: 16px;
}
.row {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 20px 24px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--surface);
  cursor: pointer;
}
.icon-btn {
  width: 40px;
  padding: 0;
  color: var(--muted);
}
.menu-wrap {
  position: relative;
}
.menu {
  position: absolute;
  top: 44px;
  right: 0;
  z-index: 5;
  min-width: 180px;
  padding: 6px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
}
.menu-item {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: none;
  font-size: 14px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.menu-item:hover {
  background: var(--bg);
}
.menu-item.danger {
  color: var(--short);
}
.row:last-child {
  border-bottom: 0;
}
.row:hover {
  background: var(--surface-alt);
}
.row-main {
  flex: 1;
}
.row-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.name {
  font-size: 17px;
  font-weight: 600;
}
.pill.open {
  background: var(--info-bg);
  color: var(--accent-hover);
}
.pill.closed {
  background: var(--neutral-bg);
  color: var(--muted);
}
.row-detail {
  display: block;
  margin-top: 4px;
  font-size: 13px;
  color: var(--muted);
}
.stat {
  text-align: right;
}
.stat-wide {
  width: 90px;
}
.stat-value {
  display: block;
  font-size: 20px;
  font-weight: 700;
}
.stat-label {
  font-size: 12px;
  color: var(--muted);
}
.empty {
  padding: 40px 24px;
  text-align: center;
}
.empty h2 {
  margin: 0;
  font-size: 18px;
}
.empty p {
  margin: 6px 0 0;
  color: var(--muted);
}
.error {
  margin: 0;
  color: var(--short);
}
.footnote {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
</style>
