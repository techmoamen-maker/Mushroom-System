import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Express } from 'express'
import { createApp } from '../../../../api/index'
import { errorCode, startFarm, type Farm } from './farm-harness'

/**
 * INV-8 says authentication lives on the server. `api/lib/gate.ts:13-29` implements that with a
 * hand-maintained prefix list, and `:61-64` sends anything not on the list **through** — so a route
 * added under a prefix nobody thought of (the `/devices` family is already one: `gate.ts` never
 * lists it) is public unless its own `permissionMiddleware` happens to catch it.
 *
 * This file asks the mounted application what it serves, and demands an answer for every route.
 * The table comes from Express's own router stack, so a new route appears in it without anyone
 * editing a list here.
 */

interface LayerShape {
  route?: { path: string; methods: Record<string, boolean> }
  regexp?: { source?: string }
  handle?: { stack?: LayerShape[] }
  stack?: LayerShape[]
}

/** The routes a browser is allowed to reach before anyone signs in. */
const PUBLIC_ROUTES = [
  'GET /api/health',
  'GET /api/auth/users',
  'POST /api/auth/login',
  'POST /api/telemetry/ingest',
  'POST /api/store',
]

const PARAM_SAMPLE: Record<string, string> = {
  id: '1',
  code: 'GH01',
  batchId: 'GH01-B2026-05',
  collection: 'cycles',
  metric: 'air_temp',
}

/** A router layer's mount prefix, read back from the RegExp Express built for it. */
function mountPrefix(layer: LayerShape): string {
  const source = layer.regexp?.source ?? ''
  return (source.slice(1).split('\\/?')[0] ?? '').replace(/\\\//g, '/')
}

function collect(layers: LayerShape[], prefix: string, out: string[]): void {
  for (const layer of layers) {
    if (layer.route !== undefined) {
      for (const method of Object.keys(layer.route.methods)) {
        out.push(`${method.toUpperCase()} ${prefix}${layer.route.path}`)
      }
      continue
    }
    const nested = layer.handle?.stack ?? layer.stack
    if (nested !== undefined) {
      collect(nested, prefix + mountPrefix(layer), out)
    }
  }
}

function routeTable(farm: Farm): string[] {
  const app = createApp(farm.ctx) as unknown as Express & { _router: { stack: LayerShape[] } }
  const out: string[] = []
  collect(app._router.stack, '', out)
  return [...new Set(out)].sort()
}

function withParamsFilled(path: string): string {
  return path.replace(/:([A-Za-z]+)(?=\/|$)/g, (_all, name: string) => PARAM_SAMPLE[name] ?? '1')
}

describe('no route is public by accident', () => {
  let farm: Farm
  let table: string[] = []

  beforeAll(async () => {
    farm = await startFarm()
    table = routeTable(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('reads the table from the application, not from a list in this file', () => {
    // The walk is only a guard if it sees what the server sees: every documented public route is
    // there, and so is the `/devices` family that `gate.ts` does not name.
    for (const route of PUBLIC_ROUTES) {
      expect(table).toContain(route)
    }
    expect(table).toContain('POST /api/devices')
    expect(table).toContain('POST /api/devices/:id/rotate-key')
    expect(table.length).toBeGreaterThan(100)
  })

  it('answers every signed-in-only route with AUTH_REQUIRED', async () => {
    const offenders: string[] = []
    for (const route of table) {
      if (PUBLIC_ROUTES.includes(route)) {
        continue
      }
      const method = route.slice(0, route.indexOf(' '))
      const rawPath = route.slice(route.indexOf(' ') + 1)
      const res = await farm.request(method, withParamsFilled(rawPath).slice('/api'.length), {
        token: null,
      })
      if (res.status !== 401 || errorCode(res) !== 'AUTH_REQUIRED') {
        offenders.push(`${route} → ${res.status} ${String(errorCode(res))}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('leaves the documented public routes reachable without a token', async () => {
    const health = await farm.get('/health')
    expect(health.status).toBe(200)
    const users = await farm.get('/auth/users')
    expect(users.status).toBe(200)
    // The lock screen's tile list: no role, no hash, no attempt counter.
    const tiles = (users.body['data'] as Array<Record<string, unknown>>)[0]
    expect(Object.keys(tiles ?? {}).sort()).toEqual(['color', 'id', 'name', 'role'])
    // The device lane authenticates with `X-Device-Key` inside the route (`telemetry.ts:278`),
    // so an anonymous request is refused as an unknown device, never as a missing session.
    const ingest = await farm.request('POST', '/telemetry/ingest', {
      body: {
        readings: [{ metric: 'air_temp', value_milli: 20000, recorded_at: '2026-07-18T07:59:00.000Z' }],
      },
      token: null,
    })
    expect(errorCode(ingest)).toBe('DEVICE_UNAUTHORIZED')
    const retired = await farm.request('POST', '/store', { body: {}, token: null })
    expect(retired.status).toBe(410)
  })

  it('keeps the routes that sit under the anonymous prefix authenticated anyway', () => {
    // `apiAuthGate` is mounted after `authRoute`, so anything here that looks public by path is
    // only public because its handler says so.
    for (const route of ['GET /api/auth/session', 'POST /api/auth/logout', 'POST /api/auth/pin']) {
      expect(table).toContain(route)
      expect(PUBLIC_ROUTES).not.toContain(route)
    }
  })
})
