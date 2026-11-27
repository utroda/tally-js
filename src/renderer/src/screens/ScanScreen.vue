<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { Count, ScanResult, SessionFile, SnapshotVariant } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import { useScanner, type ScanSource } from '../composables/useScanner'
import OverwriteDialog from '../components/OverwriteDialog.vue'
import { go } from '../router'
import { fmtClock, fmtDiff, fmtNumber, fmtTime } from '../format'

const props = defineProps<{ sessionId: string }>()

const file = ref<SessionFile | null>(null)
const loadError = ref<string | null>(null)
const scanField = ref<HTMLInputElement | null>(null)
const search = ref('')

type LastScan =
  | { kind: 'found' | 'unknown' | 'recorded'; code: string; label: string; count: number }
  | { kind: 'error'; code: string; message: string }
const lastScan = ref<LastScan | null>(null)
/** Row whose count is being overwritten; scanning pauses while set. */
const editing = ref<Row | null>(null)
/** Scans swallowed while the dialog was open; the dialog resets on change. */
const blockedScans = ref(0)

const { windowFocused, setTiming } = useScanner({
  gapMs: DEFAULT_SETTINGS.scannerGapMs,
  minLength: DEFAULT_SETTINGS.minCodeLength,
  scanField,
  onScan: (code, source) => void record(code, source),
  paused: () => editing.value !== null,
  onBlockedScan: () => blockedScans.value++
})

onMounted(async () => {
  try {
    const [session, settings] = await Promise.all([
      window.tally.sessions.open(props.sessionId),
      window.tally.settings.get()
    ])
    file.value = session
    setTiming(settings.scannerGapMs, settings.minCodeLength)
    scanField.value?.focus()
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  }
})

const hasSnapshot = computed(() => Boolean(file.value?.session.snapshotAt))

const variantsById = computed(() => {
  const map = new Map<string, SnapshotVariant>()
  for (const v of file.value?.snapshot ?? []) map.set(v.variantId, v)
  return map
})

interface Row {
  count: Count
  variant: SnapshotVariant | null
  diff: number | null
}

const rows = computed<Row[]>(() => {
  const counts = Object.values(file.value?.counts ?? {})
  counts.sort((a, b) => b.lastScannedAt.localeCompare(a.lastScannedAt))
  return counts.map((count) => {
    const variant = count.variantId ? (variantsById.value.get(count.variantId) ?? null) : null
    return { count, variant, diff: variant ? count.count - variant.onHand : null }
  })
})

const filteredRows = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return rows.value
  return rows.value.filter(({ count, variant }) =>
    [count.code, variant?.sku, variant?.barcode, variant?.productTitle, variant?.variantTitle]
      .filter(Boolean)
      .some((s) => s!.toLowerCase().includes(q))
  )
})

const totals = computed(() => {
  let units = 0
  let variants = 0
  let unknown = 0
  for (const { count } of rows.value) {
    units += count.count
    if (count.variantId) variants++
    else unknown++
  }
  return { units, variants, unknown }
})

const latestCode = computed(() => rows.value[0]?.count.code ?? null)

// Responses can resolve out of order during fast scanning; only apply the
// newest response per code so a stale total never overwrites a newer one.
let requestSeq = 0
const appliedSeq = new Map<string, number>()

function apply(result: ScanResult, seq: number): void {
  if (!file.value) return
  const code = result.count.code
  if ((appliedSeq.get(code) ?? -1) > seq) return
  appliedSeq.set(code, seq)
  file.value.counts[code] = result.count
}

async function record(code: string, _source: ScanSource): Promise<void> {
  if (!file.value) return
  const seq = ++requestSeq
  try {
    const result = await window.tally.sessions.scan(props.sessionId, code)
    apply(result, seq)
    showLast(result)
  } catch (e) {
    lastScan.value = { kind: 'error', code, message: e instanceof Error ? e.message : String(e) }
  }
}

function showLast(result: ScanResult): void {
  const { count, variant } = result
  lastScan.value = {
    kind: variant ? 'found' : hasSnapshot.value ? 'unknown' : 'recorded',
    code: count.code,
    label: variant?.sku ?? count.code,
    count: count.count
  }
}

async function confirmOverwrite(value: number): Promise<void> {
  const row = editing.value
  editing.value = null
  if (!row) return
  const seq = ++requestSeq
  try {
    const result = await window.tally.sessions.overwrite(props.sessionId, row.count.code, value)
    apply(result, seq)
    showLast(result)
  } catch (e) {
    lastScan.value = {
      kind: 'error',
      code: row.count.code,
      message: e instanceof Error ? e.message : String(e)
    }
  }
  scanField.value?.focus()
}

function cancelOverwrite(): void {
  editing.value = null
  scanField.value?.focus()
}

function focusScanField(): void {
  scanField.value?.focus()
}
</script>

<template>
  <div class="screen">
    <header class="app-header">
      <button type="button" class="link-btn" @click="go({ name: 'sessions' })">Sessions</button>
      <span aria-hidden="true" class="sep">/</span>
      <span class="title">{{ file?.session.name ?? '' }}</span>
      <span class="snapshot">
        <template v-if="file?.session.snapshotAt">
          Shopify snapshot {{ fmtTime(file.session.snapshotAt) }} · {{ fmtNumber(file.snapshot.length) }} variants
        </template>
        <template v-else>No Shopify snapshot</template>
      </span>
      <button type="button" class="btn btn-primary btn-sm" disabled title="Review & export arrives in Milestone 5">
        Review &amp; export
      </button>
    </header>

    <p v-if="loadError" class="load-error" role="alert">Couldn't open this count: {{ loadError }}</p>

    <template v-else>
      <div class="scan-bar">
        <div class="scan-box" :class="{ blurred: !windowFocused }" @click="focusScanField">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14" />
          </svg>
          <label for="scan" class="field-label">Scan or type a code</label>
          <input
            id="scan"
            ref="scanField"
            class="scan-input mono"
            placeholder="Waiting for scanner…"
            autocomplete="off"
            spellcheck="false"
          />
          <span v-if="windowFocused" class="ready"><span class="ready-dot" />Scanner ready</span>
          <span v-else class="not-ready" role="status"><span class="ready-dot" />Tally isn't the front app — scans go elsewhere</span>
        </div>
        <div class="total">
          <div class="total-label">Units</div>
          <div class="total-value">{{ fmtNumber(totals.units) }}</div>
        </div>
        <div class="total">
          <div class="total-label">Variants</div>
          <div class="total-value">{{ fmtNumber(totals.variants) }}</div>
        </div>
        <div class="total" :class="{ 'total-unknown': hasSnapshot }">
          <div class="total-label">{{ hasSnapshot ? 'Unknown' : 'Unmatched' }}</div>
          <div class="total-value">{{ fmtNumber(totals.unknown) }}</div>
        </div>
      </div>

      <div class="toolbar">
        <span v-if="lastScan?.kind === 'error'" class="chip chip-error" role="alert">
          Couldn't save {{ lastScan.code }}: {{ lastScan.message }}
        </span>
        <span v-else-if="lastScan" class="chip" :class="`chip-${lastScan.kind}`" role="status">
          <svg v-if="lastScan.kind !== 'unknown'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
            <path d="M5 12l5 5L20 7" />
          </svg>
          <template v-if="lastScan.kind === 'unknown'">Unknown code: {{ lastScan.code }} → {{ lastScan.count }}</template>
          <template v-else>Last scan: {{ lastScan.label }} → {{ fmtNumber(lastScan.count) }}</template>
        </span>
        <span class="hint">Newest scans first. Counts are locked; use the pencil to overwrite one.</span>
        <label for="search" class="sr-only">Search this count</label>
        <input id="search" v-model="search" class="search" placeholder="Search product, SKU or barcode" autocomplete="off" />
      </div>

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
              <th>Last scan</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in filteredRows"
              :key="row.count.code"
              :class="{
                latest: row.count.code === latestCode,
                unknown: hasSnapshot && !row.variant
              }"
            >
              <td>
                <img v-if="row.variant?.imageUrl" :src="row.variant.imageUrl" alt="" class="thumb" loading="lazy" />
                <span v-else class="thumb" aria-hidden="true" />
              </td>
              <td>
                <template v-if="row.variant">
                  <span class="product">{{ row.variant.productTitle }}</span>
                  <span class="variant">{{ row.variant.variantTitle }}</span>
                </template>
                <template v-else-if="hasSnapshot">
                  <span class="product">Not in Shopify</span>
                  <span class="variant">Unknown code</span>
                </template>
                <template v-else>
                  <span class="product mono">{{ row.count.code }}</span>
                  <span class="variant">No product details yet</span>
                </template>
              </td>
              <td class="mono code">{{ row.variant?.sku ?? '—' }}</td>
              <td class="mono code muted">{{ row.variant?.barcode ?? (row.variant ? '—' : row.count.code) }}</td>
              <td class="num nowrap">
                <input :value="row.count.count" aria-label="Counted" disabled class="count-input" />
                <button type="button" class="pencil" :aria-label="`Overwrite count for ${row.count.code}`" @click="editing = row">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <path d="M4 20h4L19 9l-4-4L4 16v4z" />
                  </svg>
                </button>
              </td>
              <td class="num muted">{{ row.variant ? fmtNumber(row.variant.onHand) : '—' }}</td>
              <td class="num diff" :class="{ over: (row.diff ?? 0) > 0, short: (row.diff ?? 0) < 0 }">
                {{ row.diff === null ? '—' : fmtDiff(row.diff) }}
              </td>
              <td class="muted small">{{ fmtClock(row.count.lastScannedAt) }}</td>
            </tr>
            <tr v-if="filteredRows.length === 0">
              <td colspan="8" class="empty">
                {{ rows.length === 0 ? 'Scan a barcode to start counting.' : 'Nothing matches your search.' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <OverwriteDialog
      v-if="editing"
      :title="editing.variant?.productTitle ?? (hasSnapshot ? 'Not in Shopify' : 'No product details yet')"
      :subtitle="editing.variant?.variantTitle ?? null"
      :code="editing.variant?.sku ?? editing.count.code"
      :current="editing.count.count"
      :on-hand="editing.variant?.onHand ?? null"
      :blocked-scans="blockedScans"
      @cancel="cancelOverwrite"
      @confirm="confirmOverwrite"
    />
  </div>
</template>

<style scoped>
.screen {
  position: relative;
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
.snapshot {
  margin-left: auto;
  font-size: 13px;
  color: var(--muted);
}
.load-error {
  margin: 24px 20px;
  color: var(--short);
}

.scan-bar {
  display: flex;
  align-items: stretch;
  gap: 12px;
  padding: 16px 20px 0;
}
.scan-box {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
  background: var(--surface);
  border: 2px solid var(--accent);
  border-radius: 12px;
  color: var(--accent);
  cursor: text;
}
.scan-box.blurred {
  border-color: var(--short);
  background: var(--short-bg);
  color: var(--short);
}
.scan-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  border: 0;
  outline: none;
  font-size: 18px;
  background: transparent;
  color: var(--text);
}
.ready,
.not-ready {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.ready {
  color: var(--found);
}
.not-ready {
  color: var(--short);
}
.ready-dot {
  width: 10px;
  height: 10px;
  border-radius: 5px;
  background: currentColor;
}
.total {
  min-width: 96px;
  padding: 8px 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
}
.total-label {
  font-size: 12px;
  color: var(--muted);
}
.total-value {
  font-size: 22px;
  font-weight: 700;
}
.total-unknown {
  background: var(--unknown-bg);
  border-color: var(--unknown-border);
}
.total-unknown .total-label,
.total-unknown .total-value {
  color: var(--unknown);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px 0;
  min-height: 48px;
}
.chip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.chip-found,
.chip-recorded {
  background: var(--found-bg);
  color: var(--found-fg);
}
.chip-unknown {
  background: var(--unknown-bg);
  color: var(--unknown);
}
.chip-error {
  background: var(--short-bg);
  color: var(--short);
}
.hint {
  font-size: 13px;
  color: var(--muted);
}
.search {
  margin-left: auto;
  width: 260px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  font-size: 14px;
  background: var(--surface);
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
tr.latest td {
  background: var(--latest-row);
}
tr.unknown td {
  background: var(--unknown-row);
}
tr.unknown .product {
  color: var(--unknown);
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
tr.unknown .thumb {
  background: var(--unknown-bg);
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
.nowrap {
  white-space: nowrap;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 13px;
}
.count-input {
  width: 56px;
  height: 32px;
  text-align: right;
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 14px;
  font-weight: 600;
  padding: 0 8px;
  background: var(--bg);
  color: var(--text);
}
.pencil {
  width: 32px;
  height: 32px;
  margin-left: 4px;
  vertical-align: middle;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.diff {
  font-weight: 700;
  color: var(--muted);
}
.diff.over {
  color: var(--over);
}
.diff.short {
  color: var(--short);
}
.empty {
  padding: 48px 12px;
  text-align: center;
  color: var(--muted);
}
</style>
