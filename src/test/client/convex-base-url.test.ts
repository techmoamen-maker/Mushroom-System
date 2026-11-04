import { afterEach, describe, expect, it, vi } from 'vitest'
import { Runtime, apiBaseUrl } from '../../../src/hooks/runtime'
import { MushroomDb } from '../../../src/lib/data/db'
import { SYNC_COLLECTIONS } from '../../../src/lib/data/sync'

/**
 * The one place the browser bundle decides which backend it is talking to. Convex serves its HTTP router
 * at `https://<slug>.convex.site/api`; Express is reached through the Vite proxy at the relative `/api`.
 * `VITE_CONVEX_SITE_URL` is the switch (the 2026-11-03 decision: Convex is the backend, Express stays
 * runnable as the rollback), so the two shapes are pinned here — and so is the wiring, because a helper
 * nobody uses would pass this file silently.
 */

const SITE = 'https://cold-fox-123.convex.site'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('apiBaseUrl', () => {
  it('stays on the relative /api when the build says nothing', () => {
    // `vitest.config.ts` pins the variable to '' so no test can reach a deployment; that is the state
    // here, and it is the same state `npm run build` produces for a Firebase/Express-only deploy.
    expect(import.meta.env.VITE_CONVEX_SITE_URL).toBe('')
    expect(apiBaseUrl()).toBe('/api')
    vi.stubEnv('VITE_CONVEX_SITE_URL', undefined)
    expect(apiBaseUrl()).toBe('/api')
  })

  it('treats an empty or blank value as unset', () => {
    vi.stubEnv('VITE_CONVEX_SITE_URL', '')
    expect(apiBaseUrl()).toBe('/api')
    vi.stubEnv('VITE_CONVEX_SITE_URL', '   ')
    expect(apiBaseUrl()).toBe('/api')
  })

  it('points at the Convex site router and never doubles the slash', () => {
    vi.stubEnv('VITE_CONVEX_SITE_URL', `${SITE}/`)
    expect(apiBaseUrl()).toBe(`${SITE}/api`)
    vi.stubEnv('VITE_CONVEX_SITE_URL', `${SITE}/`)
    expect(apiBaseUrl()).toBe(`${SITE}/api`)
    vi.stubEnv('VITE_CONVEX_SITE_URL', `  ${SITE}  `)
    expect(apiBaseUrl()).toBe(`${SITE}/api`)
  })

  it('keeps a path prefix the deployment is served behind', () => {
    vi.stubEnv('VITE_CONVEX_SITE_URL', 'https://example.test/convex')
    expect(apiBaseUrl()).toBe('https://example.test/convex/api')
  })
})

describe('the runtime built from that base URL', () => {
  it('sends its sync request to the Convex site, not to the proxy', async () => {
    vi.stubEnv('VITE_CONVEX_SITE_URL', `${SITE}/`)
    const urls: string[] = []
    const runtime = new Runtime({
      db: new MushroomDb(`convex-base-${Math.random().toString(36).slice(2)}`),
      fetchImpl: (async (input: string | URL | Request) => {
        urls.push(String(input))
        return new Response(
          JSON.stringify({ data: [], next_cursor: null, server_time: '2026-07-18T09:00:00.000Z' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as typeof fetch,
    })

    // `setToken` is what the lock screen calls on a successful login, and a token arriving fires the
    // first full pull by itself (`src/hooks/runtime.ts:180`). So this is the real first minute of a
    // session: nobody calls `refresh` by hand, and every request the app makes must already be aimed at
    // the deployment the build named.
    runtime.setToken('test-session-token')
    await vi.waitFor(() => {
      expect(urls).toHaveLength(SYNC_COLLECTIONS.length)
    })

    expect(urls.every((url) => url.startsWith(`${SITE}/api/sync/`))).toBe(true)
    expect(urls).toContain(`${SITE}/api/sync/expenses?since=1970-01-01T00%3A00%3A00.000Z&limit=200`)
  })
})
