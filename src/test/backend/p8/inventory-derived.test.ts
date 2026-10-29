import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addRow, data, errorCode, readRev, startFarm, type Farm } from './farm-harness'

/**
 * `qty_on_hand` and `below_safety` are derived (`api/lib/resources.ts:485`;
 * `PLAN-backend.md:314` marks both **D**), and `PLAN-backend.md:582` defines
 * `GET /inventory/alerts` as «items with `qty_on_hand < safety_stock` + reorder qty» — the set of
 * such items, on one response. Two read paths build that set differently from every report read:
 *
 *  - `inventory.ts:317-324` lists `inventory_items` with `limit: 200` and never follows
 *    `next_cursor`, while the aggregation helper pages to exhaustion (`aggregate.ts:18-35`);
 *  - `loadMovements` (`inventory.ts:64-71`) passes `includeDeleted: true`, and every money read
 *    goes through `listAll` with `includeDeleted: false` (`aggregate.ts:27`).
 *
 * Oracle for the second: `PLAN-backend.md:148` and `:608` — a row carrying `deleted_at` is a
 * tombstone kept so the deletion propagates, not a row that still means something.
 */

interface AlertRow {
  item_id: string
  qty_on_hand: number
  safety_stock_qty: number
  reorder_qty: number
}

interface PlBody {
  pools: { materials: number }
}

function stockItem(safetyStockMilli: number): Record<string, unknown> {
  return {
    name: 'صنف اختبار',
    category: 'compost',
    base_unit: 'kg',
    pack_size_milli: null,
    safety_stock_qty: safetyStockMilli,
    default_unit_cost_piastres: 0,
    supplier_id: null,
    is_active: true,
  }
}

function movement(
  itemId: string,
  type: 'purchase' | 'issue',
  qtyMilli: number,
  unitCostPiastres: number,
  cycleId: string | null = null,
): Record<string, unknown> {
  return {
    item_id: itemId,
    type,
    qty_milli: qtyMilli,
    cycle_id: cycleId,
    chamber_id: null,
    supplier_id: null,
    unit_cost_piastres: unitCostPiastres,
    occurred_at: '2026-07-18T08:00:00.000Z',
    reason: null,
    waste_category: null,
    ref_doc_id: null,
  }
}

async function alertRows(farm: Farm): Promise<AlertRow[]> {
  const res = await farm.get('/inventory/alerts')
  if (res.status !== 200) {
    throw new Error(`alerts failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
  return data<AlertRow[]>(res)
}

function alertFor(rows: AlertRow[], itemId: string): AlertRow | undefined {
  return rows.find((row) => row.item_id === itemId)
}

/**
 * A cancelled delivery is not a delivery. No HTTP route can reach this state today —
 * `inventoryMovementConfig.remove === null` (`api/lib/resources.ts:488-500`), so a movement can
 * only be tombstoned by `crud.ts:361`-style deletion of a parent, `sales.ts:358`, `admin.ts:159`
 * or `telemetry.ts:259`, none of which targets `inventory_movements`. The cases below therefore
 * pin the divergence at the seam where it becomes visible, and are recorded as LATENT: the day a
 * delete affordance is added to the stock screen they are the guard that catches it.
 */
describe('a tombstoned movement stops being stock', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  async function cancelledDelivery(itemId: string, safetyStockMilli: number): Promise<void> {
    await addRow(farm, 'inventory_items', itemId, stockItem(safetyStockMilli))
    await addRow(farm, 'inventory_movements', `${itemId}-buy`, movement(itemId, 'purchase', 4000, 100000))
    await farm.repo.softDelete(
      'inventory_movements',
      `${itemId}-buy`,
      await readRev(farm, 'inventory_movements', `${itemId}-buy`),
      '1',
    )
  }

  it('drops the cancelled purchase from the on-hand count', async () => {
    await cancelledDelivery('x-cancel', 1000)
    const alert = alertFor(await alertRows(farm), 'x-cancel')
    // DEFECT: api/routes/inventory.ts:70 `includeDeleted: true` in `loadMovements`, against
    //   api/lib/aggregate.ts:27 `includeDeleted: false` on the report side. The warehouse still
    //   counts a delivery that was deleted, so the item is not below safety and never appears in
    //   the alert list at all. Expected `qty_on_hand: 0`, `reorder_qty: 1000`.
    //   Owner: backend lead.
    expect(alert).toBeDefined()
    expect(alert?.qty_on_hand).toBe(0)
    expect(alert?.reorder_qty).toBe(1000)
  })

  it('refuses to issue stock that no longer exists', async () => {
    await cancelledDelivery('x-phantom', 1000)
    const res = await farm.request('POST', '/inventory/issue', {
      body: { item_id: 'x-phantom', cycle_id: '4', qty_milli: 3000 },
      headers: { 'idempotency-key': 'issue-cancelled-delivery' },
    })
    // DEFECT: same cause — `qtyOnHand` (`inventory.ts:173`) answers from the tombstone, so the
    //   guard passes and the storekeeper books a 3000-unit, 300000-piastre issue of material that
    //   is not on the shelf. Expected 409 STOCK_INSUFFICIENT. Owner: backend lead.
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('STOCK_INSUFFICIENT')
  })

  it('prices a write-off by the deliveries that still exist', async () => {
    await addRow(farm, 'inventory_items', 'x-price', stockItem(0))
    await addRow(farm, 'inventory_movements', 'x-price-keep', movement('x-price', 'purchase', 1000, 100000))
    await addRow(farm, 'inventory_movements', 'x-price-void', movement('x-price', 'purchase', 9000, 1))
    await farm.repo.softDelete(
      'inventory_movements',
      'x-price-void',
      await readRev(farm, 'inventory_movements', 'x-price-void'),
      '1',
    )
    const res = await farm.request('POST', '/inventory/waste', {
      body: { item_id: 'x-price', qty_milli: 100, waste_category: 'mold', reason: 'عفن في التخزين' },
      headers: { 'idempotency-key': 'waste-after-voided-delivery' },
    })
    expect(res.status).toBe(201)
    // DEFECT: `weightedUnitCost` (`inventory.ts:89-100`) averages over the deleted delivery too, so
    //   1 kg that really cost 1000 EGP is priced at 100.01 EGP and the waste line below it carries
    //   10 piastres of value instead of 100. The diluted cost then rides into every cycle that
    //   issues this item. Expected `unit_cost_piastres: 100000`, `value_piastres: 10000`;
    //   actual 10001 and 1000. Owner: backend lead.
    const row = data<Record<string, unknown>>(res)
    expect(row['unit_cost_piastres']).toBe(100000)
    expect(row['value_piastres']).toBe(10000)
  })
})

describe('one report and one shelf read the same movements', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addRow(farm, 'inventory_items', 'x-two', stockItem(4500))
    await addRow(farm, 'inventory_movements', 'x-two-buy', movement('x-two', 'purchase', 4000, 100000))
    await addRow(farm, 'inventory_movements', 'x-two-gone', movement('x-two', 'issue', 1000, 100000, '4'))
    await farm.repo.softDelete(
      'inventory_movements',
      'x-two-gone',
      await readRev(farm, 'inventory_movements', 'x-two-gone'),
      '1',
    )
  })

  afterAll(async () => {
    await farm.close()
  })

  it('counts the deleted issue as neither a cost nor a withdrawal', async () => {
    const body = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    // The report side is right: `listAll` drops the tombstone, so the cycle carries no cost for it.
    expect(body.pools.materials).toBe(0)
    const alert = alertFor(await alertRows(farm), 'x-two')
    // DEFECT: INV-9 — one soft-deleted row, two answers on one farm. `aggregate.ts:27` ignored it,
    //   `inventory.ts:70` did not, so the shelf says 3 kg when 4 kg are there. Expected 4000.
    //   Owner: backend lead.
    expect(alert?.qty_on_hand).toBe(4000)
  })
})

describe('the alert list is derived from the movements that exist', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addRow(farm, 'inventory_items', 'ctl-1', stockItem(1000))
  })

  afterAll(async () => {
    await farm.close()
  })

  it('reports the stock left after a live delivery and a live write-off', async () => {
    const received = await farm.request('POST', '/inventory/receive', {
      body: { item_id: 'ctl-1', qty_milli: 5000, unit_cost_piastres: 100000 },
      headers: { 'idempotency-key': 'ctl-receive' },
    })
    expect(received.status).toBe(201)
    expect(data<Record<string, unknown>>(received)['value_piastres']).toBe(500000)

    const writtenOff = await farm.request('POST', '/inventory/adjust', {
      body: { item_id: 'ctl-1', qty_milli: 4500, direction: 'out', reason: 'تسوية جرد' },
      headers: { 'idempotency-key': 'ctl-adjust' },
    })
    expect(writtenOff.status).toBe(201)

    const alert = alertFor(await alertRows(farm), 'ctl-1')
    expect(alert).toBeDefined()
    expect(alert?.qty_on_hand).toBe(500)
    expect(alert?.reorder_qty).toBe(500)
  })
})

/**
 * 201 items is not exotic: PRD §10.2 alerts on packaging and disinfectant, and a farm that stocks
 * one row per consumable per supplier passes 200 inside a year. The route's own response is a bare
 * array (`inventory.ts:338`), so a client cannot page past what the server dropped.
 */
describe('the alert list covers every item in the farm', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    for (let index = 1; index <= 201; index += 1) {
      await addRow(farm, 'inventory_items', `item-${String(index).padStart(3, '0')}`, stockItem(1000))
    }
  })

  afterAll(async () => {
    await farm.close()
  })

  it('alerts on the 201st item that is below its safety stock', async () => {
    const rows = await alertRows(farm)
    // DEFECT: api/routes/inventory.ts:317-324 reads one `limit: 200` page and ignores
    //   `next_cursor`, while `aggregate.ts:18-35` pages to exhaustion for the same collection.
    //   `item-201` is below safety and is not in the answer: 200 rows returned. Owner: backend lead.
    expect(rows.length).toBe(201)
    expect(alertFor(rows, 'item-201')).toBeDefined()
  })
})
