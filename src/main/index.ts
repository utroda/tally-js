import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { SessionStore } from './sessions'
import { SettingsStore } from './settings'

app.setName('Tally')
// Dev/test only: keep scratch runs out of the real Application Support folder.
if (!app.isPackaged && process.env['TALLY_USER_DATA']) {
  app.setPath('userData', process.env['TALLY_USER_DATA'])
}

const here = fileURLToPath(new URL('.', import.meta.url))
const userData = app.getPath('userData') // ~/Library/Application Support/Tally
const sessions = new SessionStore(join(userData, 'sessions'), (path) => shell.trashItem(path))
const settings = new SettingsStore(join(userData, 'settings.json'))

function registerIpc(): void {
  ipcMain.handle('sessions:list', () => sessions.list())
  ipcMain.handle('sessions:create', (_e, name: string) => sessions.create(String(name ?? '')))
  ipcMain.handle('sessions:delete', (_e, id: string) => sessions.delete(String(id)))
  ipcMain.handle('sessions:open', (_e, id: string) => sessions.get(String(id)))
  ipcMain.handle('sessions:scan', (_e, id: string, code: string) =>
    sessions.scan(String(id), String(code))
  )
  ipcMain.handle('sessions:overwrite', (_e, id: string, code: string, value: number) =>
    sessions.overwrite(String(id), String(code), Number(value))
  )
  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:update', (_e, patch) => settings.update(patch ?? {}))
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
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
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
