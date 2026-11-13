import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devSaltFor, hashPin } from '../../../../api/lib/pin'
import { devPinFor } from '../../../../api/lib/dev-pins'
import {
  data,
  describeResult,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/sync-secrets.test.ts`, case for case.
 *
 * P0-5: `/sync` must never ship credential hashes — `pin_hash` on user rows and `key_hash` on
 * device rows are both crackable offline. `convex/data.ts:284-299` (`sanitizeSyncRow`, driven by
 * `SERVER_ONLY_FIELDS` at `:284-287`) deletes them from the serialised copy on a shallow copy
 * (`{ ...row }`), so the stored row is never mutated while a sanitised copy is served. Mirrors the
 * Express policy `firestore.rules:18-19`.
 *
 * Convex-side port notes:
 * - Users are seeded by `convex/seed.ts:38-58` with `pin_hash`. `users` has no resource config, so
 *   `/sync/users` reads the collection directly via `syncPage` (`convex/data.ts:335`) and is gated
 *   on `users.manage` (`convex/data.ts:250`, `:327`) — the owner holds every permission
 *   (`convex/lib/constants.ts:45`).
 * - No devices are seeded; each case creates one through `POST /devices` →
 *   `telemetry_ops.createDevice` (`convex/telemetry_ops.ts:181`), which stores `key_hash`.
 *   `createDevice` requires `DEVICE_KEY_PEPPER` (`convex/telemetry_ops.ts:192`), set in
 *   `beforeAll` and removed in `afterAll` (twin of `p10/manual-override.test.ts`).
 * - `users` has no segment config, so the stored row cannot be read back over the generic router.
 *   Non-mutation is proved functionally: after `GET /sync/users` the owner still logs in with the
 *   known PIN — pin verification (`convex/auth_node.ts`) reads the stored `pin_hash`, so a wiped
 *   hash would fail with AUTH_INVALID_PIN.
 */

const OWNER_PIN = devPinFor('1')

describe('/sync never ships a credential', () => {
  let farm: Farm
  let storedPinHash: string
  let deviceId: string

  beforeAll(async () => {
    process.env.DEVICE_KEY_PEPPER = 'test-device-pepper-0123456789abcdef'
    farm = await startConvexFarm()
    storedPinHash = hashPin(OWNER_PIN, devSaltFor('1'))
    const created = await farm.post('/devices', {
      chamber_id: '1',
      name: 'حساس الصوبة',
      is_active: true,
    })
    expect(created.status, describeResult(created)).toBe(201)
    deviceId = String(data<Record<string, unknown>>(created)['id'])
  })

  afterAll(async () => {
    await farm.close()
    delete process.env.DEVICE_KEY_PEPPER
  })

  it('strips pin_hash from every user row and still sends the user', async () => {
    const res = await farm.get('/sync/users')
    expect(res.status, describeResult(res)).toBe(200)
    const rows = res.body['data'] as Array<Record<string, unknown>>
    expect(rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(res.body)).not.toContain('pin_hash')
    expect(JSON.stringify(res.body)).not.toContain(storedPinHash)
    expect(rows.some((row) => row['id'] === '1' && typeof row['name'] === 'string')).toBe(true)
  })

  it('strips key_hash from every device row and still sends the device', async () => {
    const res = await farm.get('/sync/devices')
    expect(res.status, describeResult(res)).toBe(200)
    const rows = res.body['data'] as Array<Record<string, unknown>>
    expect(rows.some((row) => row['id'] === deviceId)).toBe(true)
    expect(JSON.stringify(res.body)).not.toContain('key_hash')
  })

  it('does not mutate the stored row while serving the sanitised copy', async () => {
    await farm.get('/sync/users')
    // If sync had wiped or corrupted the stored `pin_hash`, owner login would fail with
    // AUTH_INVALID_PIN (`convex/auth_node.ts` verifies the presented PIN against the stored hash).
    const res = await farm.request('POST', '/auth/login', {
      body: { user_id: '1', pin: OWNER_PIN },
      token: null,
    })
    expect(res.status, describeResult(res)).toBe(200)
  })
})
