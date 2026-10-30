import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addRow,
  addWholesaleCustomer,
  errorCode,
  readRev,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * PLAN-backend.md §8.3 caps money at 10^10 piastres and a row at 100,000 kg. The P1-8 wave enforced
 * that at one surface: the `ResourceConfig` field maps in `api/lib/resources.ts`, which
 * `magnitudes.test.ts` walks. Every write path that declares its *own* schema sits outside that walk,
 * and it was there that the wave stopped — the five `{ t: 'int', min }` specs in
 * `api/routes/cycles.ts` and the `z.number().int()` bodies in `api/routes/{inventory,sales}.ts`.
 *
 * Two of those are not merely unbounded input: they multiply inside a money engine, so a payload
 * whose parts are each *within* the documented caps overflowed `divRound`'s safe-integer range and
 * the API answered 500 INTERNAL. This file is what closed both gaps, and it stays as the guard on
 * surfaces the source gate still cannot see.
 */

const MONEY_CAP_PIASTRES = 10_000_000_000
const WEIGHT_CAP_G = 100_000_000
const WEIGHT_CAP_MILLI = WEIGHT_CAP_G * 1000
/** Each factor alone is inside §8.3; the product is 10^21, past 2^53. */
const CAP_X_CAP = { qty_milli: WEIGHT_CAP_MILLI, unit_cost_piastres: MONEY_CAP_PIASTRES }
/** `isIsoUtc` rejects a `.000Z` instant, so every timestamp here carries a non-zero millisecond. */
const AT = '2026-07-18T12:00:00.001Z'

describe('the caps PLAN §8.3 states also bind the write surfaces it never mentions', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  async function patchCycle(field: string, value: number): Promise<{ status: number; code?: string }> {
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { [field]: value },
      ifMatch: await readRev(farm, 'cycles', '4'),
      headers: { 'idempotency-key': `cap-${field}` },
    })
    return { status: res.status, code: errorCode(res) }
  }

  // A ceiling `int(min, max)` defaults to Number.MAX_SAFE_INTEGER (api/lib/crud.ts:38); a bare
  // `{ t: 'int', min }` is the same hole written by hand.
  for (const field of [
    'compost_qty_g',
    'compost_dry_weight_g',
    'spawn_qty_g',
    'casing_qty_g',
  ]) {
    it(`refuses a cycle ${field} above 100,000 kg`, async () => {
      // Guards `SETUP_FIELDS` in api/routes/cycles.ts, where these four now carry
      //   `max: WEIGHT_CAP_G`, and `PATCH_FIELDS` — which spreads that map — refuses the same value.
      //   The source gate in magnitudes.test.ts reads only `ResourceConfig.fields` and cannot see
      //   either: deleting one `max` here fails nothing there, so this is the only guard on the
      //   surface. Reverting the ceiling returns 200 and stores a weight 1000× past the ceiling.
      const res = await patchCycle(field, WEIGHT_CAP_G + 1)
      expect(res.status).toBe(400)
      expect(res.code).toBe('VALIDATION_FAILED')
    })
  }

  it('refuses a cycle initial investment above 10^10 piastres', async () => {
    // Guards the same map's money entry. It is the field the cycle cost base is built from, so an
    //   unbounded value here is not just a bad row — every P&L that divides by it inherits one.
    const res = await patchCycle('initial_investment_piastres', MONEY_CAP_PIASTRES + 1)
    expect(res.status).toBe(400)
    expect(res.code).toBe('VALIDATION_FAILED')
  })

  it('refuses an inventory receipt whose line value cannot be held in piastres', async () => {
    await addRow(farm, 'inventory_items', 'item-cap', {
      name: 'سماد',
      category: 'compost',
      base_unit: 'kg',
      pack_size_milli: null,
      safety_stock_qty: 0,
      default_unit_cost_piastres: 0,
      supplier_id: null,
      is_active: true,
    })
    const res = await farm.request('POST', '/inventory/receive', {
      body: { item_id: 'item-cap', ...CAP_X_CAP, occurred_at: AT },
      headers: { 'idempotency-key': 'receive-cap-x-cap' },
    })
    // Guards the `receiveSchema` refinement in api/routes/inventory.ts, which bounds
    // qty_milli × unit_cost_piastres against the §8.3 money cap through
    // `derivedValueExceedsMoneyCap` (api/lib/resources.ts) — compared in BigInt, because the product
    // crosses 2^53 while both factors are still in range, and `divRound` (api/lib/div-round.ts)
    // faults past that, which api/lib/http.ts reports as 500 INTERNAL. The demand here is only the
    // contract the error envelope already promises: an out-of-range number is a 4xx the caller can
    // read, never a server fault. Removing the refinement brings the 500 back.
    expect(res.status).toBeLessThan(500)
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(errorCode(res)).not.toBe('INTERNAL')
  })

  it('refuses an invoice line whose value cannot be held in piastres', async () => {
    await addWholesaleCustomer(farm)
    const res = await farm.request('POST', '/invoices', {
      body: {
        customer_id: '1',
        lines: [{ cycle_id: '4', grade: 'A', qty_milli: CAP_X_CAP.qty_milli, unit_price_piastres: CAP_X_CAP.unit_cost_piastres }],
        issued_at: AT,
      },
      headers: { 'idempotency-key': 'invoice-cap-x-cap' },
    })
    // Guards the same bound on the invoice path, applied in the resolve loop where the unit price is
    // known — client-supplied or read from the price list, both arrive here before `divRound` at
    // api/routes/sales.ts turns qty × price into a line total. `credit_limit_piastres: 0` skips the
    // credit guard, so nothing else between the client and that multiplication bounds it.
    expect(res.status).toBeLessThan(500)
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(errorCode(res)).not.toBe('INTERNAL')
  })
})
