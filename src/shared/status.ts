import { normalizeCode } from './counts'
import type { Count, SessionFile, SnapshotVariant } from './types'

/** See docs/PLAN.md → Mismatch rules. Used by the Review screen and (later) the Excel export. */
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

export function variantStatus(counted: number, onHand: number, scanned: boolean): Status {
  if (!scanned) return 'not-counted'
  if (counted === onHand) return 'match'
  if (counted > onHand) return 'over'
  // Includes a count overwritten to 0: the item was looked at, so it's short, not "not counted".
  return 'short'
}

export function buildReviewRows(file: SessionFile): ReviewRow[] {
  const index = buildCodeIndex(file.snapshot)
  const byVariant = new Map<string, { variant: SnapshotVariant; counts: Count[] }>()
  /** Variants behind a scanned duplicate code: scanned, but we can't say which. */
  const ambiguous = new Set<string>()
  const rows: ReviewRow[] = []

  for (const count of Object.values(file.counts)) {
    const matches = index.get(count.code) ?? []
    if (matches.length === 1) {
      const v = matches[0]
      const entry = byVariant.get(v.variantId) ?? { variant: v, counts: [] }
      entry.counts.push(count)
      byVariant.set(v.variantId, entry)
    } else {
      for (const m of matches) ambiguous.add(m.variantId)
      rows.push({
        key: `code:${count.code}`,
        variant: null,
        duplicates: matches,
        codes: [count.code],
        counted: count.count,
        onHand: null,
        diff: null,
        status: matches.length === 0 ? 'unknown' : 'duplicate'
      })
    }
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
      status: variantStatus(counted, variant.onHand, true)
    })
  }

  // In stock in Shopify but never scanned. On-hand ≤ 0 and unscanned isn't a
  // finding; variants behind a scanned duplicate code show on the Duplicate row instead.
  for (const variant of file.snapshot) {
    if (byVariant.has(variant.variantId) || ambiguous.has(variant.variantId) || variant.onHand <= 0) continue
    rows.push({
      key: variant.variantId,
      variant,
      duplicates: [],
      codes: [],
      counted: 0,
      onHand: variant.onHand,
      diff: -variant.onHand,
      status: 'not-counted'
    })
  }

  return rows.sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      (a.variant?.productTitle ?? a.codes[0] ?? '').localeCompare(b.variant?.productTitle ?? b.codes[0] ?? '')
  )
}
