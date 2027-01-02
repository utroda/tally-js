import { describe, expect, it } from 'vitest'
import { buildCodeIndex, buildReviewRows, lookupCode, shrinkage, summarize } from './status'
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
    session: { id: 'x', name: 'n', createdAt: 't', closedAt: null, locationId: null, snapshotAt: 't' },
    snapshot,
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

  it('marks only flagged rows as investigating, leaving their numbers alone', () => {
    const f = file([v('a', 'A', null, 5), v('b', 'B', null, 5), v('c', 'C', null, 3), v('d', 'D', null, 3)], [c('A', 2), c('B', 2), c('NOPE', 1)])
    const before = buildReviewRows(f)
    expect(before.some((r) => r.investigating)).toBe(false)

    f.session.investigating = ['a', 'c']
    const after = buildReviewRows(f)
    expect(after.filter((r) => r.investigating).map((r) => r.key).sort()).toEqual(['a', 'c'])
    expect(after.find((r) => r.key === 'a')).toMatchObject({ status: 'short', counted: 2, diff: -3 })
    expect(after.find((r) => r.key === 'c')).toMatchObject({ status: 'not-counted', counted: 0, diff: -3 })
    expect(after.map((r) => ({ ...r, investigating: false }))).toEqual(before)
  })

  it('keeps a flagged unscanned variant when its on-hand is 0 or less', () => {
    const f = file([v('z', 'Z', null, 0), v('n', 'N', null, -2)], [])
    f.session.investigating = ['z', 'n']
    const rows = buildReviewRows(f)
    expect(rows.map((r) => [r.key, r.onHand, r.investigating]).sort()).toEqual([['n', -2, true], ['z', 0, true]])
  })
})

describe('lookupCode', () => {
  const index = buildCodeIndex([v('a', 'tote-l', '012345678905', 1), v('b', 'CAP', '4006381333931', 1)])
  const ids = (code: string) => lookupCode(index, code).map((x) => x.variantId)

  it('matches SKU case-insensitively and trims', () => expect(ids(' TOTE-L ')).toEqual(['a']))
  it('matches barcode exactly', () => expect(ids('012345678905')).toEqual(['a']))
  it('matches a UPC-A label scanned as EAN-13 (extra leading 0)', () => expect(ids('0012345678905')).toEqual(['a']))
  it('matches an EAN-13 stored with a leading 0 scanned as UPC-A', () => expect(ids('12345678905')).toEqual(['a']))
  it('does not strip more than one zero', () => expect(ids('2345678905')).toEqual([]))
  it('returns nothing for unknown codes', () => expect(ids('NOPE')).toEqual([]))
})

describe('summarize', () => {
  it('totals units and codes, and counts over + short as mismatched', () => {
    const f = file([v('a', 'A', null, 5), v('b', 'B', null, 5), v('c', 'C', null, 5)], [c('A', 5), c('B', 7), c('X', 2)])
    expect(summarize(f)).toMatchObject({ units: 14, codes: 3, mismatched: 1 })
  })
  it('leaves mismatched null without a snapshot', () => {
    const f = file([], [c('A', 1)])
    f.session.snapshotAt = null
    expect(summarize(f).mismatched).toBeNull()
  })
})

describe('shrinkage', () => {
  const sv = (id: string, sku: string, onHand: number, unitCost: number | null | undefined, price: number | null | undefined, baseline?: SnapshotVariant['baseline']): SnapshotVariant => ({
    variantId: `gid://shopify/ProductVariant/${id}`,
    sku,
    barcode: null,
    productTitle: sku,
    variantTitle: 'Default Title',
    imageUrl: null,
    onHand,
    unitCost,
    price,
    baseline
  })
  const c = (code: string, count: number): Count => ({ code, variantId: null, count, firstScannedAt: 't', lastScannedAt: 't' })
  const fileOf = (snapshot: SnapshotVariant[], counts: Count[]): SessionFile => ({
    session: { id: 'x', name: 'x', createdAt: 't', closedAt: null, locationId: null, snapshotAt: 't' },
    snapshot,
    counts: Object.fromEntries(counts.map((x) => [x.code, x]))
  })

  it('values short and not-counted units as lost, over as found', () => {
    const r = shrinkage(
      fileOf([sv('1', 'A', 5, 2, 5), sv('2', 'B', 3, 10, 25), sv('3', 'C', 1, 4, 9), sv('4', 'D', 0, 1, 1)], [c('A', 3), c('C', 2)])
    )
    expect(r.lost).toEqual({ variants: 2, units: 5, cost: 34, retail: 85 }) // A −2, B −3 (not counted)
    expect(r.found).toEqual({ variants: 1, units: 1, cost: 4, retail: 9 })
    expect(r.net).toEqual({ cost: -30, retail: -76 })
  })

  it('stays fixed after a row is synced to match the count', () => {
    const synced = sv('1', 'A', 3, 2, 5, { onHand: 5, unitCost: 2, price: 5, at: 't' })
    expect(shrinkage(fileOf([synced], [c('A', 3)])).lost.cost).toBe(4)
  })

  it('leaves out missing costs and flags pre-cost snapshots', () => {
    const r = shrinkage(fileOf([sv('1', 'A', 2, null, 5), sv('2', 'B', 2, undefined, undefined)], []))
    expect(r.noCost).toBe(2)
    expect(r.lost.cost).toBe(0)
    expect(r.lost.retail).toBe(10)
    expect(r.costsMissing).toBe(true)
  })

  it('skips variants behind a duplicate code', () => {
    const r = shrinkage(fileOf([sv('1', 'X', 2, 1, 1), sv('2', 'X', 2, 1, 1)], [c('X', 1)]))
    expect(r.lost.units).toBe(0)
  })
})
