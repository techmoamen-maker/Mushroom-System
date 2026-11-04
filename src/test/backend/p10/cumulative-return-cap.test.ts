import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
 * The Convex twin of `src/test/backend/p8/cumulative-return-cap.test.ts` (P0-7), asserting the same
 * quantities and the same piastres.
 *
 * Oracle: PRD §12.3 «تسجيل المرتجعات وتحليل أسبابها» read together with PRD §15.4 INV-9 and
 * PLAN-backend.md:585 — `POST /transactions/:id/return` answers `RETURN_EXCEEDS_SOLD` 409
 * (`convex/lib/errors.ts:32`). The cap is *cumulative per source line*: `convex/sales_ops.ts:737` sums
 * the invoice's rows whose `line_no` is `<source id>:return` and refuses at
 * `convex/sales_ops.ts:746` when `Σ prior + qty > sold`, and a voided invoice stops being a sale to
 * return against (`convex/sales_ops.ts:733` → `INVOICE_VOID`). A cap that only looked at the one
 * request would let the same refund be written twice.
 *
 * The two halves of the money rule are `convex/lib/money.ts:5` `divRound` — half-up away from zero —
 * applied to the signed quantity, so the refund is exactly as roundable as the sale it cancels.
 *
 * What differs against the Express file, and nothing else:
 * 1. The customer and every invoice row arrive over the router (`POST /api/customers`,
 *    `POST /api/invoices`); the p8 `addRow`/`repo.create` back door does not exist here.
 * 2. The return rows are counted with `GET /api/transactions?invoice_id=…` instead of
 *    `session.repo.list(...)`, so the count is what a client can actually observe.
 * 3. `idempotency-key` headers are minted by the harness per `POST`, which is why the p8 `keySeq`
 *    counter is gone (`convex/lib/idempotency.ts:26`).
 * 4. Timestamps keep non-zero milliseconds for `convex/lib/validate.ts:8` `isIsoUtc`.
 */

const PRICE = 2000
/** Half of `1 000` qty_milli — two of these exhaust a line, a third piastre does not fit. */
const HALF = 500

interface SoldLine {
  id: string
}

interface InvoiceBody extends Record<string, unknown> {
  id: string
  lines: SoldLine[]
}

/** Books an invoice over the real path, so the returned line ids are the ones the route keys on. */
async function sell(
  farm: Farm,
  customerId: string,
  lines: Array<{ qty_milli: number; unit_price_piastres: number }>,
): Promise<{ invoiceId: string; lines: SoldLine[] }> {
  const res = await farm.post('/invoices', {
    customer_id: customerId,
    issued_at: '2026-07-18T12:00:00.001Z',
    lines: lines.map((line) => ({
      cycle_id: '4',
      grade: 'A',
      qty_milli: line.qty_milli,
      unit_price_piastres: line.unit_price_piastres,
    })),
  })
  if (res.status !== 201) {
    throw new Error(`invoice failed: ${describeResult(res)}`)
  }
  const body = data<InvoiceBody>(res)
  return { invoiceId: body.id, lines: body.lines }
}

function returnGoods(farm: Farm, lineId: string, qty_milli: number, reason = 'تعفن'): Promise<ApiResult> {
  return farm.post(`/transactions/${lineId}/return`, { qty_milli, return_reason: reason })
}

/**
 * The rows the route wrote for that invoice, read back the way the app reads them. `limit=200` is the
 * ceiling `convex/lib/db.ts:436` `parseLimit` accepts, and one invoice never carries more lines than
 * the 50 `POST /invoices` allows (`convex/sales_ops.ts:260`).
 */
async function returnRows(farm: Farm, invoiceId: string): Promise<Array<Record<string, unknown>>> {
  const page = await farm.get(`/transactions?invoice_id=${invoiceId}&limit=200`)
  expect(page.status, describeResult(page)).toBe(200)
  const rows = data<Array<Record<string, unknown>>>(page)
  return rows.filter((row) => row['is_return'] === true)
}

/**
 * The p8 fixture's cash-only customer, created through `POST /api/customers`.
 * `credit_limit_piastres: 0` means «cash only» (PLAN-backend.md:331) and the ceiling is skipped for a
 * zero limit on both backends (`convex/sales_ops.ts:343`, `api/routes/sales.ts:233`), so no return
 * below can be refused for a credit reason.
 */
async function addWholesaleCustomer(farm: Farm): Promise<string> {
  const created = await farm.post('/customers', {
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: null,
    credit_limit_piastres: 0,
    payment_terms_days: 30,
    is_active: true,
    notes: null,
  })
  if (created.status !== 201) {
    throw new Error(`customer create failed: ${describeResult(created)}`)
  }
  return String(data<Record<string, unknown>>(created)['id'])
}

/**
 * p8 voids with `readRev(farm, 'invoices', id)` straight out of the repo; here the rev is read back
 * over `GET /api/invoices/:id`, because `DELETE` demands it in `If-Match` (`convex/http.ts:381`).
 */
async function voidInvoice(farm: Farm, invoiceId: string): Promise<void> {
  const read = await farm.get(`/invoices/${invoiceId}`)
  expect(read.status, describeResult(read)).toBe(200)
  const rev = data<Record<string, unknown>>(read)['rev']
  expect(typeof rev).toBe('number')
  const voided = await farm.request('DELETE', `/invoices/${invoiceId}`, { ifMatch: Number(rev) })
  expect(voided.status, describeResult(voided)).toBe(204)
}

describe('returns are capped by the quantity the line sold', () => {
  let farm: Farm
  let customerId: string

  beforeAll(async () => {
    farm = await startConvexFarm()
    customerId = await addWholesaleCustomer(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses a third return once two half returns have used the whole line', async () => {
    const { invoiceId, lines } = await sell(farm, customerId, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const lineId = lines[0]?.id as string

    expect((await returnGoods(farm, lineId, HALF)).status).toBe(201)
    expect((await returnGoods(farm, lineId, HALF)).status).toBe(201)

    const third = await returnGoods(farm, lineId, 1)
    expect(third.status, describeResult(third)).toBe(409)
    expect(errorCode(third)).toBe('RETURN_EXCEEDS_SOLD')
    // The refusal reports the sum of BOTH earlier returns, not the size of the last one.
    expect(errorDetails(third)?.['returned_qty_milli']).toBe(1000)
    expect(errorDetails(third)?.['sold_qty_milli']).toBe(1000)
    expect(await returnRows(farm, invoiceId)).toHaveLength(2)
  })

  it('refuses one return larger than the line, before any earlier return exists', async () => {
    const { invoiceId, lines } = await sell(farm, customerId, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const lineId = lines[0]?.id as string

    const res = await returnGoods(farm, lineId, 1001)
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('RETURN_EXCEEDS_SOLD')
    expect(errorDetails(res)?.['sold_qty_milli']).toBe(1000)
    expect(await returnRows(farm, invoiceId)).toHaveLength(0)
  })

  it('takes the exact line quantity in one return and then refuses any more', async () => {
    const { invoiceId, lines } = await sell(farm, customerId, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const lineId = lines[0]?.id as string

    expect((await returnGoods(farm, lineId, 1000)).status).toBe(201)
    const again = await returnGoods(farm, lineId, 1)
    expect(again.status, describeResult(again)).toBe(409)
    expect(errorCode(again)).toBe('RETURN_EXCEEDS_SOLD')
    expect(await returnRows(farm, invoiceId)).toHaveLength(1)
  })

  it('caps each sold line on its own, not the invoice as a whole', async () => {
    const { invoiceId, lines } = await sell(farm, customerId, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const first = lines[0]?.id as string
    const second = lines[1]?.id as string

    expect((await returnGoods(farm, first, 1000)).status).toBe(201)
    // A sum taken over the invoice would read 1 000 already returned here and refuse.
    expect((await returnGoods(farm, second, 1000)).status).toBe(201)
    expect(await returnRows(farm, invoiceId)).toHaveLength(2)

    const overdrawnOnSecond = await returnGoods(farm, second, 1)
    expect(overdrawnOnSecond.status, describeResult(overdrawnOnSecond)).toBe(409)
    expect(errorDetails(overdrawnOnSecond)?.['returned_qty_milli']).toBe(1000)
  })

  it('refuses a return against an invoice the owner has voided', async () => {
    const { invoiceId, lines } = await sell(farm, customerId, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const lineId = lines[0]?.id as string
    await voidInvoice(farm, invoiceId)

    const res = await returnGoods(farm, lineId, 1)
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('INVOICE_VOID')
    expect(await returnRows(farm, invoiceId)).toHaveLength(0)
  })

  it('refuses a return of no quantity, and writes nothing', async () => {
    // The cap is a quantity rule, so a zero or negative quantity is a validation fault, not a refund:
    // `convex/sales_ops.ts:711` `positiveInt(body['qty_milli'])`.
    const { invoiceId, lines } = await sell(farm, customerId, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const lineId = lines[0]?.id as string

    const zero = await returnGoods(farm, lineId, 0)
    expect(zero.status, describeResult(zero)).toBe(400)
    expect(errorCode(zero)).toBe('VALIDATION_FAILED')

    const negative = await returnGoods(farm, lineId, -500)
    expect(negative.status, describeResult(negative)).toBe(400)
    expect(errorCode(negative)).toBe('VALIDATION_FAILED')

    expect(await returnRows(farm, invoiceId)).toHaveLength(0)
  })

  it('refuses to return a return', async () => {
    // A refund row is not a sale, so it cannot be refunded again — the same guard the Express route
    // carries (`api/routes/sales.ts:542`), and it is what stops the cumulative sum double-counting a
    // return as if it were sold quantity.
    const { invoiceId, lines } = await sell(farm, customerId, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const lineId = lines[0]?.id as string

    const refund = await returnGoods(farm, lineId, HALF)
    expect(refund.status, describeResult(refund)).toBe(201)
    const refundId = data<Record<string, unknown>>(refund)['id']
    expect(typeof refundId).toBe('string')

    const againstTheRefund = await returnGoods(farm, String(refundId), HALF)
    expect(againstTheRefund.status, describeResult(againstTheRefund)).toBe(409)
    expect(errorCode(againstTheRefund)).toBe('RETURN_EXCEEDS_SOLD')
    expect(errorDetails(againstTheRefund)?.['reason']).toBe('cannot return a return')

    expect(await returnRows(farm, invoiceId)).toHaveLength(1)
  })
})

describe('a refund is signed with the same half-up rule as the sale', () => {
  let farm: Farm
  let customerId: string

  beforeAll(async () => {
    farm = await startConvexFarm()
    customerId = await addWholesaleCustomer(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('rounds a half piastre away from zero, the way divRound rounds the sale up', async () => {
    // Sold: divRound(2 000 × 1 999, 1 000) = 3 998, exact.
    // Refunded: divRound(-1 500 × 1 999, 1 000) = -2 998,5 → -2 999. Truncation, `Math.round`
    // and half-to-even all answer -2 998, which would leave the cycle one piastre of revenue
    // the customer has already been credited for.
    const { lines } = await sell(farm, customerId, [
      { qty_milli: 2000, unit_price_piastres: 1999 },
    ])
    const lineId = lines[0]?.id as string

    const res = await returnGoods(farm, lineId, 1500)
    expect(res.status, describeResult(res)).toBe(201)
    expect(data<Record<string, unknown>>(res)['line_total_piastres']).toBe(-2999)

    const pl = data<{ sales_piastres: number }>(await farm.get('/cycles/4/report/pl'))
    expect(pl.sales_piastres).toBe(3998 - 2999)
  })
})
