<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import type { Count, ScanResult, SessionFile, Settings, SnapshotVariant } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import { buildCodeIndex, lookupCode } from '@shared/status'
import { errorMessage } from '../errors'
import { playSound } from '../sounds'
import { useScanner, type ScanSource } from '../composables/useScanner'
import OverwriteDialog from '../components/OverwriteDialog.vue'
import RelativeTime from '../components/RelativeTime.vue'
import { go } from '../router'
import { fmtDiff, fmtNumber, fmtTime } from '../format'

const props = defineProps<{ sessionId: string }>()

const file = ref<SessionFile | null>(null)
const loadError = ref<string | null>(null)
const scanField = ref<HTMLInputElement | null>(null)
const tableWrap = ref<HTMLElement | null>(null)
const search = ref('')
const settings = ref<Settings>({ ...DEFAULT_SETTINGS })

type LastScan =
  | { kind: 'found' | 'unknown' | 'duplicate' | 'recorded'; code: string; label: string; count: number }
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
  onBlockedScan: () => {
    blockedScans.value++
    // The dialog swallowed this scan; the counter alone is easy to miss.
    if (settings.value.sounds) playSound('error')
  }
})

onMounted(async () => {
  try {
    const [session, saved] = await Promise.all([
      window.tally.sessions.open(props.sessionId),
      window.tally.settings.get()
    ])
    file.value = session
    settings.value = saved
    setTiming(saved.scannerGapMs, saved.minCodeLength)
    scanField.value?.focus()
  } catch (e) {
    loadError.value = errorMessage(e)
  }
})

const hasSnapshot = computed(() => Boolean(file.value?.session.snapshotAt))

// Same lookup as the main process and Review (SKU/barcode, UPC/EAN leading zero).
const codeIndex = computed(() => buildCodeIndex(file.value?.snapshot ?? []))

interface Row {
  /** Variant ID, or the code for unknown/duplicate rows. */
  key: string
  /** Every code scanned for this row, newest first (a product can be scanned by SKU and barcode). */
  codes: string[]
  /** Combined count; `code` is the most recently scanned one. */
  count: Count
  variant: SnapshotVariant | null
  /** 2+ variants share this code, so the scan can't be attributed. */
  duplicates: SnapshotVariant[]
  diff: number | null
}

const rows = computed<Row[]>(() => {
  const counts = Object.values(file.value?.counts ?? {})
  counts.sort((a, b) => b.lastScannedAt.localeCompare(a.lastScannedAt))
  // Newest first, so the first count seen for a variant is its latest scan.
  const byKey = new Map<string, Row>()
  for (const count of counts) {
    const matches = lookupCode(codeIndex.value, count.code)
    const variant = matches.length === 1 ? matches[0] : null
    const key = variant ? variant.variantId : `code:${count.code}`
    const row = byKey.get(key)
    if (row) {
      row.codes.push(count.code)
      row.count = {
        ...row.count,
        count: row.count.count + count.count,
        firstScannedAt: count.firstScannedAt < row.count.firstScannedAt ? count.firstScannedAt : row.count.firstScannedAt
      }
    } else {
      byKey.set(key, {
        key,
        codes: [count.code],
        count: { ...count },
        variant,
        duplicates: matches.length > 1 ? matches : [],
        diff: null
      })
    }
  }
  return [...byKey.values()].map((r) => ({ ...r, diff: r.variant ? r.count.count - r.variant.onHand : null }))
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
  for (const { count, variant } of rows.value) {
    units += count.count
    if (variant) variants++
    else unknown++
  }
  return { units, variants, unknown }
})

const latestKey = computed(() => rows.value[0]?.key ?? null)

/**
 * Row that was just scanned. `n` alternates the flash class so scanning the
 * same row again restarts its animation.
 */
const flash = ref<{ key: string; n: number } | null>(null)
let flashCount = 0

function flashRow(code: string): void {
  const row = rows.value.find((r) => r.codes.includes(code))
  if (!row) return
  flash.value = { key: row.key, n: ++flashCount }
  // Newest is first, so bring the top of the table back into view.
  void nextTick(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    tableWrap.value?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
  })
}

function flashClass(row: Row): string | null {
  if (flash.value?.key !== row.key) return null
  return flash.value.n % 2 ? 'flash-a' : 'flash-b'
}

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
    flashRow(result.count.code)
    scanSound()
  } catch (e) {
    lastScan.value = { kind: 'error', code, message: errorMessage(e) }
    scanSound()
  }
}

/** Alerts for problem scans; the found tick only if turned on (the scanner beeps already). */
function scanSound(): void {
  const kind = lastScan.value?.kind
  const { sounds, foundSound } = settings.value
  if (kind === 'unknown' || kind === 'duplicate' || kind === 'error') {
    if (sounds) playSound(kind)
  } else if (kind && foundSound) {
    playSound('found')
  }
}

function showLast(result: ScanResult): void {
  const { count, matches } = result
  const variant = matches.length === 1 ? matches[0] : null
  // One product can be scanned by SKU and by barcode; show its combined total.
  const total = variant
    ? rows.value.filter((r) => r.variant?.variantId === variant.variantId).reduce((n, r) => n + r.count.count, 0)
    : count.count
  lastScan.value = {
    kind: variant ? 'found' : matches.length > 1 ? 'duplicate' : hasSnapshot.value ? 'unknown' : 'recorded',
    code: count.code,
    label: variant ? `${variant.productTitle}${variant.variantTitle !== 'Default Title' ? ` · ${variant.variantTitle}` : ''}` : count.code,
    count: total
  }
}

async function confirmOverwrite(value: number): Promise<void> {
  const row = editing.value
  editing.value = null
  if (!row) return
  try {
    // A merged row's new total goes on its latest code; its other codes are set to 0.
    for (const other of row.codes.slice(1)) {
      const seq = ++requestSeq
      apply(await window.tally.sessions.overwrite(props.sessionId, other, 0), seq)
    }
    const seq = ++requestSeq
    const result = await window.tally.sessions.overwrite(props.sessionId, row.count.code, value)
    apply(result, seq)
    showLast(result)
    flashRow(result.count.code)
  } catch (e) {
    lastScan.value = {
      kind: 'error',
      code: row.count.code,
      message: errorMessage(e)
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
      <button type="button" class="btn btn-primary btn-sm" @click="go({ name: 'review', sessionId })">Review &amp; export</button>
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
          <svg v-if="lastScan.kind === 'found' || lastScan.kind === 'recorded'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
            <path d="M5 12l5 5L20 7" />
          </svg>
          <template v-if="lastScan.kind === 'unknown'">Unknown code: {{ lastScan.code }} → {{ lastScan.count }}</template>
          <template v-else-if="lastScan.kind === 'duplicate'">Duplicate: {{ lastScan.code }} matches several products → {{ lastScan.count }}</template>
          <template v-else>Last scan: {{ lastScan.label }} → {{ fmtNumber(lastScan.count) }}</template>
        </span>
        <span class="hint">Newest scans first. Counts are locked; use the pencil to overwrite one.</span>
        <label for="search" class="sr-only">Search this count</label>
        <input id="search" v-model="search" class="search" placeholder="Search product, SKU or barcode" autocomplete="off" />
      </div>

      <div ref="tableWrap" class="table-wrap">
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
              :key="row.key"
              :class="[
                {
                  latest: row.key === latestKey,
                  unknown: hasSnapshot && !row.variant && !row.duplicates.length,
                  duplicate: row.duplicates.length > 0
                },
                flashClass(row)
              ]"
            >
              <td>
                <img v-if="row.variant?.imageUrl" :src="row.variant.imageUrl" alt="" class="thumb" loading="lazy" />
                <span v-else class="thumb" aria-hidden="true" />
              </td>
              <td>
                <template v-if="row.variant">
                  <span class="product">{{ row.variant.productTitle }}</span>
                  <span v-if="row.variant.variantTitle !== 'Default Title'" class="variant">{{ row.variant.variantTitle }}</span>
                </template>
                <template v-else-if="row.duplicates.length">
                  <span class="product">Matches {{ row.duplicates.length }} products</span>
                  <span class="variant">{{ row.duplicates.map((d) => d.productTitle).join(', ') }}</span>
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
              <td class="muted small nowrap"><RelativeTime :iso="row.count.lastScannedAt" /></td>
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
      :subtitle="editing.variant && editing.variant.variantTitle !== 'Default Title' ? editing.variant.variantTitle : null"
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
.chip-duplicate {
  background: var(--neutral-bg);
  color: var(--text);
}
tr.duplicate td {
  background: var(--surface-alt);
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
/* Accent bar down the left edge of the newest row. */
tr.latest td:first-child {
  box-shadow: inset 4px 0 0 var(--accent);
}
/* Two identical animations: swapping between them restarts the flash. */
tr.flash-a td {
  animation: scan-flash-a 1.6s ease-out;
}
tr.flash-b td {
  animation: scan-flash-b 1.6s ease-out;
}
@keyframes scan-flash-a {
  0%,
  25% {
    background: var(--flash-row);
  }
}
@keyframes scan-flash-b {
  0%,
  25% {
    background: var(--flash-row);
  }
}
@media (prefers-reduced-motion: reduce) {
  tr.flash-a td,
  tr.flash-b td {
    animation: none;
  }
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
