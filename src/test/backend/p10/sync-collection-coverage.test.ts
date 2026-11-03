import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APPEND_ONLY_COLLECTIONS, COLLECTION_NAMES, SYNC_UNSUPPORTED } from '../../../../src/lib/data/schema'
import { describeResult, errorCode, startConvexFarm, type Farm } from './convex-farm-harness'

/**
 * Every collection `/sync/:collection` claims to serve is actually served by `convex/`.
 *
 * Fix #3 was one instance of a class: `/sync` orders every non-append-only collection by
 * `updated_at` (`convex/data.ts:334`), and `convex/lib/db.ts:331` turns that into a request for the
 * `by_updated_at` index. A table declared without that index still *looks* syncable — it sits in
 * `SYNC_PERMISSIONS` and outside `APPEND_ONLY_COLLECTIONS` — and answers 500 `INTERNAL`, because
 * `convex/lib/result.ts:20` swallows the missing-index error into the generic code. `maintenance_logs`
 * and `petty_cash_transfers` are fixed; this file keeps the whole class from silently reopening.
 *
 * The expected list is derived from the shared contract (`src/lib/data/schema`, the same module the
 * backend imports), not from the backend's own permission table, so adding a collection to the schema
 * without giving it an index is what this test catches.
 */

const EPOCH = '1970-01-01T00:00:00.000Z'

const NEVER_SYNCED = new Set<string>([...SYNC_UNSUPPORTED, 'sessions'])
const APPEND_ONLY = new Set<string>(APPEND_ONLY_COLLECTIONS)

const SYNCABLE = COLLECTION_NAMES.filter((name) => !NEVER_SYNCED.has(name))

/**
 * Rows the fixture farm carries before the test asks for them. `convex/seed.ts` writes the master data;
 * the single `audit_log` row is `convex/auth.ts:422` recording the owner login `startConvexFarm()`
 * performs, which is why the pull is not empty.
 */
const SEEDED_COUNTS: Record<string, number> = {
  users: 4,
  settings: 4,
  greenhouses: 1,
  varieties: 1,
  cycles: 1,
  petty_cash: 1,
  audit_log: 1,
}

interface SyncPage {
  data: Array<Record<string, unknown>>
  next_cursor: string | null
  server_time: string
}

describe('the sync surface of the Convex backend', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('offers more than the two collections fix #3 touched', () => {
    expect(SYNCABLE.length).toBeGreaterThan(2)
    expect(SYNCABLE).toContain('maintenance_logs')
    expect(SYNCABLE).toContain('petty_cash_transfers')
  })

  for (const collection of SYNCABLE) {
    it(`serves /sync/${collection}, ordered by ${APPEND_ONLY.has(collection) ? 'created_at' : 'updated_at'}`, async () => {
      const res = await farm.get(`/sync/${collection}?since=${EPOCH}`)
      expect(res.status, describeResult(res)).toBe(200)
      const page = res.body as unknown as SyncPage
      expect(Array.isArray(page.data), `data of ${collection}`).toBe(true)
      expect(page.next_cursor).toBeNull()
      expect(typeof page.server_time).toBe('string')
      expect(page.data.length).toBe(SEEDED_COUNTS[collection] ?? 0)
    })
  }

  it('refuses the collections that carry credentials or server state', async () => {
    for (const collection of [...SYNC_UNSUPPORTED, 'sessions']) {
      const res = await farm.get(`/sync/${collection}?since=${EPOCH}`)
      expect(res.status, describeResult(res)).toBe(400)
      expect(errorCode(res)).toBe('SYNC_NOT_SUPPORTED')
    }
  })

  it('refuses a collection the schema does not have', async () => {
    const res = await farm.get(`/sync/nope?since=${EPOCH}`)
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('SYNC_NOT_SUPPORTED')
  })
})
