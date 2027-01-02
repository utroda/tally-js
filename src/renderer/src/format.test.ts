import { describe, expect, it } from 'vitest'
import { fmtAgo } from './format'

describe('fmtAgo', () => {
  const now = Date.parse('2026-12-02T15:00:00Z')
  const ago = (ms: number) => fmtAgo(new Date(now - ms).toISOString(), now)

  it('reads like a person would say it', () => {
    expect(ago(0)).toBe('just now')
    expect(ago(9_000)).toBe('just now')
    expect(ago(10_000)).toBe('10 seconds ago')
    expect(ago(37_000)).toBe('30 seconds ago')
    expect(ago(60_000)).toBe('1 minute ago')
    expect(ago(5 * 60_000 + 30_000)).toBe('5 minutes ago')
    expect(ago(60 * 60_000)).toBe('1 hour ago')
    expect(ago(3 * 60 * 60_000)).toBe('3 hours ago')
  })

  it('treats a timestamp ahead of the clock as just now', () => {
    expect(ago(-2_000)).toBe('just now')
  })

  it('falls back to a date after a day', () => {
    expect(ago(25 * 60 * 60_000)).toMatch(/^Dec \d+, 2026, /)
  })
})
