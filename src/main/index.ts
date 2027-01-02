import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, ipcMain, shell, type WebContents } from 'electron'
import type { DownloadResult, ShopifyCredentialsInput, ShopifyStatus } from '@shared/types'
import { CredentialStore } from './credentials'
import { SessionStore, type SnapshotInput } from './sessions'
import { SettingsStore } from './settings'
import { normalizeDomain, ShopifyClient, ShopifyError } from './shopify'

app.setName('Tally')
// Dev/test only: keep scratch runs out of the real Application Support folder.
if (!app.isPackaged && process.env['TALLY_USER_DATA']) {
  app.setPath('userData', process.env['TALLY_USER_DATA'])
}

const here = fileURLToPath(new URL('.', import.meta.url))
const userData = app.getPath('userData') // ~/Library/Application Support/Tally
const sessions = new SessionStore(join(userData, 'sessions'), (path) => shell.trashItem(path))
const settings = new SettingsStore(join(userData, 'settings.json'))
const credentials = new CredentialStore(join(userData, 'shopify-credentials.bin'))
const shopify = new ShopifyClient(
  async () => {
    const domain = settings.get().storeDomain
    const creds = await credentials.get()
    return domain && creds ? { domain, ...creds } : null
  },
  // Dev/test only: point at a local mock Shopify. Ignored in packaged builds.
  !app.isPackaged ? process.env['TALLY_SHOPIFY_BASE_URL'] : undefined
)

/** Catalog downloads, kept in memory until a session claims the result. */
const downloads = new Map<string, { controller: AbortController; result?: SnapshotInput }>()

async function shopifyStatus(): Promise<ShopifyStatus> {
  const s = settings.get()
  const creds = await credentials.get()
  return {
    domain: s.storeDomain,
    clientId: creds?.clientId ?? null,
    hasSecret: Boolean(creds?.clientSecret),
    locationId: s.locationId,
    locationName: s.locationName
  }
}

async function saveCredentials(input: ShopifyCredentialsInput): Promise<ShopifyStatus> {
  const domain = normalizeDomain(String(input?.domain ?? ''))
  const clientId = String(input?.clientId ?? '').trim()
  const newSecret = String(input?.clientSecret ?? '').trim()
  const existing = await credentials.get()
  const clientSecret = newSecret || existing?.clientSecret || ''
  if (!clientId) throw new ShopifyError('Client ID is required.')
  if (!clientSecret) throw new ShopifyError('Client secret is required.')

  const prev = settings.get()
  await credentials.set({ clientId, clientSecret })
  // A different store means the old location no longer applies.
  await settings.update(
    prev.storeDomain === domain ? { storeDomain: domain } : { storeDomain: domain, locationId: null, locationName: null }
  )
  shopify.invalidate()
  return shopifyStatus()
}

function startDownload(sender: WebContents): string {
  const locationId = settings.get().locationId
  if (!locationId) throw new ShopifyError('Choose a Shopify location in Settings first.')
  const downloadId = randomUUID()
  const controller = new AbortController()
  const entry: { controller: AbortController; result?: SnapshotInput } = { controller }
  downloads.set(downloadId, entry)

  const send = (channel: string, payload: unknown) => {
    if (!sender.isDestroyed()) sender.send(channel, payload)
  }
  const takenAt = new Date().toISOString()
  shopify
    .downloadSnapshot(
      locationId,
      (done, total, phase) => send('shopify:progress', { downloadId, done, total, phase }),
      controller.signal
    )
    .then(({ variants, currency }) => {
      entry.result = { variants, takenAt, locationId, currency }
      send('shopify:done', { downloadId, ok: true, variants: variants.length } satisfies DownloadResult)
    })
    .catch((err: unknown) => {
      downloads.delete(downloadId)
      const cancelled = controller.signal.aborted
      const error = cancelled ? 'Cancelled' : err instanceof Error ? err.message : String(err)
      send('shopify:done', { downloadId, ok: false, cancelled, error } satisfies DownloadResult)
    })
  return downloadId
}

function takeDownload(downloadId: string): SnapshotInput {
  const entry = downloads.get(downloadId)
  if (!entry?.result) throw new Error('That Shopify download is not finished or no longer available.')
  downloads.delete(downloadId)
  return entry.result
}

function registerIpc(): void {
  ipcMain.handle('sessions:list', () => sessions.list())
  ipcMain.handle('sessions:create', (_e, name: string, downloadId?: string) =>
    sessions.create(String(name ?? ''), downloadId ? takeDownload(String(downloadId)) : undefined)
  )
  ipcMain.handle('sessions:syncVariant', async (_e, id: string, variantId: string) => {
    const file = await sessions.get(String(id))
    // Checked again on save; this just skips the Shopify call.
    if (file.session.closedAt) throw new Error('This count is completed, so it can no longer be changed.')
    const locationId = file.session.locationId ?? settings.get().locationId
    if (!locationId) throw new ShopifyError('This count has no Shopify location.')
    const variant = await shopify.fetchVariant(String(variantId), locationId)
    return sessions.updateVariant(String(id), variant)
  })
  ipcMain.handle('sessions:applySnapshot', (_e, id: string, downloadId: string) =>
    sessions.applySnapshot(String(id), takeDownload(String(downloadId)))
  )
  ipcMain.handle('sessions:setInvestigating', (_e, id: string, variantId: string, on: boolean) =>
    sessions.setInvestigating(String(id), String(variantId), Boolean(on))
  )
  ipcMain.handle('sessions:complete', (_e, id: string) => sessions.complete(String(id)))
  ipcMain.handle('sessions:delete', (_e, id: string) => sessions.delete(String(id)))
  ipcMain.handle('sessions:open', (_e, id: string) => sessions.get(String(id)))
  ipcMain.handle('sessions:scan', (_e, id: string, code: string) =>
    sessions.scan(String(id), String(code))
  )
  ipcMain.handle('sessions:overwrite', (_e, id: string, code: string, value: number) =>
    sessions.overwrite(String(id), String(code), Number(value))
  )
  ipcMain.handle('settings:get', () => settings.get())
  // The renderer may only change scanner preferences here; Shopify settings go
  // through the shopify:* handlers below.
  ipcMain.handle('settings:update', (_e, patch) =>
    settings.update({
      scannerGapMs: patch?.scannerGapMs,
      minCodeLength: patch?.minCodeLength,
      sounds: patch?.sounds
    })
  )

  ipcMain.handle('shopify:status', () => shopifyStatus())
  ipcMain.handle('shopify:saveCredentials', (_e, input: ShopifyCredentialsInput) => saveCredentials(input))
  ipcMain.handle('shopify:clearCredentials', async () => {
    await credentials.clear()
    await settings.update({ locationId: null, locationName: null })
    shopify.invalidate()
    return shopifyStatus()
  })
  ipcMain.handle('shopify:test', async () => {
    const result = await shopify.test()
    // One location (the plan's assumption) is chosen automatically.
    if (result.locations.length === 1 && !settings.get().locationId) {
      await settings.update({ locationId: result.locations[0].id, locationName: result.locations[0].name })
    }
    return result
  })
  ipcMain.handle('shopify:setLocation', async (_e, id: string, name: string) => {
    await settings.update({ locationId: String(id), locationName: String(name) })
    return shopifyStatus()
  })
  ipcMain.handle('shopify:startDownload', (e) => startDownload(e.sender))
  ipcMain.handle('shopify:cancelDownload', (_e, downloadId: string) => {
    downloads.get(String(downloadId))?.controller.abort()
    downloads.delete(String(downloadId))
  })
}

function isShopifyAdminUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && (u.hostname === 'admin.shopify.com' || u.hostname.endsWith('.myshopify.com'))
  } catch {
    return false
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 20, y: 20 },
    backgroundColor: '#F4F5F7',
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => win.show())

  // The renderer never navigates or opens windows; send external links to the browser.
  // Links (e.g. Review → Shopify admin) open in the browser, and only to Shopify.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isShopifyAdminUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(here, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  // Packaged builds get the icon from the bundle; in dev, show it in the Dock too.
  if (!app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'))
  await settings.load()
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
