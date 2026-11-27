import { describe, expect, it } from 'vitest'
import { applyEvent, normalizeCode, replayEvents, summarize } from './counts'
import type { Count, ScanEvent, SessionFile } from './types'

const add = (code: string, at: string): ScanEvent => ({ kind: 'add', code, at, delta: 1 })
const set = (code: string, at: string, value: number): ScanEvent => ({ kind: 'set', code, at, value })

describe('normalizeCode', () => {
  it('trims and upper-cases', () => {
    expect(normalizeCode('  tote-nat-l \n')).toBe('TOTE-NAT-L')
  })
})

describe('applyEvent', () => {
  it('adds one per scan and tracks first/last times', () => {
    const counts: Record<string, Count> = {}
    applyEvent(counts, add('A', 't1'), 'v1')
    const c = applyEvent(counts, add('A', 't2'), 'v1')
    expect(c).toEqual({ code: 'A', variantId: 'v1', count: 2, firstScannedAt: 't1', lastScannedAt: 't2' })
  })

  it('overwrite sets an exact value and later scans add to it', () => {
    const counts: Record<string, Count> = {}
    applyEvent(counts, add('A', 't1'), null)
    applyEvent(counts, add('A', 't2'), null)
    expect(applyEvent(counts, set('A', 't3', 10), null).count).toBe(10)
    expect(applyEvent(counts, add('A', 't4'), null).count).toBe(11)
  })

  it('overwrite on a never-scanned code creates it', () => {
    const counts: Record<string, Count> = {}
    expect(applyEvent(counts, set('B', 't1', 0), null)).toMatchObject({ count: 0, firstScannedAt: 't1' })
  })
})

describe('replayEvents', () => {
  it('rebuilds the same counts as applying events incrementally', () => {
    const events = [add('A', 't1'), add('B', 't2'), add('A', 't3'), set('B', 't4', 5), add('B', 't5')]
    const live: Record<string, Count> = {}
    for (const e of events) applyEvent(live, e, null)
    expect(replayEvents(events)).toEqual(live)
    expect(live['B'].count).toBe(6)
  })
})

describe('summarize', () => {
  it('totals units, matched variants and unknown codes', () => {
    const file: SessionFile = {
      version: 1,
      session: { id: 'x', name: 'n', createdAt: 't0', closedAt: null, locationId: null, snapshotAt: null },
      snapshot: [],
      events: [],
      counts: {
        A: { code: 'A', variantId: 'v1', count: 3, firstScannedAt: 't1', lastScannedAt: 't5' },
        B: { code: 'B', variantId: null, count: 2, firstScannedAt: 't2', lastScannedAt: 't3' }
      }
    }
    expect(summarize(file)).toMatchObject({ units: 5, variants: 1, unknown: 1, lastScanAt: 't5' })
  })
})
