<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SessionFile, ShopifyStatus } from '@shared/types'
import { variantAdminUrl } from '@shared/adminUrl'
import { buildReviewRows, shrinkage, STATUS_LABEL, type ReviewRow, type Status } from '@shared/status'
import StubNotice from '../components/StubNotice.vue'
import { useCatalogDownload } from '../composables/useCatalogDownload'
import { errorMessage } from '../errors'
import { go } from '../router'
import { fmtDate, fmtDiff, fmtMoney, fmtNumber, fmtTime } from '../format'

const props = defineProps<{ sessionId: string }>()

const file = ref<SessionFile | null>(null)
const loadError = ref<string | null>(null)
const search = ref('')
const notice = ref<string | null>(null)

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

type Tab = 'all' | 'mismatched' | 'not-counted' | 'unknown' | 'duplicate'
const TABS: { id: Tab; label: string; tone: string; match: (s: Status) => boolean }[] = [
  { id: 'all', label: 'All counted', tone: 'muted', match: (s) => s !== 'not-counted' },
  { id: 'mismatched', label: 'Mismatched', tone: 'short', match: (s) => s === 'over' || s === 'short' },
  { id: 'not-counted', label: 'Not counted', tone: 'short', match: (s) => s === 'not-counted' },
  { id: 'unknown', label: 'Unknown codes', tone: 'unknown', match: (s) => s === 'unknown' },
  { id: 'duplicate', label: 'Duplicates', tone: 'muted', match: (s) => s === 'duplicate' }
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

/** Called once a row's new Shopify numbers are in `file`. */
function animateSynced(key: string): void {
  const belongs = () => {
    const row = rows.value.find((r) => r.key === key)
    return row ? TABS.find((t) => t.id === tab.value)!.match(row.status) : false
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
    collapsing.value = withKey(collapsing.value, key)
    later(COLLAPSE_MS, () => {
      collapsing.value = withoutKey(collapsing.value, key)
      lingering.value = withoutKey(lingering.value, key)
    })
  })
}

const tabCounts = computed(() =>
  Object.fromEntries(TABS.map((t) => [t.id, rows.value.filter((r) => t.match(r.status)).length]))
)

const visibleRows = computed(() => {
  const t = TABS.find((x) => x.id === tab.value)!
  const q = search.value.trim().toLowerCase()
  return rows.value.filter((r) => {
    if (!t.match(r.status) && !lingering.value.has(r.key)) return false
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
const isFixable = (r: ReviewRow) => r.variant !== null && FIXABLE.includes(r.status)

function adminUrl(r: ReviewRow): string | null {
  return r.variant && shopify.value?.domain ? variantAdminUrl(shopify.value.domain, r.variant) : null
}

const syncing = ref(new Set<string>())
const rowErrors = ref(new Map<string, string>())

async function syncRow(r: ReviewRow): Promise<void> {
  if (!r.variant || syncing.value.has(r.key)) return
  syncing.value = new Set(syncing.value).add(r.key)
  const errors = new Map(rowErrors.value)
  errors.delete(r.key)
  rowErrors.value = errors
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

function exportExcel(): void {
  notice.value = "Excel export isn't built yet (Milestone 5). Your counts are saved and will export once it is."
}
// Refresh Shopify numbers: re-download on-hand, then swap the session's snapshot.
const refresh = useCatalogDownload()
const refreshError = ref<string | null>(null)

async function refreshShopify(): Promise<void> {
  notice.value = null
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
      <button type="button" class="btn btn-sm push" @click="go({ name: 'scan', sessionId })">Back to scanning</button>
      <button type="button" class="btn btn-primary btn-sm" @click="exportExcel">Export to Excel…</button>
    </header>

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
        <button type="button" class="btn" :disabled="refresh.state.value === 'running'" @click="refreshShopify">
          <template v-if="refresh.state.value === 'running'">
            Refreshing… {{ fmtNumber(refresh.done.value) }} / {{ fmtNumber(refresh.total.value) }}
          </template>
          <template v-else>Refresh Shopify numbers</template>
        </button>
      </div>

      <div v-if="notice" class="notice-wrap">
        <StubNotice :message="notice" @dismiss="notice = null" />
      </div>
      <p v-if="refreshError" class="refresh-error" role="alert">Couldn't refresh Shopify numbers: {{ refreshError }}</p>

      <p class="note">
        <template v-if="hasSnapshot && file?.session.snapshotAt">
          Shopify on-hand as of {{ fmtTime(file.session.snapshotAt) }}. To change a count, go back to scanning and use the pencil. Nothing is ever written to Shopify.
        </template>
        <template v-else>
          No Shopify numbers for this count yet, so every scanned code shows as “Unknown code”. Use Refresh Shopify numbers to download them.
        </template>
      </p>

      <section v-if="value" class="value" aria-label="Inventory value">
        <div class="value-tile lost">
          <span class="value-label">Lost</span>
          <strong>{{ fmtMoney(value.lost.cost, currency) }}</strong>
          <span class="value-sub">
            at cost · {{ fmtMoney(value.lost.retail, currency) }} retail ·
            {{ fmtNumber(value.lost.units) }} units in {{ fmtNumber(value.lost.variants) }} items
          </span>
        </div>
        <div class="value-tile found">
          <span class="value-label">Found</span>
          <strong>{{ fmtMoney(value.found.cost, currency) }}</strong>
          <span class="value-sub">
            at cost · {{ fmtMoney(value.found.retail, currency) }} retail ·
            {{ fmtNumber(value.found.units) }} units in {{ fmtNumber(value.found.variants) }} items
          </span>
        </div>
        <div class="value-tile net">
          <span class="value-label">Net</span>
          <strong>{{ fmtMoney(value.net.cost, currency, true) }}</strong>
          <span class="value-sub">at cost · {{ fmtMoney(value.net.retail, currency, true) }} retail</span>
        </div>
        <p class="value-note">
          <template v-if="value.costsMissing">
            Costs weren't downloaded for this count yet. Use Refresh Shopify numbers to add them; the starting on-hand is kept.
          </template>
          <template v-else>
            Measured against Shopify on-hand when the count started<template v-if="baselineDate"> ({{ baselineDate }})</template>, so syncing rows doesn't change it.
          </template>
          <template v-if="value.noCost"> {{ value.noCost === 1 ? '1 item' : `${fmtNumber(value.noCost)} items` }} with a difference {{ value.noCost === 1 ? 'has' : 'have' }} no cost in Shopify and {{ value.noCost === 1 ? "isn't" : "aren't" }} in the cost totals.</template>
        </p>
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
              <th class="sync-col"><span class="sr-only">Sync</span></th>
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

      <footer>
        <span><strong>{{ fmtNumber(totals.counted) }}</strong> units counted</span>
        <template v-if="hasSnapshot">
          <span><strong>{{ fmtNumber(totals.onHand) }}</strong> units on-hand in Shopify</span>
          <span><strong>{{ fmtDiff(totals.diff) }}</strong> net difference</span>
        </template>
        <span class="push muted">Export: Summary · Counts · Not counted · Unknown codes</span>
      </footer>
    </template>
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
  align-items: center;
  gap: 12px;
  padding: 16px 20px 0;
}
.tabs {
  display: flex;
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
.notice-wrap {
  padding: 12px 20px 0;
}
.note {
  margin: 8px 20px 0;
  font-size: 13px;
  color: var(--muted);
}
.table-wrap {
  flex: 1;
  min-height: 0;
  margin: 12px 20px 0;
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

/* Row tint + pill per status (docs/PLAN.md → Mismatch rules). */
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
  width: 96px;
  text-align: right;
}
.sync-btn {
  height: 36px;
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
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
.value {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin: 12px 20px 0;
}
.value-tile {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}
.value-label {
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}
.value-tile strong {
  font-size: 22px;
  font-variant-numeric: tabular-nums;
}
.value-tile.lost strong {
  color: var(--short);
}
.value-tile.found strong {
  color: var(--over);
}
.value-sub {
  font-size: 13px;
  color: var(--muted);
}
.value-note {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 13px;
  color: var(--muted);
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
footer {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 14px 20px 18px;
  font-size: 14px;
}
footer strong {
  font-size: 16px;
}
</style>
