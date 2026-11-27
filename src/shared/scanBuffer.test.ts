import { describe, expect, it } from 'vitest'
import { ScanBuffer } from './scanBuffer'

function typeAt(buf: ScanBuffer, text: string, start: number, stepMs: number): number {
  let t = start
  for (const ch of text) {
    buf.key(ch, t)
    t += stepMs
  }
  return t - stepMs
}

describe('ScanBuffer', () => {
  const opts = { gapMs: 50, minLength: 3 }

  it('emits a code typed faster than the gap threshold', () => {
    const buf = new ScanBuffer(opts)
    const last = typeAt(buf, '012345678905', 1000, 5)
    expect(buf.enter(last + 5)).toBe('012345678905')
  })

  it('ignores human-speed typing', () => {
    const buf = new ScanBuffer(opts)
    const last = typeAt(buf, 'ABC123', 1000, 120)
    expect(buf.enter(last + 120)).toBeNull()
  })

  it('drops slow keys typed before a fast burst', () => {
    const buf = new ScanBuffer(opts)
    buf.key('x', 0)
    buf.key('y', 500)
    const last = typeAt(buf, 'TOTE-NAT-L', 1000, 4)
    expect(buf.enter(last + 4)).toBe('TOTE-NAT-L')
  })

  it('rejects codes shorter than minLength', () => {
    const buf = new ScanBuffer(opts)
    const last = typeAt(buf, 'AB', 0, 5)
    expect(buf.enter(last + 5)).toBeNull()
  })

  it('rejects Enter that arrives long after the last key', () => {
    const buf = new ScanBuffer(opts)
    const last = typeAt(buf, 'ABCDEF', 0, 5)
    expect(buf.enter(last + 200)).toBeNull()
  })

  it('clears after each Enter', () => {
    const buf = new ScanBuffer(opts)
    let last = typeAt(buf, 'AAA', 0, 5)
    expect(buf.enter(last + 5)).toBe('AAA')
    last = typeAt(buf, 'BBB', last + 10, 5)
    expect(buf.enter(last + 5)).toBe('BBB')
  })

  it('records how long the accepted scan took', () => {
    const buf = new ScanBuffer(opts)
    buf.key('z', 0) // stale key, dropped by the gap
    const last = typeAt(buf, 'ABCDE', 1000, 10)
    buf.enter(last + 10)
    expect(buf.lastDurationMs).toBe(50)
  })

  it('picks up new timing options', () => {
    const buf = new ScanBuffer(opts)
    buf.options = { gapMs: 200, minLength: 3 }
    const last = typeAt(buf, 'ABC', 0, 120)
    expect(buf.enter(last + 120)).toBe('ABC')
  })
})
