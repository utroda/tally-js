import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { ScanBuffer } from '@shared/scanBuffer'

export type ScanSource = 'scanner' | 'manual'

export interface UseScannerOptions {
  gapMs: number
  minLength: number
  /** The visible manual-entry field. Typing there + Enter is a manual scan. */
  scanField: Ref<HTMLInputElement | null>
  /** `durationMs` is first key to Enter, for scanner-sourced scans. */
  onScan: (code: string, source: ScanSource, durationMs: number | null) => void
  /** Return true to stop recording scans, e.g. while a dialog is open. */
  paused?: () => boolean
  /** Called when a scan arrives while paused; its Enter has been swallowed. */
  onBlockedScan?: () => void
}

/**
 * Reads a keyboard-mode barcode scanner (e.g. the LS2208, which types the code
 * then Enter). Active while the calling component is mounted.
 *
 * - Fast keystrokes (≤ gapMs apart) followed by Enter are a scan, wherever
 *   focus is — unless another text field has focus, so typing in search or
 *   dialogs never adds counts.
 * - Slow typing in the scan field followed by Enter is a manual entry.
 */
export function useScanner(options: UseScannerOptions) {
  const buffer = new ScanBuffer({ gapMs: options.gapMs, minLength: options.minLength })
  const windowFocused = ref(document.hasFocus())

  function setTiming(gapMs: number, minLength: number): void {
    buffer.options = { gapMs, minLength }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return

    // While paused (e.g. a dialog is open) keep watching for scan bursts, and
    // swallow their Enter so a scan can't submit the dialog or click a button.
    if (options.paused?.()) {
      if (e.key === 'Enter') {
        if (buffer.enter(e.timeStamp)) {
          e.preventDefault()
          e.stopPropagation()
          options.onBlockedScan?.()
        }
      } else if (e.key.length === 1) {
        buffer.key(e.key, e.timeStamp)
      }
      return
    }

    const field = options.scanField.value
    const inScanField = field !== null && e.target === field
    if (!inScanField && isOtherTextInput(e.target)) return

    if (e.key === 'Enter') {
      const code = buffer.enter(e.timeStamp)
      if (code) {
        e.preventDefault()
        if (field && inScanField) field.value = ''
        options.onScan(code, 'scanner', buffer.lastDurationMs)
      } else if (field && inScanField && field.value.trim()) {
        e.preventDefault()
        const manual = field.value.trim()
        field.value = ''
        options.onScan(manual, 'manual', null)
      }
      return
    }

    if (e.key.length === 1) buffer.key(e.key, e.timeStamp)
  }

  const onFocus = () => (windowFocused.value = true)
  const onBlur = () => {
    windowFocused.value = false
    buffer.reset()
  }

  onMounted(() => {
    window.addEventListener('keydown', onKeydown, true)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('blur', onBlur)
  })

  return { windowFocused, setTiming }
}

function isOtherTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  if (target instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'submit', 'reset'].includes(target.type)
  }
  return false
}
