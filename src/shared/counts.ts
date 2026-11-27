import type { Count, ScanEvent, SessionFile, SessionSummary } from './types'

/** Trim and upper-case a code so SKUs and barcodes compare consistently. */
export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase()
}

/**
 * Apply one scan event to the counts map in place and return the updated
 * count. Pure apart from mutating `counts`, so replaying `events` from scratch
 * always reproduces the stored counts.
 */
export function applyEvent(
  counts: Record<string, Count>,
  event: ScanEvent,
  variantId: string | null
): Count {
  const existing = counts[event.code]
  const current = existing?.count ?? 0
  const next = event.kind === 'add' ? current + event.delta : event.value

  const count: Count = {
    code: event.code,
    variantId: existing?.variantId ?? variantId,
    count: next,
    firstScannedAt: existing?.firstScannedAt ?? event.at,
    lastScannedAt: event.at
  }
  counts[event.code] = count
  return count
}

/** Rebuild counts from the event log, e.g. to verify or repair a file. */
export function replayEvents(
  events: ScanEvent[],
  lookup: (code: string) => string | null = () => null
): Record<string, Count> {
  const counts: Record<string, Count> = {}
  for (const event of events) applyEvent(counts, event, lookup(event.code))
  return counts
}

export function summarize(file: SessionFile): SessionSummary {
  let units = 0
  let variants = 0
  let unknown = 0
  let lastScanAt: string | null = null
  for (const c of Object.values(file.counts)) {
    units += c.count
    if (c.variantId) variants++
    else unknown++
    if (!lastScanAt || c.lastScannedAt > lastScanAt) lastScanAt = c.lastScannedAt
  }
  return { ...file.session, units, variants, unknown, lastScanAt }
}
