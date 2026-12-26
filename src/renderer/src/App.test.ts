import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { DEFAULT_SETTINGS, type SessionFile, type SessionSummary } from '@shared/types'
import App from './App.vue'
import { go, route, type Route } from './router'

// There is no DOM here, so screens are rendered to HTML. Server rendering skips
// onMounted, where screens load their data; run those hooks before rendering.
vi.mock('vue', async (importOriginal) => {
  const vue = await importOriginal<typeof import('vue')>()
  return {
    ...vue,
    onMounted: (hook: () => unknown) =>
      vue.onServerPrefetch(async () => {
        await hook()
        await new Promise((resolve) => setTimeout(resolve))
      })
  }
})

const saved: SessionSummary = {
  id: 's1',
  name: 'Back room',
  createdAt: '2026-12-02T15:00:00Z',
  closedAt: null,
  locationId: null,
  snapshotAt: null,
  units: 3,
  codes: 2,
  mismatched: null,
  lastScanAt: null
}
const file: SessionFile = { session: saved, snapshot: [], counts: {} }

let sessions: SessionSummary[]

beforeEach(() => {
  sessions = []
  const status = { domain: null, clientId: null, hasSecret: false, locationId: null, locationName: null }
  vi.stubGlobal('window', {
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
    tally: {
      sessions: { list: async () => sessions, open: async () => file },
      shopify: { status: async () => status, onProgress: () => () => {}, onDone: () => () => {} },
      settings: { get: async () => DEFAULT_SETTINGS }
    }
  })
  vi.stubGlobal('document', { hasFocus: () => true })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
})

afterEach(() => {
  go({ name: 'sessions' })
  vi.unstubAllGlobals()
})

const render = () => renderToString(createSSRApp(App))

describe('Counts screen', () => {
  it('opens at launch and says hello when there are no saved counts', async () => {
    expect(route.value.name).toBe('sessions')
    const html = await render()
    expect(html).toContain('No counts yet')
    expect(html).toContain('Hello world')
  })

  it('says hello when there are saved counts', async () => {
    sessions = [saved]
    const html = await render()
    expect(html).toContain('Back room')
    expect(html).toContain('Hello world')
  })

  it('keeps the heading, intro text and New count button', async () => {
    const html = await render()
    expect(html).toMatch(/>Counts<\/h1>/)
    expect(html).toContain('Each count is saved on this Mac. Open one to keep scanning or export it again.')
    expect(html).toMatch(/New count\s*<\/button>/)
  })
})

describe('other screens', () => {
  const others: [Route, string][] = [
    [{ name: 'new-count' }, 'Start a new count'],
    [{ name: 'scan', sessionId: 's1' }, 'Scan or type a code'],
    [{ name: 'review', sessionId: 's1' }, 'Back room · Review'],
    [{ name: 'settings', back: { name: 'sessions' } }, 'Shopify connection']
  ]

  it.each(others)('does not say hello on $name', async (next, landmark) => {
    go(next)
    const html = await render()
    expect(html).toContain(landmark)
    expect(html).not.toContain('Hello world')
  })
})
