import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
} from '../../../../api/lib/resources'
import type { ResourceConfig } from '../../../../api/lib/crud'
import { addRow, data, errorCode, startFarm, type Farm } from './farm-harness'

/**
 * INV-6, PLAN-backend.md §8.3 verbatim: «numeric ranges (weights ≥ 0 and ≤ 100,000 kg/row,
 * money ≥ 0 and ≤ 10^10 piastres, days 0…400, bp 0…10000)».
 * `int()` defaults its ceiling to `Number.MAX_SAFE_INTEGER` (api/lib/crud.ts:38), so a money
 * field written as `int(1)` accepts 10^10+1 — one piastre past the documented cap, and already
 * large enough to overflow the safe integer range the moment it is multiplied by a weight.
 */

const MONEY_CAP_PIASTRES = 10_000_000_000 // 10^10, PLAN §8.3
const WEIGHT_CAP_G = 100_000_000 // 100,000 kg, PLAN §8.3
const ONE_PIASTRE_PAST_MONEY_CAP = MONEY_CAP_PIASTRES + 1

const ALL_RESOURCES: ResourceConfig[] = [
  ...MASTER_DATA_RESOURCES,
  ...OPERATIONS_RESOURCES,
  ...INVENTORY_RESOURCES,
  ...FINANCE_RESOURCES,
  ...SALES_READ_RESOURCES,
  ...READ_ONLY_RESOURCES,
]

describe('money and weight magnitudes have the documented ceilings', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  function expenseBody(amount: number): Record<string, unknown> {
    return {
      cycle_id: '4',
      expense_type: 'general',
      amount_piastres: amount,
      occurred_at: '2026-07-18T12:00:00.001Z',
      payment_method: 'cash',
      status: 'draft',
      note: null,
    }
  }

  it('refuses a piastre amount above 10^10', async () => {
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(ONE_PIASTRE_PAST_MONEY_CAP),
      headers: { 'idempotency-key': 'money-cap-1' },
    })
    // DEFECT: api/lib/resources.ts:549 `amount_piastres: int(1)` has no ceiling, so the
    //   documented 10^10 cap is unenforced and the write is stored. Owner: backend lead.
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
  })

  it('still accepts a piastre amount exactly at the ceiling', async () => {
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(MONEY_CAP_PIASTRES),
      headers: { 'idempotency-key': 'money-cap-2' },
    })
    expect(res.status).toBe(201)
  })

  it('refuses a harvest weight above 100,000 kg per row', async () => {
    const res = await farm.request('POST', '/production', {
      body: {
        cycle_id: '4',
        grade: 'A',
        flush_no: 1,
        harvest_date: '2026-07-18',
        gross_weight_g: WEIGHT_CAP_G + 1,
        net_weight_g: WEIGHT_CAP_G + 1,
        worker_id: '1',
        qty_unit: 'kg',
      },
      headers: { 'idempotency-key': 'weight-cap-1' },
    })
    // DEFECT: api/lib/resources.ts:410-411 `gross_weight_g: int(1)` / `net_weight_g: int(0)`
    //   carry no ceiling. Owner: backend lead.
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
  })

  it('never lets a stored row brick the P&L it feeds', async () => {
    await addRow(farm, 'production', 'p-brick', {
      cycle_id: '4',
      grade: 'A',
      flush_no: 1,
      harvest_date: '2026-07-18',
      gross_weight_g: 1300000,
      net_weight_g: 1234567,
      worker_id: '1',
      qty_unit: 'kg',
    })
    const stored = await farm.request('POST', '/expenses', {
      body: { ...expenseBody(ONE_PIASTRE_PAST_MONEY_CAP), expense_type: 'maintenance' },
      headers: { 'idempotency-key': 'money-cap-3' },
    })
    if (stored.status !== 201) {
      // The write was refused at the boundary: nothing to brick.
      expect(stored.status).toBe(400)
      return
    }
    const res = await farm.get('/cycles/4/report/pl')
    // DEFECT: an accepted over-cap amount survives into `pools.maintenance`, and
    //   `divRound` (api/lib/div-round.ts:7) throws a plain Error past 2^53 — the report route
    //   answers 500 for a row the API promised to store. Owner: backend lead.
    expect(res.status).toBe(200)
    expect(data<Record<string, number>>(res).total_cost_piastres).toBeLessThanOrEqual(
      MONEY_CAP_PIASTRES + 400_000,
    )
  })
})

describe('every money and weight field declares a finite ceiling', () => {
  it('no *_piastres int field is unbounded above 10^10', () => {
    const offenders: string[] = []
    for (const config of ALL_RESOURCES) {
      for (const [field, spec] of Object.entries(config.fields)) {
        if (spec.t !== 'int' || !field.endsWith('_piastres')) {
          continue
        }
        if ((spec.max ?? Number.MAX_SAFE_INTEGER) > MONEY_CAP_PIASTRES) {
          offenders.push(`${config.collection}.${field} max=${spec.max ?? 'MAX_SAFE_INTEGER'}`)
        }
      }
    }
    // DEFECT: PLAN §8.3 caps money at 10^10 piastres; no resource config enforces it.
    //   Owner: backend lead.
    expect(offenders).toEqual([])
  })

  it('no *_g int field is unbounded above 100,000 kg', () => {
    const offenders: string[] = []
    for (const config of ALL_RESOURCES) {
      for (const [field, spec] of Object.entries(config.fields)) {
        if (spec.t !== 'int' || !field.endsWith('_g')) {
          continue
        }
        if ((spec.max ?? Number.MAX_SAFE_INTEGER) > WEIGHT_CAP_G) {
          offenders.push(`${config.collection}.${field} max=${spec.max ?? 'MAX_SAFE_INTEGER'}`)
        }
      }
    }
    // DEFECT: PLAN §8.3 caps a row at 100,000 kg; no resource config enforces it.
    //   Owner: backend lead.
    expect(offenders).toEqual([])
  })
})
