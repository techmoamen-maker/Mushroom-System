import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
  configBySegment,
} from '../../../../convex/lib/resources'
import type { ResourceConfig } from '../../../../convex/lib/fields'
import { PERMISSIONS } from '../../../../convex/lib/constants'
import { errorCode, errorDetails, startConvexFarm, type Farm } from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/route-auth-table.test.ts`: no route is public by accident, and a
 * caller with no session never learns what a route answers.
 *
 * INV-8 puts authentication on the server, and this backend does it *structurally*: `convex/http.ts`
 * mounts one router with a handler per method over `/api/` (lines 52-397), and every one of them calls
 * `authenticateRequest` (`convex/gateway.ts:91`) before the dispatcher runs — GET at line 95, POST at
 * line 229, PATCH at line 316, DELETE at line 367. There is no hand-maintained prefix list to forget a
 * prefix in, which is what `api/lib/gate.ts` was and what this file used to catch. The anonymous set is
 * the five branches the handlers test by literal path before that call: `/health` (line 70),
 * `/auth/users` (line 78), `/auth/login` (line 211), `/telemetry/ingest` (line 197, which authenticates a
 * device, not a person) and `/store` (line 193, retired with 410). Same five as the Express oracle.
 *
 * **How the table is built here.** The Express file walked `app._router.stack`, so a new route appeared in
 * it without anyone editing a list. This backend has no per-route stack to walk, so the generic half of the
 * table is derived the way the router itself derives it: from the exported resource configs in
 * `convex/lib/resources.ts`, which is exactly the array `configBySegment` (line 844) — the function
 * `matchResource` searches — so a resource added to that module shows up here unedited. The specialised
 * operations are a fixed `if` chain in `convex/special_routes.ts`, which nothing can enumerate, so that
 * half is transcribed from that file (line references in the block below) and then *fired*, not merely
 * read: a transcription that missed a route would only be caught by the sweep, which is why the sweep runs
 * over the whole table.
 *
 * Nothing here depends on today's date: every assertion is a status, an error code, or the absence of a
 * body key.
 */

/**
 * The routes a browser is allowed to reach before anyone signs in. These five are the whole anonymous
 * surface, and they are in the table because the table is the whole HTTP surface — the Express router walk
 * listed `GET /api/health` and `POST /api/store` the same way (`p8/route-auth-table.test.ts:25-31`). On
 * this backend they are the literal path branches `convex/http.ts` takes *before* `authenticateRequest`:
 * `/health` (line 70), `/auth/users` (line 78), `/telemetry/ingest` (line 197), `/auth/login`
 * (line 211), `/store` (line 193). Everything else in this file is behind the gate.
 */
const PUBLIC_ROUTES = [
  'GET /api/health',
  'GET /api/auth/users',
  'POST /api/auth/login',
  'POST /api/telemetry/ingest',
  'POST /api/store',
]

/** A stand-in id for the `:id` legs, filled in once: the gate answers before the router looks at it. */
const ID = '1'

/**
 * `convex/lib/device_auth.ts:38` reads the device pepper from the environment at call time and answers
 * `INTERNAL` before it looks at a key when it is missing — the same fail-closed rule
 * `api/lib/device-auth.ts:42` implements, and the reason `p8/farm-harness.ts:21,81` passes an invented
 * pepper into the Express context. The p10 harness carries no context object, so the file that asks the
 * device lane what it answers sets the value here. Invented in this file, belongs to no deployment, and
 * the case below also pins what happens without it.
 */
const TEST_DEVICE_PEPPER = 'test-device-pepper-0123456789abcdef'
process.env.DEVICE_KEY_PEPPER = TEST_DEVICE_PEPPER

const RESOURCE_CONFIGS: readonly ResourceConfig[] = [
  ...MASTER_DATA_RESOURCES,
  ...OPERATIONS_RESOURCES,
  ...INVENTORY_RESOURCES,
  ...FINANCE_RESOURCES,
  ...SALES_READ_RESOURCES,
  ...READ_ONLY_RESOURCES,
]

/**
 * Every generic route the resource table serves, method by method, the way `convex/http.ts` routes it:
 * a list and a get for each segment, and a write leg only where the config declares a permission for it
 * (`convex/data.ts:154/196/233` answer `NOT_FOUND` for a `null` leg, so an undeclared leg is not a route).
 */
function resourceRoutes(): string[] {
  const out: string[] = []
  for (const config of RESOURCE_CONFIGS) {
    out.push(`GET /api/${config.segment}`, `GET /api/${config.segment}/${ID}`)
    if (config.create !== null) {
      out.push(`POST /api/${config.segment}`)
    }
    if (config.update !== null) {
      out.push(`PATCH /api/${config.segment}/${ID}`)
    }
    if (config.remove !== null) {
      out.push(`DELETE /api/${config.segment}/${ID}`)
    }
  }
  return out
}

/**
 * Transcribed from `convex/special_routes.ts` (`handleSpecialGet` 113, `handleSpecialPost` 251,
 * `handleSpecialPatch` 534, `handleSpecialDelete` 634) and the literal branches of `convex/http.ts`.
 */
const SPECIAL_ROUTES: readonly string[] = [
  // GET — authenticated ones only; `/health` and `/auth/users` are public and listed above.
  'GET /api/auth/session',
  'GET /api/sync/cycles',
  'GET /api/users',
  'GET /api/settings',
  'GET /api/inventory/alerts',
  'GET /api/alerts',
  'GET /api/petty-cash/1/balance',
  'GET /api/chambers/1/telemetry',
  'GET /api/chambers/by-code/GH01',
  'GET /api/dashboard/kpis',
  'GET /api/ai/forecast/harvest',
  'GET /api/reports/overhead-allocation',
  'GET /api/reports/chambers',
  'GET /api/reports/waste',
  'GET /api/cycles/by-batch/GH01-B2026-05',
  'GET /api/cycles/4/schedule',
  'GET /api/cycles/4/report/pl',
  'GET /api/cycles/4/report/performance',
  // POST
  'POST /api/auth/logout',
  'POST /api/auth/pin',
  'POST /api/cycles',
  'POST /api/cycles/4/move',
  'POST /api/cycles/4/phase',
  'POST /api/cycles/4/close',
  'POST /api/cycles/4/amend',
  'POST /api/production/bulk',
  'POST /api/inventory/issue',
  'POST /api/inventory/receive',
  'POST /api/inventory/adjust',
  'POST /api/inventory/waste',
  'POST /api/invoices',
  'POST /api/invoices/1/payments',
  'POST /api/transactions/1/return',
  'POST /api/expenses/1/approve',
  'POST /api/users',
  'POST /api/devices',
  'POST /api/devices/1/rotate-key',
  'POST /api/telemetry/manual',
  'POST /api/ai/diagnose',
  // PATCH
  'PATCH /api/users/1',
  'PATCH /api/settings/app',
  'PATCH /api/devices/1',
  'PATCH /api/invoices/1',
  'PATCH /api/cycles/4',
  // DELETE
  'DELETE /api/users/1',
  'DELETE /api/devices/1',
  'DELETE /api/invoices/1',
]

function routeTable(): string[] {
  return [...new Set([...PUBLIC_ROUTES, ...resourceRoutes(), ...SPECIAL_ROUTES])].sort()
}

function methodOf(route: string): string {
  return route.slice(0, route.indexOf(' '))
}

function pathOf(route: string): string {
  return route.slice(route.indexOf(' ') + 1).slice('/api'.length)
}

describe('no route is public by accident', () => {
  let farm: Farm
  let table: string[] = []

  beforeAll(async () => {
    farm = await startConvexFarm()
    table = routeTable()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('reads the table from the resource module, not from a list in this file', () => {
    // The derivation is only a guard if it sees what the router sees. Every configured segment is here
    // with both of its reads, and the `/devices` family — the one `api/lib/gate.ts` never listed — is
    // present on this side too, from the specialised half of the table.
    for (const config of RESOURCE_CONFIGS) {
      expect(table).toContain(`GET /api/${config.segment}`)
      expect(table).toContain(`GET /api/${config.segment}/${ID}`)
    }
    expect(RESOURCE_CONFIGS.length).toBe(28)
    // The anonymous five belong to the table too, so the sweep skips exactly them — nothing can be left
    // out of the check by not being listed anywhere.
    for (const route of PUBLIC_ROUTES) {
      expect(table).toContain(route)
    }
    expect(table.filter((route) => PUBLIC_ROUTES.includes(route))).toHaveLength(PUBLIC_ROUTES.length)
    expect(table).toContain('POST /api/devices')
    expect(table).toContain('POST /api/devices/1/rotate-key')
    expect(table).toContain('PATCH /api/devices/1')
    expect(table).toContain('DELETE /api/devices/1')
    expect(table.length).toBeGreaterThan(100)
  })

  // Budget, not a workaround: one anonymous request per route in the table — every derived resource route
  // plus every specialised one, all but the five public ones. Unloaded this is well under a second; the
  // `api-node` forks contend for the CPUs, and the run that crossed the 5 s default was the full
  // `src/test/backend/p10` suite, not a hang.
  it('answers every signed-in-only route with AUTH_REQUIRED', async () => {
    const offenders: string[] = []
    for (const route of table) {
      if (PUBLIC_ROUTES.includes(route)) {
        continue
      }
      const res = await farm.request(methodOf(route), pathOf(route), {
        body: methodOf(route) === 'GET' || methodOf(route) === 'DELETE' ? undefined : {},
        token: null,
      })
      if (res.status !== 401 || errorCode(res) !== 'AUTH_REQUIRED') {
        offenders.push(`${route} → ${res.status} ${String(errorCode(res))}`)
      }
      // 401 is not enough: an unauthenticated caller must not receive an answer at all.
      if (res.body['data'] !== undefined) {
        offenders.push(`${route} answered with a data key`)
      }
    }
    expect(offenders).toEqual([])
  }, 120_000)

  // The public half of the sweep: each answer below is a different code path through the same handler, and
  // one of them (`/auth/login`) is a real `scryptSync`, so it carries the same budget as the sweep above.
  it('leaves the documented public routes reachable without a token', async () => {
    const health = await farm.get('/health')
    expect(health.status).toBe(200)
    const users = await farm.get('/auth/users')
    expect(users.status).toBe(200)
    // The lock screen's tile list (FE-3 role grid): functional role, no hash, no attempt counter.
    const tiles = (users.body['data'] as Array<Record<string, unknown>>)[0]
    expect(Object.keys(tiles ?? {}).sort()).toEqual(['color', 'id', 'name', 'role'])
    // The device lane authenticates with `X-Device-Key` inside the route (`convex/http.ts:197`), so an
    // anonymous request is refused as an unknown device, never as a missing session. First the fail-closed
    // half of that rule: with no pepper configured the lane refuses to guess one, and says so as `500`
    // rather than accepting a key it cannot verify.
    delete process.env.DEVICE_KEY_PEPPER
    const unconfigured = await farm.request('POST', '/telemetry/ingest', {
      body: {
        readings: [
          { metric: 'air_temp', value_milli: 20000, recorded_at: '2026-07-18T07:59:00.000Z' },
        ],
      },
      token: null,
    })
    process.env.DEVICE_KEY_PEPPER = TEST_DEVICE_PEPPER
    expect(unconfigured.status, `${unconfigured.status} ${String(errorCode(unconfigured))}`).toBe(500)
    expect(errorCode(unconfigured)).toBe('INTERNAL')
    expect(errorDetails(unconfigured)).toEqual({
      field: 'DEVICE_KEY_PEPPER',
      reason: 'DEVICE_KEY_PEPPER is not configured',
    })

    const ingest = await farm.request('POST', '/telemetry/ingest', {
      body: {
        readings: [
          { metric: 'air_temp', value_milli: 20000, recorded_at: '2026-07-18T07:59:00.000Z' },
        ],
      },
      token: null,
    })
    expect(ingest.status).toBe(401)
    expect(errorCode(ingest)).toBe('DEVICE_UNAUTHORIZED')
    const retired = await farm.request('POST', '/store', { body: {}, token: null })
    expect(retired.status).toBe(410)
    expect(errorCode(retired)).toBe('LEGACY_STORE_RETIRED')
    // A login is public only as an attempt: no PIN, no token.
    const refusedLogin = await farm.request('POST', '/auth/login', {
      body: { user_id: '1', pin: '0000' },
      token: null,
    })
    expect(refusedLogin.status).toBe(401)
    expect(errorCode(refusedLogin)).toBe('AUTH_INVALID_PIN')
    expect(refusedLogin.body['token']).toBeUndefined()
  }, 60_000)

  it('keeps the routes that sit under the anonymous prefix authenticated anyway', async () => {
    // Everything below `/auth` except the two literal branches is behind the gate: the GET at
    // `convex/http.ts:100` and the POSTs at `:234` and `:247` are all written after
    // `authenticateRequest` at `:95` / `:229`.
    for (const route of ['GET /api/auth/session', 'POST /api/auth/logout', 'POST /api/auth/pin']) {
      expect(table).toContain(route)
      expect(PUBLIC_ROUTES).not.toContain(route)
    }
    for (const route of ['GET /api/auth/session', 'POST /api/auth/logout', 'POST /api/auth/pin']) {
      const res = await farm.request(methodOf(route), pathOf(route), {
        body: methodOf(route) === 'GET' ? undefined : {},
        token: null,
      })
      expect(res.status).toBe(401)
      expect(errorCode(res)).toBe('AUTH_REQUIRED')
    }
  })

  it('refuses a path the table does not carry, without saying which one', async () => {
    // The complement of the sweep: an unknown path must not become a public 200, and an anonymous probe
    // must not be able to tell a missing route from a protected one. `convex/gateway.ts:134` answers null
    // for anything outside `/api/`, and `matchResource` (`:149`) answers null for an unknown segment —
    // which `convex/http.ts:144` turns into `NOT_FOUND`, after the gate.
    const anonymous = await farm.request('GET', '/no-such-resource', { token: null })
    expect(anonymous.status).toBe(401)
    expect(errorCode(anonymous)).toBe('AUTH_REQUIRED')
    const known = await farm.request('GET', '/expenses', { token: null })
    expect(known.status).toBe(401)
    expect(errorCode(known)).toBe('AUTH_REQUIRED')
    // Same code, same shape, same silence: only the `correlation_id` differs, so the two answers are
    // indistinguishable to the caller that has no session.
    expect(Object.keys(known.body)).toEqual(['error'])
    expect(Object.keys(anonymous.body)).toEqual(Object.keys(known.body))
    expect(errorCode(anonymous)).toBe(errorCode(known))
    expect(JSON.stringify(anonymous.body).includes('correlation_id')).toBe(true)
  })

  it('answers a CORS preflight with headers and no body', async () => {
    // `convex/http.ts:52` is the one route that is open on purpose for every method+path, and it is the
    // only one that carries no data: the gate is not what protects a preflight, its own handler is.
    const preflight = await farm.request('OPTIONS', '/expenses', { token: null })
    expect(preflight.status).toBe(204)
    expect(preflight.body).toEqual({})
    expect(preflight.headers.get('access-control-allow-methods')).toContain('GET')
  })

  it('declares a real permission for every leg of every resource route', () => {
    // A route is only protected by the permission string it names. `convex/data.ts:38` throws
    // `FORBIDDEN` for anything `hasPermission` does not know, so an unknown string is a closed route
    // rather than an open one — but a *blank* leg would be a route nobody can reach and nothing would
    // say so. This is the table-level version of the sweep above.
    const known = new Set<string>(PERMISSIONS)
    const unlabelled: string[] = []
    for (const config of RESOURCE_CONFIGS) {
      const legs: Array<[string, string | null]> = [
        ['read', config.read],
        ['create', config.create],
        ['update', config.update],
        ['remove', config.remove],
      ]
      for (const [leg, permission] of legs) {
        if (leg === 'read') {
          if (permission === null || !known.has(permission)) {
            unlabelled.push(`${config.segment}.${leg} = ${String(permission)}`)
          }
          continue
        }
        if (permission !== null && !known.has(permission)) {
          unlabelled.push(`${config.segment}.${leg} = ${String(permission)}`)
        }
      }
      expect(configBySegment(config.segment)).not.toBeNull()
    }
    expect(unlabelled).toEqual([])
  })

  it('keeps a leg the config leaves null unroutable, not open', async () => {
    // `convex/data.ts:154/196/233` answer `NOT_FOUND` before any permission check when the leg is not
    // declared, so a `create: null` segment is a closed route. `/audit-log` is one of those
    // (`convex/lib/resources.ts:755`): readable by `audit.read`, writable by nobody.
    const create = await farm.request('POST', '/audit-log', { body: {} })
    expect(create.status).toBe(404)
    expect(errorCode(create)).toBe('NOT_FOUND')
    const patch = await farm.request('PATCH', '/audit-log/1', { body: { action: 'create' }, ifMatch: 1 })
    expect(patch.status).toBe(404)
    expect(errorCode(patch)).toBe('NOT_FOUND')
    // And the read that *is* declared still answers.
    const read = await farm.get('/audit-log')
    expect(read.status).toBe(200)
  })
})
