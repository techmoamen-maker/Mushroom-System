import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  MONEY_CAP_PIASTRES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
  WEIGHT_CAP_G,
} from '../../../../convex/lib/resources'
import type { ResourceConfig } from '../../../../convex/lib/fields'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/magnitudes.test.ts`, case for case.
 *
 * INV-6, PLAN-backend.md §8.3 verbatim (line 1012): «numeric ranges (weights ≥ 0 and ≤ 100,000 kg/row,
 * money ≥ 0 and ≤ 10^10 piastres, days 0…400, bp 0…10000)». Those two ceilings are the constants
 * `convex/lib/resources.ts:62-63` exports, and every generic create/update route parses through
 * `parseFieldValue` (`convex/lib/fields.ts:97-108`), which refuses anything outside `min…max` with
 * `VALIDATION_FAILED` naming the field.
 *
 * The Express suite's headline defect was `int()` defaulting its ceiling to `Number.MAX_SAFE_INTEGER`
 * (`api/lib/crud.ts:38`), so a money field written as `int(1)` took 10^10+1. The same default exists in
 * the Convex double (`convex/lib/fields.ts:28`), which is why the static sweep below is not decoration:
 * a money or weight field declared without its ceiling passes nothing, and the sweep is the only thing
 * that walks every `ResourceConfig.fields` map at once.
 *
 * Port deltas — none of them a weakened assertion:
 * 1. **The refusal is asserted by name, not only by status.** p8 stopped at `400` +
 *    `VALIDATION_FAILED`; the gate here also answers *which* field, so each case pins
 *    `error.details.field` too (`convex/lib/fields.ts:105`). That is the caller-visible half of the
 *    contract and it is what tells a farmer their weight, not their cycle id, was refused.
 * 2. **The row that p8 pushed in through `farm.repo.create` arrives over the route.** p8's last case
 *    seeded a `production` row with the back door; here it is a `POST /api/production`, which is the
 *    only way a row reaches Convex (harness header, difference 2).
 * 3. **No conditional branch.** p8 wrote `if (stored.status !== 201) { expect(400); return }` to cover
 *    both a refusing and an accepting backend. Convex refuses, so the port asserts the refusal
 *    outright — a strictly stronger claim than the branch it replaces — and then asserts the P&L
 *    figure exactly (`total_cost_piastres === 0`) instead of p8's `≤ MONEY_CAP + 400 000` slack. Zero
 *    is the hand-computed answer: the only expense row in the farm is the `status: 'draft'` one the
 *    previous case stored, and the P&L counts approved `general`/`other` spend only
 *    (`convex/lib/aggregate.ts:138-146`, INV-9), while the convex seed writes no rent, asset, employee
 *    or utility row (`convex/seed.ts:62-81`).
 */

const ONE_PIASTRE_PAST_MONEY_CAP = MONEY_CAP_PIASTRES + 1
const ONE_GRAM_PAST_WEIGHT_CAP = WEIGHT_CAP_G + 1

const ALL_RESOURCES: ResourceConfig[] = [
  ...MASTER_DATA_RESOURCES,
  ...OPERATIONS_RESOURCES,
  ...INVENTORY_RESOURCES,
  ...FINANCE_RESOURCES,
  ...SALES_READ_RESOURCES,
  ...READ_ONLY_RESOURCES,
]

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

function harvestBody(grossWeightG: number, netWeightG: number): Record<string, unknown> {
  return {
    cycle_id: '4',
    grade: 'A',
    flush_no: 1,
    harvest_date: '2026-07-18',
    gross_weight_g: grossWeightG,
    net_weight_g: netWeightG,
    worker_id: '1',
    qty_unit: 'kg',
  }
}

/** The field the gate blamed — `convex/lib/fields.ts:105` puts it in `error.details.field`. */
function refusedField(res: ApiResult): unknown {
  return errorDetails(res)?.['field']
}

describe('money and weight magnitudes have the documented ceilings', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses a piastre amount above 10^10', async () => {
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(ONE_PIASTRE_PAST_MONEY_CAP),
      headers: { 'idempotency-key': 'money-cap-1' },
    })
    // Guards `expenseConfig.amount_piastres: int(1, MONEY_CAP_PIASTRES)` (`convex/lib/resources.ts:557`)
    //   and the same sweep over the payment, petty-cash, labour, payroll, utility, asset and
    //   maintenance-log configs plus `intOrNull` on greenhouse rent (`convex/lib/resources.ts:86`).
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(refusedField(res)).toBe('amount_piastres')
  })

  it('still accepts a piastre amount exactly at the ceiling', async () => {
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(MONEY_CAP_PIASTRES),
      headers: { 'idempotency-key': 'money-cap-2' },
    })
    expect(res.status, describeResult(res)).toBe(201)
    // Stored whole: the gate bounds the value, it does not clamp it.
    const id = data<{ id: string }>(res).id
    const stored = await farm.get(`/expenses/${id}`)
    expect(stored.status, describeResult(stored)).toBe(200)
    expect(data<Record<string, unknown>>(stored)['amount_piastres']).toBe(MONEY_CAP_PIASTRES)
  })

  it('refuses a harvest weight above 100,000 kg per row', async () => {
    const res = await farm.request('POST', '/production', {
      body: harvestBody(ONE_GRAM_PAST_WEIGHT_CAP, ONE_GRAM_PAST_WEIGHT_CAP),
      headers: { 'idempotency-key': 'weight-cap-1' },
    })
    // Guards `productionConfig.gross_weight_g: int(1, WEIGHT_CAP_G)` and `net_weight_g: int(0, …)`
    //   (`convex/lib/resources.ts:410-411`) — `gross_weight_g` is parsed first and is the field blamed.
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(refusedField(res)).toBe('gross_weight_g')
  })

  it('never lets a stored row brick the P&L it feeds', async () => {
    const harvested = await farm.post('/production', harvestBody(1300000, 1234567))
    expect(harvested.status, describeResult(harvested)).toBe(201)
    const stored = await farm.request('POST', '/expenses', {
      body: { ...expenseBody(ONE_PIASTRE_PAST_MONEY_CAP), expense_type: 'maintenance' },
      headers: { 'idempotency-key': 'money-cap-3' },
    })
    // The write is refused at the boundary: nothing was stored that could brick anything.
    expect(stored.status, describeResult(stored)).toBe(400)
    expect(errorCode(stored)).toBe('VALIDATION_FAILED')
    const res = await farm.get('/cycles/4/report/pl')
    // Re-introducing an uncapped money field takes the 201 branch and fails here: `divRound`
    //   (`convex/lib/money.ts:11`) throws past 2^53 and `convex/lib/guard.ts`/`guard()` reports an
    //   unexpected throw as 500 INTERNAL. The same 500 stays reachable through the surfaces this sweep
    //   does not walk — pinned in `magnitudes-outside-the-gate.test.ts`.
    expect(res.status, describeResult(res)).toBe(200)
    const body = data<{ total_cost_piastres: number; by_grade: Array<Record<string, unknown>> }>(res)
    // Not vacuous: the harvest above really is in the P&L's kg, so the zero below is a cost figure, not
    // an empty farm.
    expect(body.by_grade.find((row) => row['grade'] === 'A')?.['net_weight_g']).toBe(1234567)
    expect(body['total_cost_piastres']).toBe(0)
  })
})

describe('the ceilings are inclusive on both sides of the gate', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('accepts a harvest row sitting exactly on the weight ceiling', async () => {
    // §8.3 reads «≤ 100,000 kg/row», so the ceiling itself is legal. `net_weight_g` is kept at 0 so
    // this control row cannot move a kilogram figure another case in this file asserts.
    const res = await farm.post('/production', harvestBody(WEIGHT_CAP_G, 0))
    expect(res.status, describeResult(res)).toBe(201)
    expect(data<Record<string, unknown>>(res)['gross_weight_g']).toBe(WEIGHT_CAP_G)
  })

  it('refuses the net weight alone above the ceiling and names the net field', async () => {
    const res = await farm.post('/production', harvestBody(1300000, ONE_GRAM_PAST_WEIGHT_CAP))
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(refusedField(res)).toBe('net_weight_g')
  })

  it('refuses a waste row above the same weight ceiling', async () => {
    // `wasteLogConfig.qty_g: int(1, WEIGHT_CAP_G)` (`convex/lib/resources.ts:362`) — a weight field the
    // P&L's kg figures never read, which is exactly how a ceiling gets forgotten.
    const res = await farm.post('/waste-logs', {
      chamber_id: '1',
      cycle_id: '4',
      category: 'storage',
      qty_g: ONE_GRAM_PAST_WEIGHT_CAP,
      occurred_at: '2026-07-18T12:00:00.001Z',
      source: 'storage',
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(refusedField(res)).toBe('qty_g')
  })

  it('refuses a petty-cash transfer one piastre above the money ceiling', async () => {
    // `pettyCashTransferConfig.amount_piastres: int(1, MONEY_CAP_PIASTRES)`
    // (`convex/lib/resources.ts:626`) — money that moves between accounts and feeds `current_balance`.
    const res = await farm.post('/petty-cash/transfers', {
      from_account: '1',
      to_account: '1',
      amount_piastres: ONE_PIASTRE_PAST_MONEY_CAP,
      occurred_at: '2026-07-18T12:00:00.001Z',
      reason: 'cap probe',
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(refusedField(res)).toBe('amount_piastres')
  })
})

describe('every Convex money and weight field declares a finite ceiling', () => {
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
    // declared outside that map — the hand-written bodies in `convex/cycles_ops.ts`,
    // `convex/inventory_ops.ts`, `convex/sales_ops.ts`, `convex/admin_ops.ts` — is invisible here, and
    // that blind spot is pinned in `magnitudes-outside-the-gate.test.ts`.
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
    expect(offenders).toEqual([])
  })

  it('walks the whole Convex resource map, not a slice of it', () => {
    // The sweep is only worth what it covers: every config `configBySegment` can route to must be in it.
    expect(ALL_RESOURCES.length).toBeGreaterThanOrEqual(22)
    const segments = new Set(ALL_RESOURCES.map((config) => config.segment))
    for (const segment of ['expenses', 'production', 'payments', 'waste-logs', 'petty-cash/transfers']) {
      expect(segments.has(segment), segment).toBe(true)
    }
  })
})
