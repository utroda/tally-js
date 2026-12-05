import { onBeforeUnmount, ref } from 'vue'
import type { DownloadPhase, DownloadResult } from '@shared/types'
import { errorMessage } from '../errors'

/**
 * Runs one Shopify catalog download in the main process and tracks progress.
 * The finished snapshot stays in the main process until a session claims it
 * with the returned `downloadId`. Leaving the screen cancels a running download.
 */
export function useCatalogDownload() {
  const state = ref<'idle' | 'running' | 'done' | 'error'>('idle')
  const done = ref(0)
  const total = ref(0)
  const phase = ref<DownloadPhase>('exporting')
  const error = ref<string | null>(null)
  const downloadId = ref<string | null>(null)
  // A fast failure can arrive before startDownload() resolves with the id.
  const early = new Map<string, DownloadResult>()

  function apply(r: DownloadResult): void {
    if (r.ok) {
      done.value = r.variants
      total.value = r.variants
      state.value = 'done'
    } else if (!r.cancelled) {
      error.value = r.error
      state.value = 'error'
    }
  }

  const offProgress = window.tally.shopify.onProgress((p) => {
    if (p.downloadId !== downloadId.value) return
    done.value = p.done
    total.value = p.total
    phase.value = p.phase
  })
  const offDone = window.tally.shopify.onDone((r) => {
    if (r.downloadId === downloadId.value) apply(r)
    else early.set(r.downloadId, r)
  })

  async function start(): Promise<void> {
    state.value = 'running'
    done.value = 0
    total.value = 0
    phase.value = 'exporting'
    error.value = null
    try {
      const id = await window.tally.shopify.startDownload()
      downloadId.value = id
      const r = early.get(id)
      if (r) apply(r)
    } catch (e) {
      error.value = errorMessage(e)
      state.value = 'error'
    }
  }

  function cancel(): void {
    if (state.value === 'running' && downloadId.value) {
      void window.tally.shopify.cancelDownload(downloadId.value)
    }
    state.value = 'idle'
    downloadId.value = null
  }

  onBeforeUnmount(() => {
    if (state.value === 'running') cancel()
    offProgress()
    offDone()
  })

  return { state, done, total, phase, error, downloadId, start, cancel }
}
