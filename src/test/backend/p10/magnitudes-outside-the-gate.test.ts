import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  MONEY_CAP_PIASTRES,
  WEIGHT_CAP_G,
} from '../../../../convex/lib/resources'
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
 * The Convex twin of `src/test/backend/p8/magnitudes-outside-the-gate.test.ts`, case for case.
 *
 * PLAN-backend.md §8.3 (line 1012) caps money at 10^10 piastres and a row at 100,000 kg.
 * `magnitudes.test.ts` walks `ResourceConfig.fields`, which `convex/lib/resources.ts` declares and
 * `convex/lib/fields.ts:97-108` enforces. Every Convex write surface that parses its **own** body sits
 * outside that walk: `SETUP_FIELDS` / `PATCH_FIELDS` in `convex/cycles_ops.ts:56-79`, the hand-written
 * validators in `convex/inventory_ops.ts:61-83` and `convex/sales_ops.ts:63-90`, the row-by-row parse in
 * `convex/production_ops.ts:42-51`, and the settings patch in `convex/admin_ops.ts:293-356`.
 *
 * Two of the ported surfaces multiply inside a money engine, so a payload whose parts are each inside
 * §8.3 can overflow `divRound`'s safe-integer range (`convex/lib/money.ts:11`) and be reported as a 500
 * INTERNAL. The demand is the one the error envelope already promises: an out-of-range number is a 4xx
 * the caller can read, never a server fault. `derivedValueExceedsMoneyCap`
 * (`convex/lib/resources.ts:65-67`) compares in BigInt, which is why the refusal is reachable at all —
 * the product crosses 2^53 while both factors are still in range.
 *
 * Port deltas — none of them a weakened assertion:
 * 1. **Rows arrive over the route.** p8 pushed the inventory item and the wholesale customer in with
 *    `addRow`/`addWholesaleCustomer`; here they are `POST /api/inventory-items` and
 *    `POST /api/customers`, and the ids are read from the responses instead of being invented. The
 *    bodies are the same values (`credit_limit_piastres: 0` still skips the credit guard, so the only
 *    thing between the client and the multiplication is the bound under test).
 * 2. **The p8 `≥ 400 && < 500 && code !== 'INTERNAL'` bounds are kept and tightened.** Convex answers
 *    the refusal by name, so each case also pins `400`, `VALIDATION_FAILED` and the field the gate
 *    blamed (`unit_cost_piastres` on the receipt, `qty_milli` on the invoice line — the factor the
 *    caller controls). p8 could not claim that on Express because the zod refine surfaced no field.
 * 3. **`PATCH /api/cycles/4` needs `If-Match`.** `convex/http.ts:335-338` refuses a PATCH without a
 *    revision, so the rev is read back over the API before each attempt instead of pulled from the repo
 *    as p8's `readRev` did. Refused writes do not bump it, which the last case in the group proves.
 */

const WEIGHT_CAP_MILLI = WEIGHT_CAP_G * 1000
/** Each factor alone is inside §8.3; the product is 10^21, past 2^53. */
const CAP_X_CAP = { qty_milli: WEIGHT_CAP_MILLI, unit_cost_piastres: MONEY_CAP_PIASTRES }
/** `isIsoUtc` (`convex/lib/validate.ts:8-17`) rejects a `.000Z` instant, so every stamp carries ms. */
const AT = '2026-07-18T12:00:00.001Z'
const ONE_PIASTRE_PAST_MONEY_CAP = MONEY_CAP_PIASTRES + 1
const ONE_GRAM_PAST_WEIGHT_CAP = WEIGHT_CAP_G + 1

/** The four cycle weight fields p8 walks: declared by hand in `convex/cycles_ops.ts:56-73`. */
const CYCLE_WEIGHT_FIELDS = [
  'compost_qty_g',
  'compost_dry_weight_g',
  'spawn_qty_g',
  'casing_qty_g',
] as const

async function cycleRev(farm: Farm): Promise<number> {
  const res = await farm.get('/cycles/4')
  expect(res.status, describeResult(res)).toBe(200)
  const rev = data<Record<string, unknown>>(res)['rev']
  expect(typeof rev).toBe('number')
  return Number(rev)
}

async function patchCycle(farm: Farm, field: string, value: number): Promise<ApiResult> {
  return await farm.request('PATCH', '/cycles/4', {
    body: { [field]: value },
    ifMatch: await cycleRev(farm),
    headers: { 'idempotency-key': `cap-${field}` },
  })
}

describe('the caps PLAN §8.3 states also bind the Convex write surfaces it never mentions', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  // A ceiling `int(min, max)` defaults to Number.MAX_SAFE_INTEGER (`convex/lib/fields.ts:28`); a
  // hand-written `{ t: 'int', min }` is the same hole — unless it carries its max, as these do.
  for (const field of CYCLE_WEIGHT_FIELDS) {
    it(`refuses a cycle ${field} above 100,000 kg`, async () => {
      // Guards `SETUP_FIELDS` in `convex/cycles_ops.ts:66-71`, where all four carry
      //   `max: WEIGHT_CAP_G`, and `PATCH_FIELDS` (line 77) which spreads that map. The static sweep in
      //   `magnitudes.test.ts` reads only `ResourceConfig.fields` and cannot see either: deleting one
      //   `max` there fails nothing, so this case is the only guard on the surface. Reverting the
      //   ceiling returns 200 and stores a weight 1000× past the ceiling.
      const res = await patchCycle(farm, field, ONE_GRAM_PAST_WEIGHT_CAP)
      expect(res.status, describeResult(res)).toBe(400)
      expect(errorCode(res)).toBe('VALIDATION_FAILED')
      expect(errorDetails(res)?.['field']).toBe(field)
    })
  }

  it('refuses a cycle initial investment above 10^10 piastres', async () => {
    // Guards the same map's money entry (`convex/cycles_ops.ts:72`). `initial_investment_piastres` is
    //   capital, not cost (`PLAN-backend.md:915-917`), but it is reported on every P&L
    //   (`convex/reports_ops.ts:197`), so an unbounded value there is a figure a farmer divides by.
    const res = await patchCycle(farm, 'initial_investment_piastres', ONE_PIASTRE_PAST_MONEY_CAP)
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('initial_investment_piastres')
  })

  it('refuses an inventory receipt whose line value cannot be held in piastres', async () => {
    const item = await farm.post('/inventory-items', {
      name: 'سماد',
      category: 'compost',
      base_unit: 'kg',
      safety_stock_qty: 0,
      default_unit_cost_piastres: 0,
      is_active: true,
    })
    expect(item.status, describeResult(item)).toBe(201)
    const itemId = data<{ id: string }>(item).id
    const res = await farm.request('POST', '/inventory/receive', {
      body: { item_id: itemId, ...CAP_X_CAP, occurred_at: AT },
      headers: { 'idempotency-key': 'receive-cap-x-cap' },
    })
    // Guards the bound in `convex/inventory_ops.ts:285-287`, the Convex twin of the `receiveSchema`
    //   refinement at `api/routes/inventory.ts:42-45`. Removing it brings the 500 back: `positiveInt`
    //   (`convex/inventory_ops.ts:61`) and `nonNegativeInt` (line 68) both pass these factors, and
    //   `insertMovement`'s `value_piastres` (line 205) is the `divRound` that faults.
    expect(res.status, describeResult(res)).toBeGreaterThanOrEqual(400)
    expect(res.status, describeResult(res)).toBeLessThan(500)
    expect(errorCode(res)).not.toBe('INTERNAL')
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('unit_cost_piastres')
  })

  it('refuses an invoice line whose value cannot be held in piastres', async () => {
    const customer = await farm.post('/customers', {
      name: 'تاجر الجملة',
      type: 'wholesale',
      credit_limit_piastres: 0,
      payment_terms_days: 30,
      is_active: true,
    })
    expect(customer.status, describeResult(customer)).toBe(201)
    const customerId = data<{ id: string }>(customer).id
    const res = await farm.request('POST', '/invoices', {
      body: {
        customer_id: customerId,
        lines: [
          {
            cycle_id: '4',
            grade: 'A',
            // The same two factors as the receipt above; the invoice names the price side
            // `unit_price_piastres` (`convex/sales_ops.ts:269-277`).
            qty_milli: CAP_X_CAP.qty_milli,
            unit_price_piastres: MONEY_CAP_PIASTRES,
          },
        ],
        issued_at: AT,
      },
      headers: { 'idempotency-key': 'invoice-cap-x-cap' },
    })
    // Guards the same bound applied in the resolve loop where the unit price is known
    //   (`convex/sales_ops.ts:333-335`, twin of `api/routes/sales.ts:223-225`) — client-supplied or read
    //   from the price list, both arrive there before the `divRound` at line 340 turns qty × price into a
    //   line total. `credit_limit_piastres: 0` skips the credit guard, so nothing else bounds it.
    expect(res.status, describeResult(res)).toBeGreaterThanOrEqual(400)
    expect(res.status, describeResult(res)).toBeLessThan(500)
    expect(errorCode(res)).not.toBe('INTERNAL')
    expect(res.status, describeResult(res)).toBeGreaterThanOrEqual(400)
    expect(res.status, describeResult(res)).toBeLessThan(500)
    expect(errorCode(res)).not.toBe('INTERNAL')
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('qty_milli')
  })

  it('refuses a bulk harvest row above the weight ceiling and points at the row', async () => {
    // Added on port: `POST /api/production/bulk` parses each row by hand
    //   (`convex/production_ops.ts:42-51`, twin of `api/routes/production.ts:26-35`) instead of going
    //   through the generic create route, so the static sweep cannot see it and the single-create case
    //   does not cover it. The refusal must name the row and must store nothing.
    const res = await farm.post('/production/bulk', {
      rows: [
        {
          cycle_id: '4',
          grade: 'A',
          flush_no: 1,
          harvest_date: '2026-07-18',
          gross_weight_g: 1300000,
          net_weight_g: 1234567,
          worker_id: '1',
        },
        {
          cycle_id: '4',
          grade: 'B',
          flush_no: 1,
          harvest_date: '2026-07-18',
          gross_weight_g: ONE_GRAM_PAST_WEIGHT_CAP,
          net_weight_g: ONE_GRAM_PAST_WEIGHT_CAP,
          worker_id: '1',
        },
      ],
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['index']).toBe(1)
    expect(errorDetails(res)?.['field']).toBe('gross_weight_g')
    const stored = await farm.get('/production?cycle_id=4')
    expect(stored.status, describeResult(stored)).toBe(200)
    expect(data<unknown[]>(stored)).toEqual([])
  })

  it('leaves the cycle document untouched after five refusals', async () => {
    const before = data<Record<string, unknown>>(await farm.get('/cycles/4'))
    expect(before['compost_qty_g']).toBe(null)
    expect(before['initial_investment_piastres']).toBe(45400)
    expect(before['rev']).toBe(1)
    // `convex/seed.ts:109` stores 45 400 on the migrated cycle; nothing above moved it.
    expect(await cycleRev(farm)).toBe(1)
  })
})

describe('the approval-ceiling write surface carries the money cap too', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses a supervisor ceiling above 10^10 piastres', async () => {
    // Added on port, and it is LEFT RED: this is a product defect on the Convex side, not a backend-shape
    //   difference. `settings/approval_limits` is the money ceiling behind `POST /api/expenses/:id/approve`
    //   (`convex/finance_ops.ts:91-113`), so an unbounded ceiling is an authorization answer, and
    //   PLAN-backend.md:196 fixes that document's shape as "integer piastres".
    //   Express refuses it: `api/routes/admin.ts:248-250` calls `validateApprovalLimits`, whose range
    //   check `value > MONEY_CAP_PIASTRES` throws `VALIDATION_FAILED` at `api/routes/admin.ts:54-64`.
    //   Convex has no twin of either: `convex/admin_ops.ts:304-336` validates only that the body is an
    //   object and that the key is a settings key, then patches the document
    //   (`convex/schema.ts:133` stores `supervisor: v.optional(v.number())`, no bound), so the absurd
    //   ceiling is stored and answered 200. The assertion below is the Express one, unchanged.
    const settings = await farm.get('/settings')
    expect(settings.status, describeResult(settings)).toBe(200)
    const settingsBody = data<Record<string, unknown>>(settings)
    const section = settingsBody['approval_limits']
    if (typeof section !== 'object' || section === null) {
      throw new Error(`GET /settings returned no approval_limits object: ${describeResult(settings)}`)
    }
    const limits = section as Record<string, unknown>
    expect(limits['supervisor']).toBe(200000)
    const res = await farm.request('PATCH', '/settings/approval_limits', {
      body: { supervisor: ONE_PIASTRE_PAST_MONEY_CAP },
      ifMatch: Number(limits['rev']),
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('supervisor')
  })
})
