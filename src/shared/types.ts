/** A count session as stored on disk. See docs/PLAN.md → Data model and storage. */
export interface Session {
  id: string
  name: string
  createdAt: string
  closedAt: string | null
  /** Shopify location the snapshot was taken from (Milestone 3). */
  locationId: string | null
  /** When the Shopify catalog snapshot was taken; null until Milestone 3. */
  snapshotAt: string | null
}

/** One Shopify variant, copied at count start or on refresh. */
export interface SnapshotVariant {
  variantId: string
  sku: string | null
  barcode: string | null
  productTitle: string
  variantTitle: string
  imageUrl: string | null
  onHand: number
}

/** Running total for one scanned code. Derived from scan events. */
export interface Count {
  code: string
  variantId: string | null
  count: number
  firstScannedAt: string
  lastScannedAt: string
}

/**
 * Append-only log entry. `add` is a normal scan (+1); `set` is a manual
 * overwrite to an exact value.
 */
export type ScanEvent =
  | { kind: 'add'; code: string; at: string; delta: number }
  | { kind: 'set'; code: string; at: string; value: number }

/** Shape of one session file under ~/Library/Application Support/Tally/sessions/. */
export interface SessionFile {
  version: 1
  session: Session
  snapshot: SnapshotVariant[]
  counts: Record<string, Count>
  events: ScanEvent[]
}

/** What the Sessions screen lists, without loading every event. */
export interface SessionSummary extends Session {
  units: number
  variants: number
  unknown: number
  lastScanAt: string | null
}

export interface Settings {
  /** Max gap between scanner keystrokes; slower input is treated as typing. */
  scannerGapMs: number
  /** Shortest code accepted as a scan. */
  minCodeLength: number
  sounds: boolean
  storeDomain: string | null
}

export const DEFAULT_SETTINGS: Settings = {
  scannerGapMs: 50,
  minCodeLength: 3,
  sounds: true,
  storeDomain: null
}

/** Result of recording a scan or overwrite, for the last-scan chip. */
export interface ScanResult {
  count: Count
  /** Snapshot variant the code matched, if any. */
  variant: SnapshotVariant | null
}

/** The API the preload script exposes as `window.tally`. */
export interface TallyApi {
  sessions: {
    list(): Promise<SessionSummary[]>
    create(name: string): Promise<Session>
    open(id: string): Promise<SessionFile>
    /** Moves the session file to the macOS Trash. */
    delete(id: string): Promise<void>
    scan(id: string, code: string): Promise<ScanResult>
    overwrite(id: string, code: string, value: number): Promise<ScanResult>
  }
  settings: {
    get(): Promise<Settings>
    update(patch: Partial<Settings>): Promise<Settings>
  }
}
