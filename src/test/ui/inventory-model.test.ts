import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import {
  adjustBody,
  issueBody,
  receiveBody,
  signedMovement,
  sortedMovements,
  stockRows,
  wasteBody,
  type MovementRow,
  type StockItemRow,
} from '@/src/lib/inventoryModel'
import type { StockAlert } from '@/src/hooks/api'

/**
 * PLAN §4.11–4.14 against the real contract. The two things the screens may not fake:
 * the quantity on hand (`/inventory/alerts` is the only place the server publishes it)
 * and the sign of a movement (the server's own `DIRECTIONAL_MOVEMENT_MULTIPLIER`).
 */

function item(overrides: Partial<StockItemRow> = {}): StockItemRow {
  return {
    id: '31',
    name: 'كومبوست نجيل',
    category: 'compost',
    base_unit: 'kg',
    pack_size_milli: null,
    safety_stock_qty: 5_000,
    default_unit_cost_piastres: 12_000,
    supplier_id: '4',
    is_active: true,
    created_at: '2026-10-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-01T08:00:00.000Z',
    updated_by: '1',
    rev: 2,
    deleted_at: null,
    ...overrides,
  }
}

function alert(overrides: Partial<StockAlert> = {}): StockAlert {
  return {
    item_id: '31',
    name: 'كومبوست نجيل',
    qty_on_hand: 3_000,
    safety_stock_qty: 5_000,
    reorder_qty: 2_000,
    ...overrides,
  }
}

function movement(overrides: Partial<MovementRow> = {}): MovementRow {
  return {
    id: '77',
    item_id: '31',
    type: 'issue',
    qty_milli: 2_000,
    cycle_id: '41',
    chamber_id: null,
    supplier_id: null,
    unit_cost_piastres: 12_000,
    occurred_at: '2026-10-20T08:00:00.000Z',
    reason: null,
    waste_category: null,
    ref_doc_id: null,
    created_at: '2026-10-20T08:00:00.000Z',
    created_by: '1',
    ...overrides,
  }
}

describe('stockRows', () => {
  it('shows the server balance and a low chip when the alert lists the item', () => {
    const [row] = stockRows([item()], [alert()])
    expect(row).toMatchObject({ onHandMilli: 3_000, status: 'low', reorderMilli: 2_000 })
  })

  it('calls an empty balance «خلص», still from the server number', () => {
    const [row] = stockRows([item()], [alert({ qty_on_hand: 0, reorder_qty: 5_000 })])
    expect(row?.status).toBe('out')
  })

  it('marks an item the alerts said nothing about as fine, not as zero', () => {
    const [row] = stockRows([item({ id: '32' })], [alert()])
    expect(row).toMatchObject({ onHandMilli: null, status: 'ok', reorderMilli: null })
  })

  it('leaves the status unknown when the alerts never loaded', () => {
    const [row] = stockRows([item()], null)
    expect(row).toMatchObject({ onHandMilli: null, status: null })
  })

  it('keeps inactive items out of the list', () => {
    expect(stockRows([item({ is_active: false })], [])).toHaveLength(0)
  })
})

describe('issueBody', () => {
  it('sends exactly the three fields `POST /inventory/issue` takes', () => {
    const result = issueBody({ itemId: '31', qty: '2.5', cycleId: '41' })
    expect(result.errors).toEqual({})
    expect(result.body).toEqual({ item_id: '31', cycle_id: '41', qty_milli: 2_500 })
  })

  it('refuses an item, a cycle, or a quantity the route would reject', () => {
    expect(issueBody({ itemId: '', qty: '1', cycleId: '41' }).errors.itemId).toBe(COPY.inventory.pickItem)
    expect(issueBody({ itemId: '31', qty: '1', cycleId: '' }).errors.cycleId).toBe(COPY.inventory.pickCycle)
    expect(issueBody({ itemId: '31', qty: '0', cycleId: '41' }).errors.qty).toBe(COPY.inventory.errQty)
    expect(issueBody({ itemId: '31', qty: 'x', cycleId: '41' }).errors.qty).toBe(COPY.inventory.errQty)
  })
})

describe('receiveBody', () => {
  it('requires the unit cost the server requires, and takes the supplier when picked', () => {
    const result = receiveBody({ itemId: '31', qty: '10', unitCostEgp: '120', supplierId: '4' })
    expect(result.body).toEqual({
      item_id: '31',
      qty_milli: 10_000,
      unit_cost_piastres: 12_000,
      supplier_id: '4',
    })
    expect(receiveBody({ itemId: '31', qty: '10', unitCostEgp: '', supplierId: '' }).body).toBeNull()
  })

  it('omits supplier_id instead of sending an empty id', () => {
    const result = receiveBody({ itemId: '31', qty: '10', unitCostEgp: '120', supplierId: '' })
    expect(result.body).not.toHaveProperty('supplier_id')
  })
})

describe('adjustBody and wasteBody', () => {
  it('refuses a settlement without the reason the server insists on', () => {
    const result = adjustBody({ itemId: '31', qty: '1', direction: 'out', reason: '  ' })
    expect(result.errors.reason).toBe(COPY.inventory.reasonRequired)
    expect(result.body).toBeNull()
  })

  it('needs a direction, since `direction` is an enum the route parses', () => {
    expect(adjustBody({ itemId: '31', qty: '1', direction: '', reason: 'مخالفة' }).errors.direction).toBe(
      COPY.inventory.errDirection,
    )
  })

  it('sends the in/out flag the route maps to a movement type', () => {
    expect(adjustBody({ itemId: '31', qty: '0.5', direction: 'in', reason: 'مخالفة جرد' }).body).toEqual({
      item_id: '31',
      qty_milli: 500,
      direction: 'in',
      reason: 'مخالفة جرد',
    })
  })

  it('requires a reason and a category for a waste movement', () => {
    const missing = wasteBody({ itemId: '31', qty: '1', category: '', reason: '' })
    expect(missing.errors.category).toBe(COPY.harvest.errWasteReason)
    expect(missing.errors.reason).toBe(COPY.inventory.reasonRequired)
    expect(
      wasteBody({ itemId: '31', qty: '1', category: 'mold', reason: 'رطوبة', cycleId: '41' }).body,
    ).toEqual({ item_id: '31', qty_milli: 1_000, waste_category: 'mold', reason: 'رطوبة', cycle_id: '41' })
  })
})

describe('movements', () => {
  it('signs a movement with the server’s own direction table', () => {
    expect(signedMovement(movement({ type: 'issue' }))).toBe(-2_000)
    expect(signedMovement(movement({ type: 'purchase' }))).toBe(2_000)
    expect(signedMovement(movement({ type: 'adjustment' }))).toBe(-2_000)
    expect(signedMovement(movement({ type: 'return' }))).toBe(2_000)
  })

  it('keeps only this item’s rows, newest first', () => {
    const rows = sortedMovements(
      [movement(), movement({ id: '78', occurred_at: '2026-10-26T08:00:00.000Z' }), movement({ id: '79', item_id: '33' })],
      '31',
    )
    expect(rows.map((row) => row.id)).toEqual(['78', '77'])
  })
})
