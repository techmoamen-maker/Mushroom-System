import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  data,
  describeResult,
  errorCode,
  maintenanceLog,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * `maintenance_logs` and `petty_cash_transfers` sync, and a maintenance log can be deleted (fix #3:
 * `convex/schema.ts:597` and `:688` + `convex/lib/crud.ts:35`).
 *
 * `/sync/<collection>` orders every non-append-only collection by `updated_at`
 * (`convex/data.ts:334` → `convex/lib/db.ts:331` asks for the `by_updated_at` index), and a delete
 * compares the `If-Match` rev against a stored `rev` (`convex/lib/crud.ts:178`). These two tables used
 * to be declared append-only in `convex/lib/resources.ts` while sitting outside
 * `APPEND_ONLY_COLLECTIONS` (`src/lib/data/schema/index.ts:69`), so they were stamped full
 * bookkeeping by neither side: no `updated_at`, no `rev`, and no index to page by. Before the fix the
 * pull answers 500 `INTERNAL` (the missing index is swallowed by `convex/lib/result.ts:20`) and the
 * delete cannot compare a rev that does not exist.
 *
 * Both rows are created over the router, so this is also the proof that the write path stamps them.
 *
 * Naming note: the sync collection name is the storage name, `maintenance_logs`, exactly as
 * `src/lib/data/sync.ts:20` (the device's own pull list) spells it and as the Express route
 * (`api/routes/sync.ts:27`) accepts it. The kebab-case form is the *CRUD* segment
 * (`convex/lib/resources.ts:273`), and a test that pulled `/sync/maintenance-logs` would be asserting
 * a URL no client ever requests — so the refused spelling is pinned too, in its own test.
 */

const EPOCH = '1970-01-01T00:00:00.000Z'

interface SyncPage {
  data: Array<Record<string, unknown>>
  next_cursor: string | null
  server_time: string
}

async function pull(farm: Farm, collection: string, since = EPOCH): Promise<SyncPage> {
  const res = await farm.get(`/sync/${collection}?since=${since}`)
  expect(res.status, describeResult(res)).toBe(200)
  // `/sync` answers the page itself — `{ data, next_cursor, server_time }` — with no `data` envelope
  // around it, exactly like `api/routes/sync.ts:124` and the p4 oracle.
  return res.body as unknown as SyncPage
}

function rowById(page: SyncPage, id: string): Record<string, unknown> | undefined {
  return page.data.find((row) => row['id'] === id)
}

describe('maintenance logs and petty cash transfers sync', () => {
  let farm: Farm
  let logId = ''
  let logRev = 0
  let transferId = ''

  beforeAll(async () => {
    farm = await startConvexFarm()
    const log = await farm.post('/maintenance-logs', maintenanceLog(30000, 'ml-sync'))
    expect(log.status, describeResult(log)).toBe(201)
    const stored = data<Record<string, unknown>>(log)
    logId = String(stored['id'])
    logRev = Number(stored['rev'])

    const transfer = await farm.post('/petty-cash/transfers', {
      from_account: '1',
      to_account: '1',
      amount_piastres: 12345,
      occurred_at: '2026-07-16T09:00:00.001Z',
      reason: 'نقل إلى الخزينة',
    })
    expect(transfer.status, describeResult(transfer)).toBe(201)
    transferId = String(data<Record<string, unknown>>(transfer)['id'])
  })

  afterAll(async () => {
    await farm.close()
  })

  it('stamps a created maintenance log with the bookkeeping a sync needs', async () => {
    expect(logRev).toBe(1)
    const res = await farm.get(`/maintenance-logs/${logId}`)
    expect(res.status, describeResult(res)).toBe(200)
    const row = data<Record<string, unknown>>(res)
    expect(typeof row['updated_at']).toBe('string')
    expect(row['updated_by']).toBe('1')
    expect(row['rev']).toBe(1)
    expect(row['deleted_at']).toBeNull()
  })

  it('serves /sync/maintenance_logs with the created row', async () => {
    const page = await pull(farm, 'maintenance_logs')
    const row = rowById(page, logId)
    expect(row, `created log ${logId} is missing from ${JSON.stringify(page.data)}`).toBeDefined()
    expect(row?.['cost_piastres']).toBe(30000)
    expect(typeof row?.['updated_at']).toBe('string')
    expect(row?.['deleted_at']).toBeNull()
    expect(page.next_cursor).toBeNull()
    expect(typeof page.server_time).toBe('string')
  })

  it('serves /sync/petty_cash_transfers with the created row', async () => {
    const page = await pull(farm, 'petty_cash_transfers')
    const row = rowById(page, transferId)
    expect(row, `created transfer ${transferId} is missing from ${JSON.stringify(page.data)}`).toBeDefined()
    expect(row?.['amount_piastres']).toBe(12345)
    expect(row?.['reason']).toBe('نقل إلى الخزينة')
    expect(typeof row?.['updated_at']).toBe('string')
    expect(row?.['rev']).toBe(1)
  })

  it('refuses the kebab-case collection name, which is not a sync collection', async () => {
    for (const name of ['maintenance-logs', 'petty-cash-transfers']) {
      const res = await farm.get(`/sync/${name}?since=${EPOCH}`)
      expect(res.status, describeResult(res)).toBe(400)
      expect(errorCode(res)).toBe('SYNC_NOT_SUPPORTED')
    }
  })

  it('pages by updated_at, so a since after the write returns nothing', async () => {
    const page = await pull(farm, 'maintenance_logs', '2999-12-31T23:59:59.000Z')
    expect(page.data).toEqual([])
    expect(page.next_cursor).toBeNull()
  })

  it('keeps a cash transfer immutable while still syncing it', async () => {
    // `convex/lib/resources.ts:620` gives the transfer no `update` and no `remove`, so the router has
    // no writable surface for it — but fix #3 still had to make it *readable* by a device.
    const patched = await farm.request('PATCH', `/petty-cash/transfers/${transferId}`, {
      body: { reason: 'تصحيح' },
      ifMatch: 1,
    })
    expect(patched.status, describeResult(patched)).toBe(404)
    expect(errorCode(patched)).toBe('NOT_FOUND')

    const removed = await farm.request('DELETE', `/petty-cash/transfers/${transferId}`, {
      ifMatch: 1,
    })
    expect(removed.status, describeResult(removed)).toBe(404)
    expect(errorCode(removed)).toBe('NOT_FOUND')

    const page = await pull(farm, 'petty_cash_transfers')
    expect(rowById(page, transferId)?.['rev']).toBe(1)
  })
})

describe('DELETE /api/maintenance-logs/:id', () => {
  let farm: Farm
  let logId = ''
  let logRev = 0

  beforeAll(async () => {
    farm = await startConvexFarm()
    const log = await farm.post('/maintenance-logs', maintenanceLog(45000, 'ml-delete'))
    expect(log.status, describeResult(log)).toBe(201)
    const stored = data<Record<string, unknown>>(log)
    logId = String(stored['id'])
    logRev = Number(stored['rev'])
  })

  afterAll(async () => {
    await farm.close()
  })

  it('requires the rev, and rejects a stale one', async () => {
    const missing = await farm.request('DELETE', `/maintenance-logs/${logId}`)
    expect(missing.status, describeResult(missing)).toBe(400)
    expect(errorCode(missing)).toBe('VALIDATION_FAILED')

    const stale = await farm.request('DELETE', `/maintenance-logs/${logId}`, { ifMatch: logRev + 7 })
    expect(stale.status, describeResult(stale)).toBe(409)
    expect(errorCode(stale)).toBe('CONFLICT_VERSION')

    const stillThere = await farm.get(`/maintenance-logs/${logId}`)
    expect(stillThere.status, describeResult(stillThere)).toBe(200)
  })

  it('soft-deletes at the matching rev and leaves a tombstone for the next pull', async () => {
    const deleted = await farm.request('DELETE', `/maintenance-logs/${logId}`, { ifMatch: logRev })
    expect(deleted.status, describeResult(deleted)).toBe(204)
    expect(deleted.body).toEqual({})

    const gone = await farm.get(`/maintenance-logs/${logId}`)
    expect(gone.status, describeResult(gone)).toBe(404)
    expect(errorCode(gone)).toBe('NOT_FOUND')

    const page = await pull(farm, 'maintenance_logs')
    const tombstone = rowById(page, logId)
    expect(tombstone, 'the device must be told to drop the row').toBeDefined()
    expect(typeof tombstone?.['deleted_at']).toBe('string')
    expect(tombstone?.['rev']).toBe(logRev + 1)
  })

  it('does not list the deleted row on the ordinary collection read', async () => {
    const list = await farm.get('/maintenance-logs')
    expect(list.status, describeResult(list)).toBe(200)
    const rows = data<Array<Record<string, unknown>>>(list)
    expect(rows.filter((row) => row['id'] === logId)).toEqual([])
  })
})
