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
  private lastAt = -Infinity

  constructor(public options: ScanBufferOptions) {}

  /** Record one printable character typed at time `at` (ms). */
  key(char: string, at: number): void {
    if (at - this.lastAt > this.options.gapMs) this.chars = []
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
    this.reset()
    return fast && code.length >= this.options.minLength ? code : null
  }

  reset(): void {
    this.chars = []
    this.lastAt = -Infinity
  }
}
