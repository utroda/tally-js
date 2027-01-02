import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Low } from 'lowdb'
import { JSONFile } from 'lowdb/node'
import { applyEvent, normalizeCode } from '@shared/counts'
import { buildCodeIndex, lookupCode, summarize } from '@shared/status'
import type {
  Count,
  ScanEvent,
  ScanResult,
  Session,
  SessionFile,
  SessionSummary,
  SnapshotVariant
} from '@shared/types'

export interface SnapshotInput {
  variants: SnapshotVariant[]
  takenAt: string
  locationId: string | null
  currency?: string | null
}

/*
 * On-disk layout, one folder per count:
 *
 *   sessions/<id>/session.json   details + cached totals for the Sessions list (small)
 *   sessions/<id>/snapshot.json  the Shopify catalog; written on download / refresh / row sync only
 *   sessions/<id>/counts.json    counts + append-only scan log; written on every scan
 *
 * lowdb rewrites a whole file on each write, so keeping the ~22,000-variant
 * catalog out of the per-scan file keeps scans cheap. A corrupt folder still
 * only affects that one count.
 */
interface MetaFile {
  version: 2
  session: Session
  /** Totals for the Sessions list, valid while `key` (counts + snapshot file mtimes) is unchanged. */
  summary: (Omit<SessionSummary, keyof Session> & { key: string }) | null
}
interface SnapshotFile {
  variants: SnapshotVariant[]
}
interface CountsFile {
  /** Bumped on every write (useful when debugging a count file). */
  rev: number
  counts: Record<string, Count>
  events: ScanEvent[]
}
/** Single-file format used before the split. */
interface LegacyFile {
  version: 1
  session: Session
  snapshot: SnapshotVariant[]
  counts: Record<string, Count>
  events: ScanEvent[]
}

interface Loaded {
  meta: Low<MetaFile>
  snapshot: Low<SnapshotFile>
  counts: Low<CountsFile>
  index: Map<string, SnapshotVariant[]> | null
}

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Counts kept parsed in memory; each can hold a ~22,000-variant catalog. */
const MAX_LOADED = 2

export class SessionStore {
  /** Most recently used last. */
  private loaded = new Map<string, Loaded>()
  private migrated = false

  /**
   * @param trash Moves a file or folder somewhere recoverable (the macOS
   *   Trash in the app); injected so this class stays free of Electron imports.
   */
  constructor(
    private dir: string,
    private trash: (path: string) => Promise<void>
  ) {}

  async list(): Promise<SessionSummary[]> {
    await this.migrateLegacy()
    const summaries: SessionSummary[] = []
    for (const id of await this.ids()) {
      try {
        summaries.push(await this.summary(id))
      } catch (err) {
        console.error(`Skipping unreadable count ${id}`, err)
      }
    }
    return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async create(name: string, snapshot?: SnapshotInput): Promise<Session> {
    const session: Session = {
      id: randomUUID(),
      name: name.trim() || defaultName(),
      createdAt: new Date().toISOString(),
      closedAt: null,
      locationId: snapshot?.locationId ?? null,
      snapshotAt: snapshot?.takenAt ?? null,
      currency: snapshot?.currency ?? null
    }
    const variants = (snapshot?.variants ?? []).map((v) => withBaseline(v, undefined, session.createdAt))
    await this.writeNew(session, variants, {}, [])
    return session
  }

  async get(id: string): Promise<SessionFile> {
    const s = await this.load(id)
    return { session: s.meta.data.session, snapshot: s.snapshot.data.variants, counts: s.counts.data.counts }
  }

  /**
   * Replace the Shopify snapshot (e.g. "Refresh Shopify numbers" before
   * export). Counts and scan events are untouched; only which variant each
   * code points at is recomputed.
   */
  async applySnapshot(id: string, snapshot: SnapshotInput): Promise<SessionFile> {
    const s = await this.loadOpen(id)
    const prev = new Map(s.snapshot.data.variants.map((v) => [v.variantId, v]))
    s.snapshot.data = { variants: snapshot.variants.map((v) => withBaseline(v, prev.get(v.variantId), snapshot.takenAt)) }
    await s.snapshot.write()
    s.index = null
    const index = this.index(s)
    for (const count of Object.values(s.counts.data.counts)) {
      const matches = lookupCode(index, count.code)
      count.variantId = matches.length === 1 ? matches[0].variantId : null
    }
    s.counts.data.rev++
    await s.counts.write()
    s.meta.data.session.snapshotAt = snapshot.takenAt
    s.meta.data.session.locationId = snapshot.locationId
    if (snapshot.currency) s.meta.data.session.currency ??= snapshot.currency
    await s.meta.write()
    return this.get(id)
  }

  /** Replace one variant in the snapshot, e.g. after a single-row sync. */
  async updateVariant(id: string, variant: SnapshotVariant): Promise<SessionFile> {
    const s = await this.loadOpen(id)
    const i = s.snapshot.data.variants.findIndex((v) => v.variantId === variant.variantId)
    if (i === -1) throw new Error('That variant is not in this count’s Shopify snapshot.')
    s.snapshot.data.variants[i] = withBaseline(variant, s.snapshot.data.variants[i], variant.syncedAt ?? new Date().toISOString())
    await s.snapshot.write()
    // SKU/barcode may have changed in Shopify too; totals need recomputing.
    s.index = null
    s.counts.data.rev++
    await s.counts.write()
    return this.get(id)
  }

  /** Flag a variant for a manual recount, or remove the flag. Only session.json is written. */
  async setInvestigating(id: string, variantId: string, on: boolean): Promise<Session> {
    const s = await this.loadOpen(id)
    const session = s.meta.data.session
    const was = session.investigating?.includes(variantId) ?? false
    if (was === on) return session
    const set = (flagged: boolean) => {
      const others = (session.investigating ?? []).filter((v) => v !== variantId)
      session.investigating = flagged ? [...others, variantId] : others
    }
    set(on)
    try {
      await s.meta.write()
    } catch (err) {
      // Not saved, so don't let the next read show it as if it were.
      set(was)
      throw err
    }
    return session
  }

  /**
   * Mark a count as completed. From then on its counts and Shopify numbers
   * are locked: scans, overwrites, refreshes, row syncs and flag changes are refused.
   */
  async complete(id: string): Promise<Session> {
    const s = await this.load(id)
    const session = s.meta.data.session
    if (!session.closedAt) {
      session.closedAt = new Date().toISOString()
      await s.meta.write()
    }
    return session
  }

  /** Move a count's folder to the Trash. It can be restored from there. */
  async delete(id: string): Promise<void> {
    this.assertId(id)
    this.loaded.delete(id)
    await this.trash(this.folder(id))
  }

  /** Record one scan (+1) of `rawCode`. */
  scan(id: string, rawCode: string): Promise<ScanResult> {
    const code = normalizeCode(rawCode)
    if (!code) throw new Error('Empty code')
    return this.record(id, { kind: 'add', code, at: new Date().toISOString(), delta: 1 })
  }

  /** Replace the count for `rawCode` with an exact value. */
  overwrite(id: string, rawCode: string, value: number): Promise<ScanResult> {
    const code = normalizeCode(rawCode)
    if (!code) throw new Error('Empty code')
    if (!Number.isInteger(value) || value < 0) throw new Error('Count must be a whole number ≥ 0')
    return this.record(id, { kind: 'set', code, at: new Date().toISOString(), value })
  }

  private async record(id: string, event: ScanEvent): Promise<ScanResult> {
    const s = await this.loadOpen(id)
    const matches = lookupCode(this.index(s), event.code)
    // Event and derived count are saved in the same (small) write, so a crash
    // loses at most the scan in flight.
    const data = s.counts.data
    data.events.push(event)
    const count = applyEvent(data.counts, event, matches.length === 1 ? matches[0].variantId : null)
    data.rev++
    await s.counts.write()
    return { count, matches }
  }

  // --- Sessions list ---

  /**
   * Cached totals when still valid; otherwise recompute once and cache.
   * Validity is checked with file mtimes, so an unchanged count costs two
   * stat calls and one small read, not parsing its catalog and scan log.
   */
  private async summary(id: string): Promise<SessionSummary> {
    const meta = await this.readMeta(id)
    const key = await this.summaryKey(id)
    const cached = meta.data.summary
    if (cached && cached.key === key) {
      const { key: _k, ...totals } = cached
      return { ...meta.data.session, ...totals }
    }
    const fresh = summarize(await this.get(id))
    const { units, codes, mismatched, lastScanAt } = fresh
    const summary = { units, codes, mismatched, lastScanAt, key }
    const target = this.loaded.get(id)?.meta ?? meta
    target.data.summary = summary
    await target.write()
    return fresh
  }

  private async summaryKey(id: string): Promise<string> {
    const folder = this.folder(id)
    const [c, sn] = await Promise.all([
      stat(join(folder, 'counts.json')).catch(() => null),
      stat(join(folder, 'snapshot.json')).catch(() => null)
    ])
    // Whole milliseconds: sub-ms precision isn't preserved by copies/restores.
    const ms = (n: number | undefined) => Math.trunc(n ?? 0)
    return `${ms(c?.mtimeMs)}:${c?.size ?? 0}:${ms(sn?.mtimeMs)}:${sn?.size ?? 0}`
  }

  private async readMeta(id: string): Promise<Low<MetaFile>> {
    const l = this.loaded.get(id)
    if (l) return l.meta
    const meta = new Low<MetaFile>(new JSONFile(join(this.folder(id), 'session.json')), null as unknown as MetaFile)
    await meta.read()
    if (!meta.data?.session) throw new Error('session.json missing or unreadable')
    return meta
  }

  // --- Loading ---

  private async load(id: string): Promise<Loaded> {
    this.assertId(id)
    await this.migrateLegacy()
    const hit = this.loaded.get(id)
    if (hit) {
      // Refresh LRU position.
      this.loaded.delete(id)
      this.loaded.set(id, hit)
      return hit
    }
    const folder = this.folder(id)
    const meta = new Low<MetaFile>(new JSONFile(join(folder, 'session.json')), null as unknown as MetaFile)
    const snapshot = new Low<SnapshotFile>(new JSONFile(join(folder, 'snapshot.json')), { variants: [] })
    const counts = new Low<CountsFile>(new JSONFile(join(folder, 'counts.json')), { rev: 0, counts: {}, events: [] })
    await Promise.all([meta.read(), snapshot.read(), counts.read()])
    if (!meta.data?.session) throw new Error(`Count ${id} not found or unreadable`)
    const entry: Loaded = { meta, snapshot, counts, index: null }
    this.loaded.set(id, entry)
    while (this.loaded.size > MAX_LOADED) this.loaded.delete(this.loaded.keys().next().value!)
    return entry
  }

  /** Load a count that can still be changed; completed counts are locked. */
  private async loadOpen(id: string): Promise<Loaded> {
    const s = await this.load(id)
    if (s.meta.data.session.closedAt) throw new Error('This count is completed, so it can no longer be changed.')
    return s
  }

  private index(s: Loaded): Map<string, SnapshotVariant[]> {
    s.index ??= buildCodeIndex(s.snapshot.data.variants)
    return s.index
  }

  private async writeNew(
    session: Session,
    variants: SnapshotVariant[],
    counts: Record<string, Count>,
    events: ScanEvent[]
  ): Promise<void> {
    const folder = this.folder(session.id)
    await mkdir(folder, { recursive: true })
    // Snapshot and counts first, session.json last: list() only sees a count
    // once its session.json exists.
    await new Low<SnapshotFile>(new JSONFile(join(folder, 'snapshot.json')), { variants }).write()
    await new Low<CountsFile>(new JSONFile(join(folder, 'counts.json')), { rev: events.length, counts, events }).write()
    await new Low<MetaFile>(new JSONFile(join(folder, 'session.json')), { version: 2, session, summary: null }).write()
  }

  /** Counts saved as one <id>.json file (before the split) move to the folder layout. */
  private async migrateLegacy(): Promise<void> {
    if (this.migrated) return
    this.migrated = true
    await mkdir(this.dir, { recursive: true })
    for (const f of await readdir(this.dir)) {
      const id = f.slice(0, -'.json'.length)
      if (!f.endsWith('.json') || !ID_PATTERN.test(id)) continue
      const legacyPath = join(this.dir, f)
      try {
        const legacy = new Low<LegacyFile>(new JSONFile(legacyPath), null as unknown as LegacyFile)
        await legacy.read()
        const d = legacy.data
        if (!d?.session) throw new Error('not a Tally count')
        await this.writeNew(d.session, d.snapshot ?? [], d.counts ?? {}, d.events ?? [])
        // Keep the original next to the new files as a backup.
        await rename(legacyPath, join(this.folder(id), 'legacy-v1.json'))
        console.log(`Migrated count ${id} to the folder layout`)
      } catch (err) {
        console.error(`Couldn't migrate ${f}; left as is`, err)
      }
    }
  }

  private async ids(): Promise<string[]> {
    const ids: string[] = []
    for (const name of await readdir(this.dir)) {
      if (!ID_PATTERN.test(name)) continue
      try {
        if ((await stat(join(this.dir, name, 'session.json'))).isFile()) ids.push(name)
      } catch {
        // Folder without session.json (e.g. half-written); skip.
      }
    }
    return ids
  }

  private assertId(id: string): void {
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid session id: ${id}`)
  }

  private folder(id: string): string {
    return join(this.dir, id)
  }
}

/**
 * Keep the numbers this count started with (see SnapshotVariant.baseline), so
 * syncing a row after fixing on-hand in Shopify doesn't erase its loss. The
 * only thing filled in later is a cost/price the earlier download didn't have.
 */
export function withBaseline(next: SnapshotVariant, prev: SnapshotVariant | undefined, at: string): SnapshotVariant {
  const base = prev?.baseline ?? (prev ? baselineOf(prev, at) : baselineOf(next, at))
  const baseline = { ...base }
  if (baseline.unitCost === undefined && next.unitCost !== undefined) baseline.unitCost = next.unitCost
  if (baseline.price === undefined && next.price !== undefined) baseline.price = next.price
  return { ...next, baseline }
}

function baselineOf(v: SnapshotVariant, at: string) {
  return { onHand: v.onHand, unitCost: v.unitCost, price: v.price, at }
}

function defaultName(): string {
  return `Year-end ${new Date().getFullYear()}`
}
