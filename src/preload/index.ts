import { contextBridge, ipcRenderer } from 'electron'
import type { TallyApi } from '@shared/types'

const api: TallyApi = {
  sessions: {
    list: () => ipcRenderer.invoke('sessions:list'),
    create: (name) => ipcRenderer.invoke('sessions:create', name),
    open: (id) => ipcRenderer.invoke('sessions:open', id),
    delete: (id) => ipcRenderer.invoke('sessions:delete', id),
    scan: (id, code) => ipcRenderer.invoke('sessions:scan', id, code),
    overwrite: (id, code, value) => ipcRenderer.invoke('sessions:overwrite', id, code, value)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch)
  }
}

contextBridge.exposeInMainWorld('tally', api)
