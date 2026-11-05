import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  data,
  describeResult,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/inventory-derived.test.ts`, case for case.
 *
 * `qty_on_hand` and `below_safety` are derived, and `GET /inventory/alerts` lists items with
 * `qty_on_hand < safety_stock_qty` plus `reorder_qty`. Both are built from `inventory_movements`
 * through `listAll`, which drops any row carrying a `deleted_at` tombstone
 * (`convex/inventory_ops.ts:85-102`, `convex/lib/aggregate.ts:14-26`).
 *
 * PORT DELTA — Convex `inventory_movements` is append-only, so the four p8 cases that depend on a
 * soft-deleted (tombstoned) movement cannot be reproduced through this harness, which has no repo
 * back door and creates every row over the HTTP API:
 *   - `convex/schema.ts:472-492` stores `inventory_movements` with `appendOnlyFields` (no
 *     `deleted_at`, no `rev`);
 *   - `convex/lib/resources.ts:496-513` sets `create: null, update: null, remove: null`;
 *   - no HTTP route removes a movement, and `listAll` can only drop rows that already carry a
 *     `deleted_at`, which nothing can write.
 *
 * Omitted as UNPORTABLE (documented, not weakened):
 *   1. cancelled purchase dropped from on-hand stock
 *   2. issuing stock that vanished refused
 *   3. write-off priced by live deliveries (`weightedUnitCost` exclusion of a voided delivery)
 *   4. deleting an issue leaves no cost and no withdrawal
 *
 * Cases 5 and 6 are ported 1:1 (same bodies, same assertions).
 */

interface AlertRow {
  item_id: string
  name?: string
  qty_on_hand: number
  safety_stock_qty: number
  reorder_qty: number
}

function stockItem(safetyStockMilli: number): Record<string, unknown> {
  return {
    name: 'صنف اختبار',
    category: 'compost',
    base_unit: 'kg',
    safety_stock_qty: safetyStockMilli,
    default_unit_cost_piastres: 0,
    is_active: true,
  }
}

/** Optional legs are left out, not nulled: `optionalInt`/`optionalStr` treat a JSON `null` as a
 *  type error and answer VALIDATION_FAILED (`convex/inventory_ops.ts:54-83`). */
async function createStockItem(farm: Farm, safetyStockMilli: number): Promise<string> {
  const res = await farm.post('/inventory-items', stockItem(safetyStockMilli))
  if (res.status !== 201) {
    throw new Error(`inventory item create failed: ${describeResult(res)}`)
  }
  return String((data<{ id: string }>(res)).id)
}

async function alertRows(farm: Farm): Promise<AlertRow[]> {
  const res = await farm.get('/inventory/alerts')
  if (res.status !== 200) {
    throw new Error(`alerts failed: ${describeResult(res)}`)
  }
  return data<AlertRow[]>(res)
}

function alertFor(rows: AlertRow[], itemId: string): AlertRow | undefined {
  return rows.find((row) => row.item_id === itemId)
}

describe('a live delivery then a live write-off leave the shelf and the alert in sync', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('reports the stock left after a live delivery and a live write-off', async () => {
    const itemId = await createStockItem(farm, 1000)

    const received = await farm.post('/inventory/receive', {
      item_id: itemId,
      qty_milli: 5000,
      unit_cost_piastres: 100000,
      occurred_at: '2026-07-16T08:00:00.001Z',
    })
    expect(received.status, describeResult(received)).toBe(201)
    expect(data<Record<string, unknown>>(received)['value_piastres']).toBe(500000)

    const writtenOff = await farm.post('/inventory/adjust', {
      item_id: itemId,
      qty_milli: 4500,
      direction: 'out',
      reason: 'تسوية جرد',
      occurred_at: '2026-07-18T08:00:00.001Z',
    })
    expect(writtenOff.status, describeResult(writtenOff)).toBe(201)

    const alert = alertFor(await alertRows(farm), itemId)
    expect(alert).toBeDefined()
    expect(alert?.qty_on_hand).toBe(500)
    expect(alert?.reorder_qty).toBe(500)
  })
})

describe('the alert list covers every item in the farm', () => {
  let farm: Farm
  let ids: string[]

  beforeAll(async () => {
    farm = await startConvexFarm()
    ids = []
    for (let index = 1; index <= 201; index += 1) {
      ids.push(await createStockItem(farm, 1000))
    }
  })

  afterAll(async () => {
    await farm.close()
  })

  it('alerts on the 201st item that is below its safety stock', async () => {
    const rows = await alertRows(farm)
    // `convex/inventory_ops.ts:449` lists `inventory_items` with `listAll` (no fixed page, no
    // dropped cursor), so every item — including the last one created — reaches the alert list.
    expect(rows.length).toBe(201)
    expect(alertFor(rows, ids[200]!)).toBeDefined()
  })
})
