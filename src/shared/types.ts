/** A count session as stored on disk. */
export interface Session {
  id: string
  name: string
  createdAt: string
  /** When the count was marked completed; its counts are locked from then on. */
  closedAt: string | null
  /** Shopify location the snapshot was taken from (Milestone 3). */
  locationId: string | null
  /** When the Shopify catalog snapshot was taken; null until Milestone 3. */
  snapshotAt: string | null
  /** Store currency (ISO code, e.g. "USD"); missing on counts started before costs were downloaded. */
  currency?: string | null
  /** Variant IDs flagged for a manual recount in the store; missing when none ever were. */
  investigating?: string[]
}

/** One Shopify variant, copied at count start or on refresh. */
export interface SnapshotVariant {
  variantId: string
  /** Missing in snapshots downloaded before row sync existed. */
  productId?: string
  sku: string | null
  barcode: string | null
  productTitle: string
  variantTitle: string
  imageUrl: string | null
  onHand: number
  /** Inventory item cost per unit. null: no cost set in Shopify; undefined: downloaded before costs were. */
  unitCost?: number | null
  /** Selling price per unit (same convention as unitCost). */
  price?: number | null
  /**
   * Numbers from when this count first saw the variant. Row sync and refresh
   * keep it, so the lost-inventory value doesn't change after fixing on-hand
   * in Shopify.
   */
  baseline?: Baseline
  /** Set when this one variant was re-synced after the snapshot was taken. */
  syncedAt?: string
}

export interface Baseline {
  onHand: number
  unitCost?: number | null
  price?: number | null
  at: string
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

/**
 * A count as the screens see it: details, Shopify snapshot and counts. On disk
 * these live in separate files (see main/sessions.ts); the scan log stays in
 * the main process.
 */
export interface SessionFile {
  session: Session
  snapshot: SnapshotVariant[]
  counts: Record<string, Count>
}

/** What the Sessions screen lists, without loading every event. */
export interface SessionSummary extends Session {
  units: number
  /** Distinct scanned codes. */
  codes: number
  /** Over + short variants; null when the session has no Shopify snapshot. */
  mismatched: number | null
  lastScanAt: string | null
}

export interface Settings {
  /** Max gap between scanner keystrokes; slower input is treated as typing. */
  scannerGapMs: number
  /** Shortest code accepted as a scan. */
  minCodeLength: number
  /** Alert sounds for unknown, duplicate and unsaved scans. */
  sounds: boolean
  /** Quiet tick on every found scan (the scanner already beeps, so off by default). */
  foundSound: boolean
  storeDomain: string | null
  /** Shopify location whose on-hand is used, chosen in Settings. */
  locationId: string | null
  locationName: string | null
}

export const DEFAULT_SETTINGS: Settings = {
  scannerGapMs: 50,
  minCodeLength: 3,
  sounds: true,
  foundSound: false,
  storeDomain: null,
  locationId: null,
  locationName: null
}

/** Result of recording a scan or overwrite, for the last-scan chip. */
export interface ScanResult {
  count: Count
  /** Snapshot variants the code matched: 0 = unknown, 1 = found, 2+ = duplicate. */
  matches: SnapshotVariant[]
}

export interface ShopifyStatus {
  domain: string | null
  clientId: string | null
  /** A client secret is saved (it is never sent to the renderer). */
  hasSecret: boolean
  locationId: string | null
  locationName: string | null
}

export interface ShopifyCredentialsInput {
  domain: string
  clientId: string
  /** Empty keeps the saved secret. */
  clientSecret: string
}

export interface ShopifyTestResult {
  shopName: string
  domain: string
  locations: { id: string; name: string }[]
  variantCount: number
}

export type DownloadPhase =
  /** Shopify is building the bulk export; `done` counts variants processed. */
  | 'exporting'
  /** Fetching and reading the finished export file. */
  | 'fetching'
  /** Page-by-page fallback when a bulk export can't be used. */
  | 'paging'

export interface DownloadProgress {
  downloadId: string
  done: number
  total: number
  phase: DownloadPhase
}

export type DownloadResult =
  | { downloadId: string; ok: true; variants: number }
  | { downloadId: string; ok: false; cancelled: boolean; error: string }

/** The API the preload script exposes as `window.tally`. */
export interface TallyApi {
  sessions: {
    list(): Promise<SessionSummary[]>
    /** `downloadId`: a finished catalog download to attach as the snapshot. */
    create(name: string, downloadId?: string): Promise<Session>
    open(id: string): Promise<SessionFile>
    /** Mark the count completed; scans, overwrites and Shopify refreshes are refused after this. */
    complete(id: string): Promise<Session>
    /** Moves the session file to the macOS Trash. */
    delete(id: string): Promise<void>
    scan(id: string, code: string): Promise<ScanResult>
    overwrite(id: string, code: string, value: number): Promise<ScanResult>
    /** Replace the session's snapshot with a finished download; counts are untouched. */
    applySnapshot(id: string, downloadId: string): Promise<SessionFile>
    /** Re-read one variant's on-hand from Shopify and update it in the snapshot. */
    syncVariant(id: string, variantId: string): Promise<SessionFile>
    /** Flag a variant for a manual recount (or remove the flag). Refused on a completed count. */
    setInvestigating(id: string, variantId: string, on: boolean): Promise<Session>
  }
  shopify: {
    status(): Promise<ShopifyStatus>
    saveCredentials(input: ShopifyCredentialsInput): Promise<ShopifyStatus>
    clearCredentials(): Promise<ShopifyStatus>
    test(): Promise<ShopifyTestResult>
    setLocation(id: string, name: string): Promise<ShopifyStatus>
    /** Start downloading the catalog for the chosen location; returns a download id. */
    startDownload(): Promise<string>
    cancelDownload(downloadId: string): Promise<void>
    onProgress(cb: (p: DownloadProgress) => void): () => void
    onDone(cb: (r: DownloadResult) => void): () => void
  }
  settings: {
    get(): Promise<Settings>
    update(patch: Partial<Settings>): Promise<Settings>
  }
}
