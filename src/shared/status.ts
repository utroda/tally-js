import { normalizeCode } from './counts'
import type { Count, SessionFile, SessionSummary, SnapshotVariant } from './types'

/** Mismatch rules, used by the Review screen. */
export type Status = 'match' | 'over' | 'short' | 'not-counted' | 'unknown' | 'duplicate'

export const STATUS_LABEL: Record<Status, string> = {
  match: 'Match',
  over: 'Over',
  short: 'Short',
  'not-counted': 'Not counted',
  unknown: 'Unknown code',
  duplicate: 'Duplicate'
}

/** Sort order: problems first, matches last. */
const STATUS_ORDER: Status[] = ['short', 'not-counted', 'over', 'unknown', 'duplicate', 'match']

export interface ReviewRow {
  /** Stable key: variant ID, or the scanned code for unknown/duplicate rows. */
  key: string
  variant: SnapshotVariant | null
  /** Variants a duplicate code matched. */
  duplicates: SnapshotVariant[]
  /** Scanned codes that make up this row (one variant can be scanned by SKU and barcode). */
  codes: string[]
  counted: number
  onHand: number | null
  diff: number | null
  status: Status
  /** Flagged for a manual recount (Session.investigating). */
  investigating: boolean
}

/** Normalized SKU and barcode → the variants carrying it. */
export function buildCodeIndex(snapshot: SnapshotVariant[]): Map<string, SnapshotVariant[]> {
  const index = new Map<string, SnapshotVariant[]>()
  const add = (raw: string | null, v: SnapshotVariant) => {
    if (!raw) return
    const key = normalizeCode(raw)
    if (!key) return
    const list = index.get(key) ?? []
    if (!list.includes(v)) list.push(v)
    index.set(key, list)
  }
  for (const v of snapshot) {
    add(v.sku, v)
    add(v.barcode, v)
  }
  return index
}

/**
 * Variants matching a scanned code. Exact SKU/barcode match first; for numeric
 * codes, fall back to adding or dropping one leading zero, since UPC-A (12
 * digits) and EAN-13 (13 digits) of the same product differ by a leading 0.
 * More than one result means the code is ambiguous (a duplicate).
 */
export function lookupCode(index: Map<string, SnapshotVariant[]>, rawCode: string): SnapshotVariant[] {
  const code = normalizeCode(rawCode)
  const exact = index.get(code)
  if (exact?.length) return exact
  if (/^\d+$/.test(code)) {
    const alt = code.startsWith('0') ? code.slice(1) : `0${code}`
    return index.get(alt) ?? []
  }
  return []
}

export function variantStatus(counted: number, onHand: number, scanned: boolean): Status {
  if (!scanned) return 'not-counted'
  if (counted === onHand) return 'match'
  if (counted > onHand) return 'over'
  // Includes a count overwritten to 0: the item was looked at, so it's short, not "not counted".
  return 'short'
}

interface Grouped {
  byVariant: Map<string, { variant: SnapshotVariant; counts: Count[] }>
  /** Variants behind a scanned duplicate code: scanned, but we can't say which. */
  ambiguous: Set<string>
  /** Codes matching zero or several variants. */
  unmatched: { count: Count; matches: SnapshotVariant[] }[]
}

function groupCounts(file: SessionFile): Grouped {
  const index = buildCodeIndex(file.snapshot)
  const g: Grouped = { byVariant: new Map(), ambiguous: new Set(), unmatched: [] }
  for (const count of Object.values(file.counts)) {
    const matches = lookupCode(index, count.code)
    if (matches.length === 1) {
      const v = matches[0]
      const entry = g.byVariant.get(v.variantId) ?? { variant: v, counts: [] }
      entry.counts.push(count)
      g.byVariant.set(v.variantId, entry)
    } else {
      for (const m of matches) g.ambiguous.add(m.variantId)
      g.unmatched.push({ count, matches })
    }
  }
  return g
}

export function buildReviewRows(file: SessionFile): ReviewRow[] {
  const { byVariant, ambiguous, unmatched } = groupCounts(file)
  const flagged = new Set(file.session.investigating)
  const rows: ReviewRow[] = []

  for (const { count, matches } of unmatched) {
    rows.push({
      key: `code:${count.code}`,
      variant: null,
      duplicates: matches,
      codes: [count.code],
      counted: count.count,
      onHand: null,
      diff: null,
      status: matches.length === 0 ? 'unknown' : 'duplicate',
      investigating: false
    })
  }

  for (const { variant, counts } of byVariant.values()) {
    const counted = counts.reduce((sum, c) => sum + c.count, 0)
    rows.push({
      key: variant.variantId,
      variant,
      duplicates: [],
      codes: counts.map((c) => c.code),
      counted,
      onHand: variant.onHand,
      diff: counted - variant.onHand,
      status: variantStatus(counted, variant.onHand, true),
      investigating: flagged.has(variant.variantId)
    })
  }

  // In stock in Shopify but never scanned. On-hand ≤ 0 and unscanned isn't a
  // finding, unless it's flagged: that row stays until someone stops investigating.
  // Variants behind a scanned duplicate code show on the Duplicate row instead.
  for (const variant of file.snapshot) {
    const investigating = flagged.has(variant.variantId)
    if (byVariant.has(variant.variantId) || ambiguous.has(variant.variantId)) continue
    if (variant.onHand <= 0 && !investigating) continue
    rows.push({
      key: variant.variantId,
      variant,
      duplicates: [],
      codes: [],
      counted: 0,
      onHand: variant.onHand,
      diff: -variant.onHand,
      status: 'not-counted',
      investigating
    })
  }

  return rows.sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      (a.variant?.productTitle ?? a.codes[0] ?? '').localeCompare(b.variant?.productTitle ?? b.codes[0] ?? '')
  )
}

/** Sessions-list numbers. `mismatched` (over + short) needs a Shopify snapshot. */
export function summarize(file: SessionFile): SessionSummary {
  let units = 0
  let lastScanAt: string | null = null
  for (const c of Object.values(file.counts)) {
    units += c.count
    if (!lastScanAt || c.lastScannedAt > lastScanAt) lastScanAt = c.lastScannedAt
  }
  const codes = Object.keys(file.counts).length
  let mismatched: number | null = null
  if (file.session.snapshotAt) {
    mismatched = buildReviewRows(file).filter((r) => r.status === 'over' || r.status === 'short').length
  }
  return { ...file.session, units, codes, mismatched, lastScanAt }
}

/** One variant's contribution to the lost/found value. */
export interface ValueLine {
  /** counted − on-hand at count start; negative is lost. */
  diff: number
  unitCost: number | null
  price: number | null
}

export interface Shrinkage {
  lost: { variants: number; units: number; cost: number; retail: number }
  found: { variants: number; units: number; cost: number; retail: number }
  /** found − lost, at cost and at retail. */
  net: { cost: number; retail: number }
  /** Variants with a difference but no cost in Shopify (left out of the cost totals). */
  noCost: number
  /** Variants with a difference but no price in Shopify (left out of the retail totals). */
  noPrice: number
  /** True when the snapshot predates cost downloads: refresh to fill them in. */
  costsMissing: boolean
  byVariant: Map<string, ValueLine>
}

/**
 * Value of lost and found inventory, measured against the on-hand and cost
 * this count started with (SnapshotVariant.baseline), so it stays fixed when
 * rows are synced after fixing on-hand in Shopify. Variants behind duplicate
 * codes are left out: we can't tell which one was counted.
 */
export function shrinkage(file: SessionFile): Shrinkage {
  const { byVariant, ambiguous } = groupCounts(file)
  const out: Shrinkage = {
    lost: { variants: 0, units: 0, cost: 0, retail: 0 },
    found: { variants: 0, units: 0, cost: 0, retail: 0 },
    net: { cost: 0, retail: 0 },
    noCost: 0,
    noPrice: 0,
    costsMissing: false,
    byVariant: new Map()
  }
  for (const v of file.snapshot) {
    if (ambiguous.has(v.variantId)) continue
    const base = v.baseline ?? { onHand: v.onHand, unitCost: v.unitCost, price: v.price }
    const entry = byVariant.get(v.variantId)
    const counted = entry ? entry.counts.reduce((sum, c) => sum + c.count, 0) : 0
    // Unscanned with nothing on hand isn't a finding (same rule as "Not counted").
    const diff = entry || base.onHand > 0 ? counted - base.onHand : 0
    if (diff === 0) continue
    const unitCost = base.unitCost ?? null
    const price = base.price ?? null
    if (base.unitCost === undefined) out.costsMissing = true
    out.byVariant.set(v.variantId, { diff, unitCost, price })
    const side = diff < 0 ? out.lost : out.found
    const units = Math.abs(diff)
    side.variants++
    side.units += units
    if (unitCost === null) out.noCost++
    else side.cost += units * unitCost
    if (price === null) out.noPrice++
    else side.retail += units * price
  }
  out.lost.cost = cents(out.lost.cost)
  out.lost.retail = cents(out.lost.retail)
  out.found.cost = cents(out.found.cost)
  out.found.retail = cents(out.found.retail)
  out.net = { cost: cents(out.found.cost - out.lost.cost), retail: cents(out.found.retail - out.lost.retail) }
  return out
}

const cents = (n: number) => Math.round(n * 100) / 100
