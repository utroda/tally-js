import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Low } from 'lowdb'
import { JSONFile } from 'lowdb/node'
import { applyEvent, normalizeCode } from '@shared/counts'
import { buildCodeIndex, lookupCode, summarize } from '@shared/status'
import type {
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
}

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * One lowdb JSON file per count session, so an old count can be reopened and a
 * corrupt file only affects that one count. All writes happen here, in the
 * main process.
 */
export class SessionStore {
  private open = new Map<string, Low<SessionFile>>()
  /** Per-session SKU/barcode index, rebuilt when the snapshot changes. */
  private indexes = new Map<string, Map<string, SnapshotVariant[]>>()

  /**
   * @param trash Moves a file somewhere recoverable (the macOS Trash in the
   *   app); injected so this class stays free of Electron imports.
   */
  constructor(
    private dir: string,
    private trash: (path: string) => Promise<void>
  ) {}

  async list(): Promise<SessionSummary[]> {
    await mkdir(this.dir, { recursive: true })
    const ids = (await readdir(this.dir))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .filter((id) => ID_PATTERN.test(id))

    const summaries: SessionSummary[] = []
    for (const id of ids) {
      try {
        summaries.push(summarize((await this.db(id)).data))
      } catch (err) {
        console.error(`Skipping unreadable session file ${id}.json`, err)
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
      snapshotAt: snapshot?.takenAt ?? null
    }
    await mkdir(this.dir, { recursive: true })
    const db = new Low<SessionFile>(new JSONFile(this.path(session.id)), {
      version: 1,
      session,
      snapshot: snapshot?.variants ?? [],
      counts: {},
      events: []
    })
    await db.write()
    this.open.set(session.id, db)
    return session
  }

  async get(id: string): Promise<SessionFile> {
    return (await this.db(id)).data
  }

  /**
   * Replace the Shopify snapshot (e.g. "Refresh Shopify numbers" before
   * export). Counts and scan events are untouched; only which variant each
   * code points at is recomputed.
   */
  async applySnapshot(id: string, snapshot: SnapshotInput): Promise<SessionFile> {
    const db = await this.db(id)
    db.data.snapshot = snapshot.variants
    db.data.session.snapshotAt = snapshot.takenAt
    db.data.session.locationId = snapshot.locationId
    this.indexes.delete(id)
    const index = this.index(id, db.data)
    for (const count of Object.values(db.data.counts)) {
      const matches = lookupCode(index, count.code)
      count.variantId = matches.length === 1 ? matches[0].variantId : null
    }
    await db.write()
    return db.data
  }

  /** Replace one variant in the snapshot, e.g. after a single-row sync. */
  async updateVariant(id: string, variant: SnapshotVariant): Promise<SessionFile> {
    const db = await this.db(id)
    const i = db.data.snapshot.findIndex((v) => v.variantId === variant.variantId)
    if (i === -1) throw new Error('That variant is not in this count’s Shopify snapshot.')
    db.data.snapshot[i] = variant
    // SKU/barcode may have changed in Shopify too.
    this.indexes.delete(id)
    await db.write()
    return db.data
  }

  /** Move a session's file to the Trash. It can be restored from there. */
  async delete(id: string): Promise<void> {
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid session id: ${id}`)
    this.open.delete(id)
    this.indexes.delete(id)
    await this.trash(this.path(id))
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
    const db = await this.db(id)
    const matches = lookupCode(this.index(id, db.data), event.code)
    // Event and derived count are saved in the same write, so a crash loses at
    // most the scan in flight.
    db.data.events.push(event)
    const count = applyEvent(db.data.counts, event, matches.length === 1 ? matches[0].variantId : null)
    await db.write()
    return { count, matches }
  }

  private index(id: string, data: SessionFile): Map<string, SnapshotVariant[]> {
    let index = this.indexes.get(id)
    if (!index) {
      index = buildCodeIndex(data.snapshot)
      this.indexes.set(id, index)
    }
    return index
  }

  private async db(id: string): Promise<Low<SessionFile>> {
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid session id: ${id}`)
    let db = this.open.get(id)
    if (!db) {
      db = new Low<SessionFile>(new JSONFile(this.path(id)), null as unknown as SessionFile)
      await db.read()
      if (!db.data?.session) throw new Error(`Session ${id} not found or unreadable`)
      this.open.set(id, db)
    }
    return db
  }

  private path(id: string): string {
    return join(this.dir, `${id}.json`)
  }
}

function defaultName(): string {
  return `Year-end ${new Date().getFullYear()}`
}
