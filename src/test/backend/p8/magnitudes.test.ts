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
    // Guards the fix at `expenseConfig.amount_piastres` in api/lib/resources.ts — `int(1, MONEY_CAP_PIASTRES)`.
    //   Same sweep for the other money fields: the payment, petty-cash and labour configs, and the
    //   `intOrNull` on greenhouse rent.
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
    // Guards the fix at `productionConfig.gross_weight_g` / `net_weight_g` in api/lib/resources.ts —
    //   `int(1, WEIGHT_CAP_G)` and `int(0, WEIGHT_CAP_G)` — and the same on `inventoryItemConfig.qty_g`.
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
    // The write above is now refused at the boundary, so this branch is the "nothing to brick" path.
    //   It stays because a re-introduced uncapped money field takes the 201 branch and fails here:
    //   `divRound` (api/lib/div-round.ts:8) throws a plain Error past 2^53 and api/lib/http.ts:109
    //   reports it as 500. The same 500 is still reachable through the surfaces this sweep does not
    //   walk — pinned red in `magnitudes-outside-the-gate.test.ts`.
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
    // Guards the ceiling sweep over `ResourceConfig.fields`. Its reach is the rule's reach: money
    //   declared outside that map is unbounded and this assertion cannot see it — the live hole is
    //   pinned red in `magnitudes-outside-the-gate.test.ts`.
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
    // Guards the same sweep on the weight side, with the same blind spot for hand-declared fields.
    expect(offenders).toEqual([])
  })
})
