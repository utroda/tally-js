/**
 * Scan sounds, synthesized with Web Audio so there are no files to ship.
 * The scanner already beeps on every read, so these are for "look at the
 * screen" moments; `found` is a quiet optional tick.
 */
export type SoundKind = 'found' | 'unknown' | 'duplicate' | 'error'

interface Tone {
  /** Hz */
  freq: number
  /** Seconds from the start of the sound. */
  at: number
  /** Seconds. */
  dur: number
  type: OscillatorType
  gain: number
}

const SOUNDS: Record<SoundKind, Tone[]> = {
  // One short, high, quiet blip.
  found: [{ freq: 1320, at: 0, dur: 0.05, type: 'sine', gain: 0.08 }],
  // Rising two-tone: something to set aside.
  unknown: [
    { freq: 660, at: 0, dur: 0.12, type: 'triangle', gain: 0.3 },
    { freq: 990, at: 0.14, dur: 0.16, type: 'triangle', gain: 0.3 }
  ],
  // Falling two-tone: same urgency, different shape from unknown.
  duplicate: [
    { freq: 990, at: 0, dur: 0.12, type: 'triangle', gain: 0.3 },
    { freq: 660, at: 0.14, dur: 0.16, type: 'triangle', gain: 0.3 }
  ],
  // Low double buzz: the scan wasn't counted.
  error: [
    { freq: 200, at: 0, dur: 0.14, type: 'square', gain: 0.12 },
    { freq: 200, at: 0.2, dur: 0.14, type: 'square', gain: 0.12 }
  ]
}

let ctx: AudioContext | null = null

export function playSound(kind: SoundKind): void {
  try {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') void ctx.resume()
    const start = ctx.currentTime + 0.01
    for (const tone of SOUNDS[kind]) playTone(ctx, tone, start)
  } catch {
    // No audio device or Web Audio unavailable: sounds are a nicety, never fail a scan.
  }
}

function playTone(ac: AudioContext, { freq, at, dur, type, gain }: Tone, start: number): void {
  const osc = ac.createOscillator()
  const amp = ac.createGain()
  osc.type = type
  osc.frequency.value = freq
  // Short attack and release so tones don't click.
  const t0 = start + at
  amp.gain.setValueAtTime(0, t0)
  amp.gain.linearRampToValueAtTime(gain, t0 + 0.008)
  amp.gain.setValueAtTime(gain, t0 + dur - 0.02)
  amp.gain.linearRampToValueAtTime(0, t0 + dur)
  osc.connect(amp).connect(ac.destination)
  osc.start(t0)
  osc.stop(t0 + dur + 0.01)
}
