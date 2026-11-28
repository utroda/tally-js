import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'

export interface Credentials {
  clientId: string
  clientSecret: string
}

/**
 * Shopify client ID + secret, encrypted with Electron safeStorage (the key
 * lives in the macOS Keychain). Only the encrypted blob touches disk, and the
 * secret never crosses to the renderer.
 */
export class CredentialStore {
  private cache: Credentials | null | undefined

  constructor(private file: string) {}

  async get(): Promise<Credentials | null> {
    if (this.cache !== undefined) return this.cache
    try {
      const blob = await readFile(this.file)
      this.cache = JSON.parse(safeStorage.decryptString(blob)) as Credentials
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('Could not read saved Shopify credentials', err)
      }
      this.cache = null
    }
    return this.cache
  }

  async set(creds: Credentials): Promise<void> {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Keychain encryption is not available, so credentials cannot be saved safely.')
    }
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file, safeStorage.encryptString(JSON.stringify(creds)), { mode: 0o600 })
    this.cache = creds
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true })
    this.cache = null
  }
}
