import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Low } from 'lowdb'
import { JSONFile } from 'lowdb/node'
import { applyEvent, normalizeCode, summarize } from '@shared/counts'
import type {
  ScanEvent,
  ScanResult,
  Session,
  SessionFile,
  SessionSummary,
  SnapshotVariant
} from '@shared/types'

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * One lowdb JSON file per count session, so an old count can be reopened and a
 * corrupt file only affects that one count. All writes happen here, in the
 * main process.
 */
export class SessionStore {
  private open = new Map<string, Low<SessionFile>>()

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

  async create(name: string): Promise<Session> {
    const session: Session = {
      id: randomUUID(),
      name: name.trim() || defaultName(),
      createdAt: new Date().toISOString(),
      closedAt: null,
      locationId: null,
      snapshotAt: null
    }
    await mkdir(this.dir, { recursive: true })
    const db = new Low<SessionFile>(new JSONFile(this.path(session.id)), {
      version: 1,
      session,
      snapshot: [],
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

  /** Move a session's file to the Trash. It can be restored from there. */
  async delete(id: string): Promise<void> {
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid session id: ${id}`)
    this.open.delete(id)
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
    const variant = findVariant(db.data.snapshot, event.code)
    // Event and derived count are saved in the same write, so a crash loses at
    // most the scan in flight.
    db.data.events.push(event)
    const count = applyEvent(db.data.counts, event, variant?.variantId ?? null)
    await db.write()
    return { count, variant }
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

/**
 * Placeholder lookup: exact match on SKU, then barcode. Milestone 3 replaces
 * this with an index that also handles UPC-A/EAN-13 leading zeros and
 * duplicate codes.
 */
function findVariant(snapshot: SnapshotVariant[], code: string): SnapshotVariant | null {
  return (
    snapshot.find((v) => v.sku && normalizeCode(v.sku) === code) ??
    snapshot.find((v) => v.barcode && normalizeCode(v.barcode) === code) ??
    null
  )
}

function defaultName(): string {
  return `Year-end ${new Date().getFullYear()}`
}
