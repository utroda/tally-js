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
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(blob)
      this.cache = JSON.parse(result) as Credentials
      // The Keychain key was rotated or upgraded: save under the new one.
      if (shouldReEncrypt) await this.write(this.cache)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('Could not read saved Shopify credentials', err)
      }
      this.cache = null
    }
    return this.cache
  }

  async set(creds: Credentials): Promise<void> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('Keychain encryption is not available, so credentials cannot be saved safely.')
    }
    await this.write(creds)
    this.cache = creds
  }

  private async write(creds: Credentials): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file, await safeStorage.encryptStringAsync(JSON.stringify(creds)), { mode: 0o600 })
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true })
    this.cache = null
  }
}
