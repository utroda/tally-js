import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Low } from 'lowdb'
import { JSONFile } from 'lowdb/node'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'

/** settings.json — non-secret preferences only. Credentials go to the Keychain (Milestone 3). */
export class SettingsStore {
  private db: Low<Settings>

  constructor(private file: string) {
    this.db = new Low<Settings>(new JSONFile(file), { ...DEFAULT_SETTINGS })
  }

  async load(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    await this.db.read()
    // Fill in keys added in newer versions.
    this.db.data = { ...DEFAULT_SETTINGS, ...this.db.data }
  }

  get(): Settings {
    return { ...this.db.data }
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = { ...this.db.data }
    if (patch.scannerGapMs !== undefined) next.scannerGapMs = clampInt(patch.scannerGapMs, 10, 500)
    if (patch.minCodeLength !== undefined) next.minCodeLength = clampInt(patch.minCodeLength, 1, 64)
    if (patch.sounds !== undefined) next.sounds = Boolean(patch.sounds)
    if (patch.foundSound !== undefined) next.foundSound = Boolean(patch.foundSound)
    if (patch.storeDomain !== undefined) next.storeDomain = patch.storeDomain?.trim() || null
    if (patch.locationId !== undefined) next.locationId = patch.locationId || null
    if (patch.locationName !== undefined) next.locationName = patch.locationName || null
    this.db.data = next
    await this.db.write()
    return this.get()
  }
}

function clampInt(value: number, min: number, max: number): number {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) throw new Error('Expected a number')
  return Math.min(max, Math.max(min, n))
}
