import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { act, configure, render, type RenderResult } from '@testing-library/react'
import { vi } from 'vitest'
import { createApp } from '@/api/index'
import { createServerContext, type ServerContext } from '@/api/lib/context'
import { MemoryRepo } from '@/api/lib/repo/memory'
import { runSeed } from '@/scripts/seed'
import { devPinFor, mintDevPin } from '../../../api/lib/dev-pins'
import { App } from '@/src/App'
import { createDb, type MushroomDb } from '@/src/lib/data/db'
import { Runtime, setRuntime } from '@/src/hooks/runtime'

/**
 * A vertical slice: the real `App`, the real router, the real `ApiClient`, the real Dexie and the
 * real Express server — no fetch mock anywhere. This is the substitute for a browser E2E run, which
 * TEST-PLAN §2 puts out of scope (no Playwright, no git, no CI): the one combination of layers no
 * other test in the repository executes is a UI action that ends as a row in the deployed route
 * handler and comes back as the server's own number.
 *
 * The import paths are `@/api/...`, not the relative form the `api-node` tests use: the jsdom
 * project resolves the alias and does not resolve `../../../../api/index`.
 *
 * One server per slice, one Dexie name per slice, and `connect()` again to model a reload — the
 * database reopens by name, the session token cannot (INV-5: memory only).
 */

/** The seed's own documented development PIN (`scripts/seed.ts:39`), never a deployed secret. */
export const OWNER_ID = '1'
export const OWNER_PIN = devPinFor('1')
export const WRONG_PIN = (() => { const p = mintDevPin(); return p === devPinFor('1') ? mintDevPin() : p })()

// Configured at import time, not in `beforeAll`: a budget set after collection does not apply to the
// tests of this file. Each slice boots a real server, a real seed and a real app, so Vitest's 5 s
// whole-test default and RTL's 1 s query default are wall-clock limits, not correctness ones
// (TEST-PLAN §9 flake policy). No assertion is relaxed.
configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const FROZEN_NOW = '2026-07-18T08:00:00.000Z'
/** Invented here for the test, exactly as `p8/farm-harness.ts` does for the backend tier. */
const SESSION_SECRET = 'slice-session-secret-not-deployed'
const DEVICE_PEPPER = 'slice-device-pepper-not-deployed'

export interface SliceConnection {
  runtime: Runtime
  db: MushroomDb
}

export interface Slice {
  repo: MemoryRepo
  ctx: ServerContext
  baseUrl: string
  dbName: string
  /** Flip to `false` to make every request fail the way an unreachable device does. */
  online: { value: boolean }
  /**
   * The client's clock, in ms. The outbox schedules real backoffs against it, so a slice that must
   * reconnect inside a second of queueing has to be able to move time forward.
   */
  clock: { now: number }
  /** Install a fresh runtime over the same database — a cold open, a reload, a second device. */
  connect(): Promise<SliceConnection>
  mountAt(path: string): RenderResult
  close(): Promise<void>
}

export async function startSlice(tag: string): Promise<Slice> {
  const repo = new MemoryRepo({ now: () => FROZEN_NOW })
  await runSeed(repo, { withDevPins: true })
  const ctx = createServerContext({
    repo,
    now: () => new Date(FROZEN_NOW),
    sessionSecret: SESSION_SECRET,
    devicePepper: DEVICE_PEPPER,
  })
  const server: Server = createApp(ctx).listen(0)
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api`
  const dbName = `slice-${tag}`
  const clock = { now: Date.parse(FROZEN_NOW) }
  let open: MushroomDb | null = null

  const slice: Slice = {
    repo,
    ctx,
    baseUrl,
    dbName,
    clock,
    online: { value: true },
    async connect() {
      const db = createDb(dbName)
      open = db
      const fetchImpl: typeof fetch = (input, init) => {
        if (!slice.online.value) {
          return Promise.reject(new TypeError('offline'))
        }
        const raw = String(input)
        const url = raw.startsWith('/api/') ? `${baseUrl}${raw.slice('/api'.length)}` : raw
        return fetch(url, init)
      }
      const runtime = new Runtime({
        db,
        fetchImpl,
        // Pinned, not inherited from the build: `apiBaseUrl()` reads `VITE_CONVEX_SITE_URL`, and this
        // machine has a real Convex deployment in its env. A slice that let that value through would
        // send its writes to the deployment instead of to the server it just started on 127.0.0.1.
        baseUrl,
        now: () => clock.now,
        flushIntervalMs: 60_000,
        pullIntervalMs: 60_000,
      })
      await act(async () => {
        setRuntime(runtime)
      })
      return { runtime, db }
    },
    mountAt(path) {
      window.history.pushState({}, '', path)
      return render(<App />)
    },
    async close() {
      setRuntime(null)
      open?.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
  return slice
}
