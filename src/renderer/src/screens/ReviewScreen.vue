<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SessionFile, ShopifyStatus } from '@shared/types'
import { variantAdminUrl } from '@shared/adminUrl'
import { buildReviewRows, shrinkage, STATUS_LABEL, type ReviewRow, type Status } from '@shared/status'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { useCatalogDownload } from '../composables/useCatalogDownload'
import { errorMessage } from '../errors'
import { go } from '../router'
import { fmtDate, fmtDiff, fmtMoney, fmtNumber, fmtTime } from '../format'

const props = defineProps<{ sessionId: string }>()

const file = ref<SessionFile | null>(null)
const loadError = ref<string | null>(null)
const search = ref('')

const shopify = ref<ShopifyStatus | null>(null)

onMounted(async () => {
  void window.tally.shopify.status().then((s) => (shopify.value = s))
  try {
    file.value = await window.tally.sessions.open(props.sessionId)
  } catch (e) {
    loadError.value = errorMessage(e)
  }
})

const rows = computed<ReviewRow[]>(() => (file.value ? buildReviewRows(file.value) : []))

type Tab = 'all' | 'mismatched' | 'not-counted' | 'unknown' | 'duplicate' | 'investigating'
// A row under investigation shows on its own tab only.
const unflagged = (match: (s: Status) => boolean) => (r: ReviewRow) => !r.investigating && match(r.status)
const TABS: { id: Tab; label: string; tone: string; match: (r: ReviewRow) => boolean }[] = [
  { id: 'all', label: 'All counted', tone: 'muted', match: unflagged((s) => s !== 'not-counted') },
  { id: 'mismatched', label: 'Mismatched', tone: 'short', match: unflagged((s) => s === 'over' || s === 'short') },
  { id: 'not-counted', label: 'Not counted', tone: 'short', match: unflagged((s) => s === 'not-counted') },
  { id: 'unknown', label: 'Unknown codes', tone: 'unknown', match: unflagged((s) => s === 'unknown') },
  { id: 'duplicate', label: 'Duplicates', tone: 'muted', match: unflagged((s) => s === 'duplicate') },
  { id: 'investigating', label: 'Under Investigation', tone: 'muted', match: (r) => r.investigating }
]
const tab = ref<Tab>('all')

// After a sync the row flashes, then, if it no longer belongs on this tab
// (e.g. now a Match on "Mismatched"), collapses out instead of vanishing.
// `lingering` keeps it rendered through the animation.
const FLASH_MS = 900
const COLLAPSE_MS = 320
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const lingering = ref(new Set<string>())
const flashing = ref(new Set<string>())
const collapsing = ref(new Set<string>())
const timers = new Set<ReturnType<typeof setTimeout>>()

function later(ms: number, fn: () => void): void {
  const t = setTimeout(() => {
    timers.delete(t)
    fn()
  }, ms)
  timers.add(t)
}
const withKey = (set: Set<string>, key: string) => new Set(set).add(key)
function withoutKey(set: Set<string>, key: string): Set<string> {
  const next = new Set(set)
  next.delete(key)
  return next
}

function resetAnimations(): void {
  for (const t of timers) clearTimeout(t)
  timers.clear()
  lingering.value = new Set()
  flashing.value = new Set()
  collapsing.value = new Set()
}
watch(tab, resetAnimations)
onBeforeUnmount(resetAnimations)

/** Collapse a row that no longer belongs on this tab. */
function collapse(key: string): void {
  lingering.value = withKey(lingering.value, key)
  collapsing.value = withKey(collapsing.value, key)
  later(COLLAPSE_MS, () => {
    collapsing.value = withoutKey(collapsing.value, key)
    lingering.value = withoutKey(lingering.value, key)
  })
}

/** Called once a row's new Shopify numbers are in `file`. */
function animateSynced(key: string): void {
  const belongs = () => {
    const row = rows.value.find((r) => r.key === key)
    return row ? TABS.find((t) => t.id === tab.value)!.match(row) : false
  }
  if (reducedMotion) return // the row simply re-filters
  lingering.value = withKey(lingering.value, key)
  flashing.value = withKey(flashing.value, key)
  later(FLASH_MS, () => {
    flashing.value = withoutKey(flashing.value, key)
    if (belongs()) {
      lingering.value = withoutKey(lingering.value, key)
      return
    }
    collapse(key)
  })
}

const tabCounts = computed(() =>
  Object.fromEntries(TABS.map((t) => [t.id, rows.value.filter((r) => t.match(r)).length]))
)

const visibleRows = computed(() => {
  const t = TABS.find((x) => x.id === tab.value)!
  const q = search.value.trim().toLowerCase()
  return rows.value.filter((r) => {
    if (!t.match(r) && !lingering.value.has(r.key)) return false
    if (!q) return true
    const v = r.variant
    return [v?.productTitle, v?.variantTitle, v?.sku, v?.barcode, ...r.codes]
      .filter(Boolean)
      .some((s) => s!.toLowerCase().includes(q))
  })
})

const totals = computed(() => {
  let counted = 0
  let onHand = 0
  for (const r of rows.value) {
    counted += r.counted
    if (r.onHand !== null) onHand += r.onHand
  }
  return { counted, onHand, diff: counted - onHand }
})

const hasSnapshot = computed(() => Boolean(file.value?.session.snapshotAt))

// Count results panel: collapsible to save room on a laptop; remembered across counts.
const RESULTS_KEY = 'tally.review.resultsCollapsed'
const resultsCollapsed = ref(localStorage.getItem(RESULTS_KEY) === '1')
function toggleResults(): void {
  resultsCollapsed.value = !resultsCollapsed.value
  localStorage.setItem(RESULTS_KEY, resultsCollapsed.value ? '1' : '0')
}
const completed = computed(() => Boolean(file.value?.session.closedAt))

// --- Mark complete: locks counts, overwrites and Shopify refreshes for good ---
const confirmingComplete = ref(false)
const completeBusy = ref(false)
const completeError = ref<string | null>(null)

function askComplete(): void {
  completeError.value = null
  confirmingComplete.value = true
}

async function confirmComplete(): Promise<void> {
  if (!file.value || completeBusy.value) return
  completeBusy.value = true
  try {
    await window.tally.sessions.complete(props.sessionId)
    // Done with this count: back to the list, where it now shows as Completed.
    go({ name: 'sessions' })
  } catch (e) {
    completeError.value = errorMessage(e)
    confirmingComplete.value = false
  } finally {
    completeBusy.value = false
  }
}

// Lost / found inventory value, fixed to the numbers the count started with.
const value = computed(() => (file.value && hasSnapshot.value ? shrinkage(file.value) : null))
const currency = computed(() => file.value?.session.currency)
function rowValue(r: ReviewRow): string {
  const line = r.variant ? value.value?.byVariant.get(r.variant.variantId) : undefined
  if (!line || line.unitCost === null) return '—'
  return fmtMoney(line.diff * line.unitCost, currency.value, true)
}
const baselineDate = computed(() => {
  const at = file.value?.snapshot.find((v) => v.baseline)?.baseline?.at ?? file.value?.session.snapshotAt
  return at ? `${fmtDate(at)}, ${fmtTime(at)}` : null
})

// --- Fix in Shopify + per-row sync (over / short / not counted) ---
const FIXABLE: Status[] = ['over', 'short', 'not-counted']
const isFixable = (r: ReviewRow) => !completed.value && r.variant !== null && FIXABLE.includes(r.status)

function adminUrl(r: ReviewRow): string | null {
  return r.variant && shopify.value?.domain ? variantAdminUrl(shopify.value.domain, r.variant) : null
}

const syncing = ref(new Set<string>())
const rowErrors = ref(new Map<string, string>())
function clearRowError(key: string): void {
  const errors = new Map(rowErrors.value)
  errors.delete(key)
  rowErrors.value = errors
}

async function syncRow(r: ReviewRow): Promise<void> {
  if (!r.variant || syncing.value.has(r.key)) return
  syncing.value = new Set(syncing.value).add(r.key)
  clearRowError(r.key)
  try {
    // Hold the row on screen before swapping in the new numbers, so it can't
    // disappear before the flash starts.
    if (!reducedMotion) lingering.value = withKey(lingering.value, r.key)
    file.value = await window.tally.sessions.syncVariant(props.sessionId, r.variant.variantId)
    animateSynced(r.key)
  } catch (e) {
    rowErrors.value = new Map(rowErrors.value).set(r.key, errorMessage(e))
  } finally {
    const next = new Set(syncing.value)
    next.delete(r.key)
    syncing.value = next
  }
}

// --- Investigate: flag a row for a manual recount in the store ---
const canInvestigate = (r: ReviewRow) => isFixable(r) || (r.investigating && !completed.value)
const investigateLabel = (r: ReviewRow) => (r.investigating ? 'Stop investigating' : 'Investigate')
const savingFlag = new Set<string>()

async function toggleInvestigating(r: ReviewRow): Promise<void> {
  if (!r.variant || savingFlag.has(r.key) || collapsing.value.has(r.key)) return
  savingFlag.add(r.key)
  clearRowError(r.key)
  try {
    const session = await window.tally.sessions.setInvestigating(props.sessionId, r.variant.variantId, !r.investigating)
    const shown = () => visibleRows.value.some((x) => x.key === r.key)
    const wasShown = shown()
    flashing.value = withoutKey(flashing.value, r.key)
    lingering.value = withoutKey(lingering.value, r.key)
    file.value!.session = session
    if (wasShown && !shown() && !reducedMotion) collapse(r.key)
  } catch (e) {
    rowErrors.value = new Map(rowErrors.value).set(r.key, errorMessage(e))
  } finally {
    savingFlag.delete(r.key)
  }
}

// Refresh Shopify numbers: re-download on-hand, then swap the session's snapshot.
const refresh = useCatalogDownload()
const refreshError = ref<string | null>(null)

async function refreshShopify(): Promise<void> {
  refreshError.value = null
  await refresh.start()
}

watch(refresh.state, async (s) => {
  if (s === 'error') refreshError.value = refresh.error.value
  if (s !== 'done' || !refresh.downloadId.value) return
  try {
    file.value = await window.tally.sessions.applySnapshot(props.sessionId, refresh.downloadId.value)
  } catch (e) {
    refreshError.value = errorMessage(e)
  }
})
</script>

<template>
  <div class="screen">
    <header class="app-header">
      <button type="button" class="link-btn" @click="go({ name: 'sessions' })">Sessions</button>
      <span aria-hidden="true" class="sep">/</span>
      <span class="title">{{ file?.session.name ?? '' }} · Review</span>
      <span v-if="completed && file?.session.closedAt" class="pill completed">
        Completed {{ fmtDate(file.session.closedAt) }}, {{ fmtTime(file.session.closedAt) }}
      </span>
      <button type="button" class="btn btn-sm push" @click="go({ name: 'scan', sessionId })">
        {{ completed ? 'View scans' : 'Back to scanning' }}
      </button>
      <button
        v-if="file && !completed"
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="refresh.state.value === 'running' || syncing.size > 0"
        @click="askComplete"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
        Mark Complete
      </button>
    </header>

    <p v-if="completeError" class="refresh-error" role="alert">Couldn't complete this count: {{ completeError }}</p>

    <p v-if="loadError" class="load-error" role="alert">Couldn't open this count: {{ loadError }}</p>

    <template v-else>
      <div class="toolbar">
        <div role="tablist" aria-label="Filter by status" class="tabs">
          <button
            v-for="t in TABS"
            :key="t.id"
            type="button"
            role="tab"
            :aria-selected="tab === t.id"
            class="tab"
            @click="tab = t.id"
          >
            {{ t.label }} <span :class="`tone-${t.tone}`">{{ fmtNumber(tabCounts[t.id] ?? 0) }}</span>
          </button>
        </div>
        <label for="search" class="sr-only">Search</label>
        <input id="search" v-model="search" class="search" placeholder="Search product, SKU or barcode" autocomplete="off" />
      </div>

      <p v-if="refreshError" class="refresh-error" role="alert">Couldn't refresh Shopify numbers: {{ refreshError }}</p>

      <section v-if="file" class="results" aria-labelledby="results-title">
        <div class="results-head" :class="{ open: !resultsCollapsed }">
          <h2 id="results-title" class="results-title">
            <button type="button" class="results-toggle" :aria-expanded="!resultsCollapsed" aria-controls="results-body" @click="toggleResults">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true" class="chevron">
                <path d="M6 9l6 6 6-6" />
              </svg>
              Count results
            </button>
          </h2>
          <span v-if="!resultsCollapsed && value && baselineDate" class="results-sub">vs Shopify on-hand when the count started · {{ baselineDate }}</span>
          <span v-else-if="resultsCollapsed && value" class="results-summary">
            <span>Net <strong>{{ fmtMoney(value.net.cost, currency, true) }}</strong></span>
            <span>Lost <strong class="lost">{{ fmtMoney(value.lost.cost, currency) }}</strong></span>
            <span>Found <strong class="found">{{ fmtMoney(value.found.cost, currency) }}</strong></span>
          </span>
          <span class="results-actions">
          <span v-if="file.session.snapshotAt" class="results-meta">On-hand updated {{ fmtTime(file.session.snapshotAt) }}</span>
          <button
            v-if="!completed"
            type="button"
            class="btn btn-xs"
            title="Download on-hand for every item from Shopify"
            :disabled="refresh.state.value === 'running'"
            @click="refreshShopify"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4 4 0 0 1 .5 7.97" /><path d="M12 12v8M9 17l3 3 3-3" />
            </svg>
            <template v-if="refresh.state.value === 'running'">
              Refreshing… {{ fmtNumber(refresh.done.value) }} / {{ fmtNumber(refresh.total.value) }}
            </template>
            <template v-else>Refresh all</template>
          </button>
          </span>
        </div>

        <div v-if="!resultsCollapsed" id="results-body">
          <div v-if="value" class="results-grid">
            <div class="stat">
              <span class="stat-label">Units</span>
              <strong>{{ fmtNumber(totals.counted) }}</strong>
              <span class="stat-sub">counted of {{ fmtNumber(totals.onHand) }} on hand</span>
              <span class="stat-sub strong">{{ fmtDiff(totals.diff) }} net</span>
            </div>
            <div class="stat lost">
              <span class="stat-label">Lost</span>
              <strong>{{ value.costsMissing ? '—' : fmtMoney(value.lost.cost, currency) }}</strong>
              <span class="stat-sub">{{ value.costsMissing ? 'No costs downloaded' : `${fmtMoney(value.lost.retail, currency)} retail` }}</span>
            </div>
            <div class="stat found">
              <span class="stat-label">Found</span>
              <strong>{{ value.costsMissing ? '—' : fmtMoney(value.found.cost, currency) }}</strong>
              <span class="stat-sub">{{ value.costsMissing ? 'No costs downloaded' : `${fmtMoney(value.found.retail, currency)} retail` }}</span>
            </div>
            <div class="stat net">
              <span class="stat-label">Net value</span>
              <strong>{{ value.costsMissing ? '—' : fmtMoney(value.net.cost, currency, true) }}</strong>
              <span class="stat-sub">{{ value.costsMissing ? 'No costs downloaded' : `${fmtMoney(value.net.retail, currency, true)} retail` }}</span>
            </div>
          </div>
          <p class="results-note">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
            </svg>
            <span>
              <template v-if="!hasSnapshot">No Shopify numbers for this count yet, so every scanned code shows as “Unknown code”. Refresh to download them.</template>
              <template v-else-if="value?.costsMissing">Costs weren't downloaded for this count. Refresh to add them; the starting on-hand is kept.</template>
              <template v-else-if="value?.noCost">{{ value.noCost === 1 ? '1 item' : `${fmtNumber(value.noCost)} items` }} with a difference {{ value.noCost === 1 ? 'has' : 'have' }} no cost in Shopify and {{ value.noCost === 1 ? "isn't" : "aren't" }} in the value totals.</template>
              Nothing is ever written to Shopify.
            </span>
          </p>
        </div>
      </section>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th class="thumb-col"></th>
              <th>Product</th>
              <th>SKU</th>
              <th>Barcode</th>
              <th class="num">Counted</th>
              <th class="num">On-hand</th>
              <th class="num">Diff</th>
              <th class="num" title="Difference × unit cost, against on-hand when the count started">Value</th>
              <th>Status</th>
              <th class="sync-col"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in visibleRows"
              :key="r.key"
              :class="[`st-${r.status}`, { flashing: flashing.has(r.key), collapsing: collapsing.has(r.key) }]"
              :aria-hidden="collapsing.has(r.key) || undefined"
            >
              <td>
                <div class="cell">
                <img v-if="r.variant?.imageUrl" :src="r.variant.imageUrl" alt="" class="thumb" loading="lazy" />
                <span v-else class="thumb" aria-hidden="true" />
                </div>
              </td>
              <td>
                <div class="cell">
                <template v-if="r.variant">
                  <a
                    v-if="isFixable(r) && adminUrl(r)"
                    :href="adminUrl(r)!"
                    target="_blank"
                    rel="noopener"
                    class="product product-link"
                    :title="`Open in Shopify admin to fix on-hand`"
                  >
                    {{ r.variant.productTitle }}
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
                      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
                    </svg>
                    <span class="sr-only">(opens Shopify admin)</span>
                  </a>
                  <span v-else class="product">{{ r.variant.productTitle }}</span>
                  <span v-if="r.variant.variantTitle !== 'Default Title'" class="variant">{{ r.variant.variantTitle }}</span>
                </template>
                <template v-else-if="r.status === 'duplicate'">
                  <span class="product">Matches {{ r.duplicates.length }} variants</span>
                  <span class="variant">{{ r.duplicates.map((d) => d.productTitle).join(', ') }}</span>
                </template>
                <template v-else>
                  <span class="product">Not in Shopify</span>
                  <span class="variant">Unknown code</span>
                </template>
                </div>
              </td>
              <td class="mono code"><div class="cell">{{ r.variant?.sku ?? '—' }}</div></td>
              <td class="mono code muted"><div class="cell">{{ r.variant ? (r.variant.barcode ?? '—') : (r.codes[0] ?? '—') }}</div></td>
              <td class="num strong"><div class="cell">{{ fmtNumber(r.counted) }}</div></td>
              <td class="num muted"><div class="cell">{{ r.onHand === null ? '—' : fmtNumber(r.onHand) }}</div></td>
              <td class="num diff"><div class="cell">{{ r.diff === null ? '—' : fmtDiff(r.diff) }}</div></td>
              <td class="num muted value-cell"><div class="cell">{{ rowValue(r) }}</div></td>
              <td>
                <div class="cell">
                <span class="pill status">{{ STATUS_LABEL[r.status] }}</span>
                <span v-if="r.variant?.syncedAt" class="synced">synced {{ fmtTime(r.variant.syncedAt) }}</span>
                <span v-if="rowErrors.get(r.key)" class="row-error" role="alert">{{ rowErrors.get(r.key) }}</span>
                </div>
              </td>
              <td class="sync-col">
                <div class="cell">
                <button
                  v-if="canInvestigate(r)"
                  type="button"
                  class="investigate-btn"
                  :class="{ active: r.investigating }"
                  :disabled="syncing.has(r.key)"
                  :aria-label="`${investigateLabel(r)} ${r.variant?.productTitle}`"
                  :title="investigateLabel(r)"
                  @click="toggleInvestigating(r)"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" />
                  </svg>
                </button>
                <button
                  v-if="isFixable(r) || (r.variant && lingering.has(r.key))"
                  type="button"
                  class="sync-btn"
                  :class="{ spinning: syncing.has(r.key) }"
                  :disabled="syncing.has(r.key)"
                  :aria-label="`Sync ${r.variant?.productTitle} from Shopify`"
                  title="Re-read this item's on-hand from Shopify"
                  @click="syncRow(r)"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" aria-hidden="true">
                    <path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9" /><path d="M18.5 3v4.5H14M5.5 21v-4.5H10" />
                  </svg>
                  <span>{{ syncing.has(r.key) ? 'Syncing' : 'Sync' }}</span>
                </button>
                </div>
              </td>
            </tr>
            <tr v-if="visibleRows.length === 0">
              <td colspan="10" class="empty">
                {{ search ? 'Nothing matches your search.' : 'Nothing in this list.' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

    </template>

    <ConfirmDialog
      v-if="confirmingComplete && file"
      :title="`Complete “${file.session.name}”?`"
      message="All editing will be locked: no more scanning, overwriting counts, refreshing Shopify numbers or syncing rows. You can still review this count. This can't be undone."
      confirm-label="Complete count"
      :busy="completeBusy"
      @cancel="confirmingComplete = false"
      @confirm="confirmComplete"
    />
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
.push {
  margin-left: auto;
}
.load-error {
  margin: 24px 20px;
  color: var(--short);
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 16px 20px 0;
}
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px;
  background: var(--neutral-bg);
  border-radius: 10px;
}
.tab {
  height: 34px;
  padding: 0 12px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font-size: 14px;
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
}
.tab[aria-selected='true'] {
  background: var(--surface);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
.tone-muted {
  color: var(--muted);
}
.tone-short {
  color: var(--short);
}
.tone-unknown {
  color: var(--unknown);
}
.search {
  margin-left: auto;
  width: 260px;
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  font-size: 14px;
  background: var(--surface);
}
.refresh-error {
  margin: 12px 20px 0;
  color: var(--short);
  font-size: 14px;
}
.btn-xs {
  flex-shrink: 0;
  height: 30px;
  padding: 0 10px;
  gap: 6px;
  font-size: 13px;
}
.table-wrap {
  flex: 1;
  min-height: 0;
  margin: 12px 20px 20px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
}
th {
  position: sticky;
  top: 0;
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface-alt);
}
td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-soft);
  font-size: 14px;
}
.thumb-col {
  width: 52px;
}
.thumb {
  display: block;
  width: 36px;
  height: 36px;
  border-radius: 6px;
  background: var(--neutral-bg);
  object-fit: cover;
}
.product {
  display: block;
  font-weight: 600;
}
.variant {
  display: block;
  font-size: 13px;
  color: var(--muted);
}
.code {
  font-size: 13px;
}
.num {
  text-align: right;
}
.strong {
  font-weight: 600;
}
.muted {
  color: var(--muted);
}
.diff {
  font-weight: 700;
  color: var(--muted);
}
.status {
  background: var(--neutral-bg);
  color: var(--muted);
}

/* Row tint + pill per status. */
.st-over td {
  background: #fffbf3;
}
.st-over .status {
  background: var(--over-bg);
  color: var(--over);
}
.st-over .diff {
  color: var(--over);
}
.st-short td,
.st-not-counted td {
  background: #fff8f8;
}
.st-short .status,
.st-not-counted .status {
  background: var(--short-bg);
  color: var(--short);
}
.st-short .diff,
.st-not-counted .diff {
  color: var(--short);
}
.st-match .status {
  background: var(--found-bg);
  color: var(--found-fg);
}
.st-unknown td {
  background: var(--unknown-row);
}
.st-unknown .product {
  color: var(--unknown);
}
.st-unknown .status {
  background: var(--unknown-bg);
  color: var(--unknown);
}
.st-duplicate td {
  background: var(--surface-alt);
}
.product-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--accent);
  text-decoration: none;
}
.product-link:hover {
  text-decoration: underline;
}
.synced {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--muted);
}
.row-error {
  display: block;
  margin-top: 4px;
  max-width: 260px;
  font-size: 12px;
  color: var(--short);
}
.sync-col {
  width: 148px;
  text-align: right;
  white-space: nowrap;
}
.sync-col button {
  vertical-align: middle;
}
.investigate-btn {
  width: 32px;
  height: 32px;
  margin-right: 4px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
}
.investigate-btn:not(:disabled):hover {
  background: var(--info-bg);
  color: var(--accent-hover);
}
.investigate-btn.active,
.investigate-btn.active:not(:disabled):hover {
  background: var(--accent);
  color: #fff;
}
.investigate-btn.active:not(:disabled):hover {
  background: var(--accent-hover);
}
.investigate-btn:disabled {
  cursor: default;
  opacity: 0.7;
}
.sync-btn {
  height: 32px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.sync-btn:not(:disabled):hover {
  background: var(--info-bg);
  color: var(--accent-hover);
}
.sync-btn:disabled {
  cursor: default;
  opacity: 0.7;
}
.sync-btn.spinning svg {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
/* Sync feedback: flash, then collapse rows that left this tab. */
.cell {
  max-height: 200px;
  transition:
    max-height 0.32s ease,
    opacity 0.22s ease;
}
td {
  transition:
    padding 0.32s ease,
    border-color 0.32s ease;
}
tr.flashing td {
  animation: synced-flash 0.9s ease-out;
}
@keyframes synced-flash {
  0%,
  35% {
    background: var(--found-bg);
  }
}
tr.collapsing td {
  padding-top: 0;
  padding-bottom: 0;
  border-bottom-color: transparent;
}
tr.collapsing .cell {
  max-height: 0;
  opacity: 0;
  overflow: hidden;
}
@media (prefers-reduced-motion: reduce) {
  .cell,
  td {
    transition: none;
  }
  tr.flashing td {
    animation: none;
  }
}
.results {
  margin: 16px 20px 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
}
.results-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 16px 8px 8px;
}
.results-head.open {
  border-bottom: 1px solid var(--border-soft);
}
.results-title {
  margin: 0;
}
.results-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
  cursor: pointer;
}
.results-toggle:hover {
  background: var(--neutral-bg);
}
.chevron {
  transition: transform 0.15s;
}
.results-toggle[aria-expanded='false'] .chevron {
  transform: rotate(-90deg);
}
@media (prefers-reduced-motion: reduce) {
  .chevron {
    transition: none;
  }
}
.results-sub,
.results-meta {
  font-size: 13px;
  color: var(--muted);
}
.results-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 12px;
}
.results-summary {
  display: flex;
  gap: 18px;
  font-size: 14px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.results-summary strong {
  color: var(--text);
  font-weight: 800;
}
.results-summary strong.lost {
  color: var(--short);
  font-weight: 700;
}
.results-summary strong.found {
  color: var(--over);
  font-weight: 700;
}
.results-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 16px 20px;
}
.stat + .stat {
  border-left: 1px solid var(--border-soft);
}
.stat.net {
  border-left-color: var(--border);
  background: var(--surface-alt);
}
.stat-label {
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}
.stat strong {
  margin: 4px 0 2px;
  font-size: 26px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.stat.net strong {
  font-weight: 800;
}
.stat.lost .stat-label,
.stat.lost strong {
  color: var(--short);
}
.stat.found .stat-label,
.stat.found strong {
  color: var(--over);
}
.stat-sub {
  font-size: 13px;
  color: var(--muted);
}
.stat-sub.strong {
  color: var(--text);
  font-weight: 600;
}
.results-note {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 10px 20px;
  border-top: 1px solid var(--border-soft);
  background: var(--surface-alt);
  font-size: 13px;
  color: var(--muted);
}
.results-note svg {
  flex-shrink: 0;
}
.value-cell {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.empty {
  padding: 48px 12px;
  text-align: center;
  color: var(--muted);
}
.pill.completed {
  background: var(--found-bg);
  color: var(--found-fg);
}
</style>
