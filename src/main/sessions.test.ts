import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SnapshotVariant } from '@shared/types'
import { SessionStore } from './sessions'

const v = (id: string, sku: string, onHand: number): SnapshotVariant => ({
  variantId: `gid://shopify/ProductVariant/${id}`,
  productId: `gid://shopify/Product/${id}`,
  sku,
  barcode: null,
  productTitle: `Product ${id}`,
  variantTitle: 'Default Title',
  imageUrl: null,
  onHand
})
const snap = (variants: SnapshotVariant[]) => ({ variants, takenAt: new Date().toISOString(), locationId: 'gid://shopify/Location/1' })

let dir: string
let trashed: string[]
let store: SessionStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tally-sessions-'))
  trashed = []
  store = new SessionStore(dir, async (p) => {
    trashed.push(p)
    await rm(p, { recursive: true, force: true })
  })
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const readJson = async (id: string, file: string) => JSON.parse(await readFile(join(dir, id, file), 'utf8'))

describe('SessionStore', () => {
  it('splits a count into session, snapshot and counts files', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 2)]))
    expect((await readdir(join(dir, s.id))).sort()).toEqual(['counts.json', 'session.json', 'snapshot.json'])
    expect((await readJson(s.id, 'snapshot.json')).variants).toHaveLength(1)
  })

  it('writes scans to counts.json only, never re-writing the catalog', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 2)]))
    const before = (await stat(join(dir, s.id, 'snapshot.json'))).mtimeMs
    await new Promise((r) => setTimeout(r, 20))
    const r1 = await store.scan(s.id, 'a')
    const r2 = await store.scan(s.id, 'A')
    expect(r2.count.count).toBe(2)
    expect(r1.matches.map((m) => m.sku)).toEqual(['A'])
    expect((await stat(join(dir, s.id, 'snapshot.json'))).mtimeMs).toBe(before)
    const counts = await readJson(s.id, 'counts.json')
    expect(counts.counts.A.count).toBe(2)
    expect(counts.events).toHaveLength(2)
  })

  it('locks a completed count against scans, overwrites and Shopify updates', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 2)]))
    await store.scan(s.id, 'A')
    const done = await store.complete(s.id)
    expect(done.closedAt).toEqual(expect.any(String))
    expect((await store.complete(s.id)).closedAt).toBe(done.closedAt)

    await expect(store.scan(s.id, 'A')).rejects.toThrow(/completed/)
    await expect(store.overwrite(s.id, 'A', 5)).rejects.toThrow(/completed/)
    await expect(store.updateVariant(s.id, v('1', 'A', 9))).rejects.toThrow(/completed/)
    await expect(store.applySnapshot(s.id, snap([v('1', 'A', 9)]))).rejects.toThrow(/completed/)

    const cold = new SessionStore(dir, async () => undefined)
    expect((await cold.list())[0]).toMatchObject({ closedAt: done.closedAt, units: 1 })
    expect((await cold.get(s.id)).counts.A.count).toBe(1)
  })

  it('caches Sessions-list totals and refreshes them after a scan', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 2), v('2', 'B', 1)]))
    await store.scan(s.id, 'A')
    expect((await store.list())[0]).toMatchObject({ units: 1, codes: 1, mismatched: 1 })
    expect((await readJson(s.id, 'session.json')).summary).toMatchObject({ units: 1 })

    await new Promise((r) => setTimeout(r, 20))
    await store.scan(s.id, 'A')
    expect((await store.list())[0]).toMatchObject({ units: 2, mismatched: 0 })
  })

  it('serves cached totals without reading the catalog or scan log', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 1)]))
    await store.scan(s.id, 'A')
    await store.list() // computes and caches
    // Corrupt both big files but keep their size and mtime, so the cache key is unchanged.
    for (const f of ['snapshot.json', 'counts.json']) {
      const p = join(dir, s.id, f)
      const st = await stat(p)
      await writeFile(p, 'x'.repeat(st.size))
      await utimes(p, st.atimeMs / 1000, st.mtimeMs / 1000)
    }
    const cold = new SessionStore(dir, async () => undefined)
    expect(await cold.list()).toMatchObject([{ name: 'Shelf A', units: 1, mismatched: 0 }])
  })

  it('skips a count whose files are unreadable instead of failing the list', async () => {
    const good = await store.create('Good')
    const bad = await store.create('Bad')
    await writeFile(join(dir, bad.id, 'session.json'), '{not json')
    expect((await new SessionStore(dir, async () => undefined).list()).map((x) => x.id)).toEqual([good.id])
  })

  it('applySnapshot replaces the catalog and re-points counts without touching them', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 5)]))
    await store.scan(s.id, 'B') // unknown for now
    const after = await store.applySnapshot(s.id, snap([v('1', 'A', 4), v('2', 'B', 1)]))
    expect(after.counts.B).toMatchObject({ count: 1, variantId: 'gid://shopify/ProductVariant/2' })
    expect(after.snapshot.find((x) => x.sku === 'A')?.onHand).toBe(4)
  })

  it('updateVariant changes one variant and refreshes lookups', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 5)]))
    await store.updateVariant(s.id, { ...v('1', 'A2', 3), syncedAt: 'now' })
    expect((await store.scan(s.id, 'A2')).matches).toHaveLength(1)
    expect((await store.get(s.id)).snapshot[0]).toMatchObject({ onHand: 3, syncedAt: 'now' })
  })

  it('moves the whole folder to the trash on delete', async () => {
    const s = await store.create('Shelf A')
    await store.delete(s.id)
    expect(trashed).toEqual([join(dir, s.id)])
    expect(await store.list()).toEqual([])
  })

  it('keeps data correct when counts are evicted from memory', async () => {
    const ids: string[] = []
    for (const name of ['1', '2', '3']) ids.push((await store.create(name, snap([v(name, `S${name}`, 1)]))).id)
    for (const id of ids) await store.scan(id, `S${(await store.get(id)).session.name}`)
    for (const id of ids) await store.scan(id, `S${(await store.get(id)).session.name}`)
    for (const id of ids) expect(Object.values((await store.get(id)).counts)[0].count).toBe(2)
  })

  it('migrates a single-file (v1) count into the folder layout and keeps a backup', async () => {
    const id = '11111111-2222-4333-8444-555555555555'
    const legacy = {
      version: 1,
      session: { id, name: 'Old count', createdAt: '2026-11-01T00:00:00Z', closedAt: null, locationId: null, snapshotAt: null },
      snapshot: [v('1', 'A', 1)],
      counts: { A: { code: 'A', variantId: null, count: 3, firstScannedAt: 't', lastScannedAt: 't' } },
      events: [{ kind: 'set', code: 'A', at: 't', value: 3 }]
    }
    await writeFile(join(dir, `${id}.json`), JSON.stringify(legacy))
    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ name: 'Old count', units: 3 })
    expect(existsSync(join(dir, `${id}.json`))).toBe(false)
    expect(existsSync(join(dir, id, 'legacy-v1.json'))).toBe(true)
    expect((await store.scan(id, 'A')).count.count).toBe(4)
  })
})

describe('baseline', () => {
  it('keeps the starting on-hand and cost through row sync and refresh', async () => {
    const s = await store.create('Shelf A', snap([{ ...v('1', 'A', 5), unitCost: 2, price: 5 }]))
    await store.updateVariant(s.id, { ...v('1', 'A', 3), unitCost: 9, price: 9, syncedAt: 'now' })
    await store.applySnapshot(s.id, snap([{ ...v('1', 'A', 3), unitCost: 9, price: 9 }]))
    const variant = (await store.get(s.id)).snapshot[0]
    expect(variant.onHand).toBe(3)
    expect(variant.baseline).toMatchObject({ onHand: 5, unitCost: 2, price: 5 })
  })

  it('fills in a cost the first download did not have', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 5)])) // no unitCost key
    await store.applySnapshot(s.id, snap([{ ...v('1', 'A', 4), unitCost: 2, price: null }]))
    expect((await store.get(s.id)).snapshot[0].baseline).toMatchObject({ onHand: 5, unitCost: 2, price: null })
  })
})

describe('investigating', () => {
  const A = 'gid://shopify/ProductVariant/1'
  const B = 'gid://shopify/ProductVariant/2'
  const reopened = async (id: string) => (await new SessionStore(dir, async () => undefined).get(id)).session.investigating

  it('saves a flag once and removes it again', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 5), v('2', 'B', 1)]))
    await store.setInvestigating(s.id, A, true)
    await store.setInvestigating(s.id, B, true)
    expect((await store.setInvestigating(s.id, A, true)).investigating).toEqual([A, B])
    expect(await reopened(s.id)).toEqual([A, B])

    await store.setInvestigating(s.id, A, false)
    expect(await reopened(s.id)).toEqual([B])
  })

  it('keeps the flag through scans, overwrites, row sync and refresh', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 5)]))
    await store.setInvestigating(s.id, A, true)
    await store.scan(s.id, 'A')
    expect(await reopened(s.id)).toEqual([A])
    await store.overwrite(s.id, 'A', 3)
    expect(await reopened(s.id)).toEqual([A])
    expect((await store.updateVariant(s.id, v('1', 'A', 3))).session.investigating).toEqual([A])
    expect((await store.applySnapshot(s.id, snap([v('1', 'A', 4)]))).session.investigating).toEqual([A])
    expect(await reopened(s.id)).toEqual([A])
  })

  it('is locked on a completed count, which keeps its flags', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 5), v('2', 'B', 1)]))
    await store.setInvestigating(s.id, A, true)
    await store.complete(s.id)
    await expect(store.setInvestigating(s.id, B, true)).rejects.toThrow(/completed/)
    await expect(store.setInvestigating(s.id, A, false)).rejects.toThrow(/completed/)
    expect(await reopened(s.id)).toEqual([A])
  })

  it('writes session.json only', async () => {
    const s = await store.create('Shelf A', snap([v('1', 'A', 5)]))
    const mtimes = () => Promise.all(['snapshot.json', 'counts.json'].map(async (f) => (await stat(join(dir, s.id, f))).mtimeMs))
    const before = await mtimes()
    await new Promise((r) => setTimeout(r, 20))
    await store.setInvestigating(s.id, A, true)
    expect(await mtimes()).toEqual(before)
    expect((await readJson(s.id, 'session.json')).session.investigating).toEqual([A])
  })
})
