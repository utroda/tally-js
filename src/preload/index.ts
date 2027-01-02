import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DownloadProgress, DownloadResult, TallyApi } from '@shared/types'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: TallyApi = {
  sessions: {
    list: () => ipcRenderer.invoke('sessions:list'),
    create: (name, downloadId) => ipcRenderer.invoke('sessions:create', name, downloadId),
    open: (id) => ipcRenderer.invoke('sessions:open', id),
    complete: (id) => ipcRenderer.invoke('sessions:complete', id),
    delete: (id) => ipcRenderer.invoke('sessions:delete', id),
    scan: (id, code) => ipcRenderer.invoke('sessions:scan', id, code),
    overwrite: (id, code, value) => ipcRenderer.invoke('sessions:overwrite', id, code, value),
    applySnapshot: (id, downloadId) => ipcRenderer.invoke('sessions:applySnapshot', id, downloadId),
    syncVariant: (id, variantId) => ipcRenderer.invoke('sessions:syncVariant', id, variantId),
    setInvestigating: (id, variantId, on) => ipcRenderer.invoke('sessions:setInvestigating', id, variantId, on)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch)
  },
  shopify: {
    status: () => ipcRenderer.invoke('shopify:status'),
    saveCredentials: (input) => ipcRenderer.invoke('shopify:saveCredentials', input),
    clearCredentials: () => ipcRenderer.invoke('shopify:clearCredentials'),
    test: () => ipcRenderer.invoke('shopify:test'),
    setLocation: (id, name) => ipcRenderer.invoke('shopify:setLocation', id, name),
    startDownload: () => ipcRenderer.invoke('shopify:startDownload'),
    cancelDownload: (downloadId) => ipcRenderer.invoke('shopify:cancelDownload', downloadId),
    onProgress: (cb) => subscribe<DownloadProgress>('shopify:progress', cb),
    onDone: (cb) => subscribe<DownloadResult>('shopify:done', cb)
  }
}

contextBridge.exposeInMainWorld('tally', api)
