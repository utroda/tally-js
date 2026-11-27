/**
 * Tells scanner input apart from human typing by keystroke timing.
 * See docs/PLAN.md → Scanner input. Kept DOM-free so it can be unit-tested;
 * `useScanner()` wires it to keyboard events.
 */
export interface ScanBufferOptions {
  /** Max ms between keys; a longer gap resets the buffer. */
  gapMs: number
  /** Minimum buffered characters for Enter to count as a scan. */
  minLength: number
}

export class ScanBuffer {
  private chars: string[] = []
  private firstAt = -Infinity
  private lastAt = -Infinity
  /** First key to Enter of the last accepted scan, in ms. Shown by the scanner test pad. */
  lastDurationMs: number | null = null

  constructor(public options: ScanBufferOptions) {}

  /** Record one printable character typed at time `at` (ms). */
  key(char: string, at: number): void {
    if (at - this.lastAt > this.options.gapMs) {
      this.chars = []
      this.firstAt = at
    }
    this.chars.push(char)
    this.lastAt = at
  }

  /**
   * Handle Enter at time `at`. Returns the scanned code, or null when the
   * buffer doesn't look like a scan (too short, or typed too slowly).
   * The buffer is cleared either way.
   */
  enter(at: number): string | null {
    const fast = at - this.lastAt <= this.options.gapMs
    const code = this.chars.join('').trim()
    const duration = at - this.firstAt
    this.reset()
    if (!fast || code.length < this.options.minLength) return null
    this.lastDurationMs = duration
    return code
  }

  reset(): void {
    this.chars = []
    this.firstAt = -Infinity
    this.lastAt = -Infinity
  }
}
