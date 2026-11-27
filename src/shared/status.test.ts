import { describe, expect, it } from 'vitest'
import { buildReviewRows } from './status'
import type { Count, SessionFile, SnapshotVariant } from './types'

const v = (id: string, sku: string | null, barcode: string | null, onHand: number): SnapshotVariant => ({
  variantId: id,
  sku,
  barcode,
  productTitle: `Product ${id}`,
  variantTitle: 'Default',
  imageUrl: null,
  onHand
})
const c = (code: string, count: number): Count => ({
  code,
  variantId: null,
  count,
  firstScannedAt: 't',
  lastScannedAt: 't'
})

function file(snapshot: SnapshotVariant[], counts: Count[]): SessionFile {
  return {
    version: 1,
    session: { id: 'x', name: 'n', createdAt: 't', closedAt: null, locationId: null, snapshotAt: 't' },
    snapshot,
    events: [],
    counts: Object.fromEntries(counts.map((x) => [x.code, x]))
  }
}

const statusOf = (rows: ReturnType<typeof buildReviewRows>) =>
  Object.fromEntries(rows.map((r) => [r.key, r.status]))

describe('buildReviewRows', () => {
  it('applies match / over / short', () => {
    const rows = buildReviewRows(
      file([v('a', 'A', null, 5), v('b', 'B', null, 5), v('c', 'C', null, 5)], [c('A', 5), c('B', 7), c('C', 2)])
    )
    expect(statusOf(rows)).toEqual({ a: 'match', b: 'over', c: 'short' })
    expect(rows.find((r) => r.key === 'b')?.diff).toBe(2)
  })

  it('lists in-stock unscanned variants as not counted, and skips on-hand ≤ 0', () => {
    const rows = buildReviewRows(file([v('a', 'A', null, 3), v('z', 'Z', null, 0), v('n', 'N', null, -2)], []))
    expect(statusOf(rows)).toEqual({ a: 'not-counted' })
  })

  it('flags unknown codes and codes shared by two variants', () => {
    const rows = buildReviewRows(
      file([v('a', 'SHARED', null, 1), v('b', null, 'SHARED', 1)], [c('NOPE', 2), c('SHARED', 1)])
    )
    expect(statusOf(rows)).toEqual({ 'code:NOPE': 'unknown', 'code:SHARED': 'duplicate' })
    expect(rows.find((r) => r.key === 'code:SHARED')?.duplicates).toHaveLength(2)
  })

  it('adds SKU and barcode scans of the same variant together', () => {
    const rows = buildReviewRows(file([v('a', 'tote-l', '0123', 4)], [c('TOTE-L', 1), c('0123', 3)]))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ counted: 4, status: 'match', codes: ['TOTE-L', '0123'] })
  })

  it('treats a count overwritten to 0 as short, not not-counted', () => {
    expect(statusOf(buildReviewRows(file([v('a', 'A', null, 2)], [c('A', 0)])))).toEqual({ a: 'short' })
  })

  it('sorts problems before matches', () => {
    const rows = buildReviewRows(file([v('m', 'M', null, 1), v('s', 'S', null, 5)], [c('M', 1), c('S', 1)]))
    expect(rows.map((r) => r.status)).toEqual(['short', 'match'])
  })
})
