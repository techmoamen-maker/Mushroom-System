import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/credit-limit.test.ts`, and it asserts the same piastres for
 * the same reasons (P2-3: the ceiling used to compare *lifetime signed sales* to the limit, so a
 * customer who had already paid in full stayed blocked forever).
 *
 * Oracle: PRD §12.1 «لكل عميل: حد الائتمان وفترة السداد» and PLAN-backend.md:583 — `POST /invoices`
 * answers `CREDIT_LIMIT_EXCEEDED` 409. PLAN-backend.md:331 records the field as entered
 * (`credit_limit_piastres`) with `outstanding_piastres` derived, and the derived figure the guard must
 * use is «invoiced, non-void signed lines less cash received» — the same `outstanding` the payment
 * route computes (`convex/sales_ops.ts:151` `customerOutstanding`, `:343` the guard,
 * `:345` `outstanding + total > creditLimit` so the ceiling itself is buyable).
 *
 * What changed against the Express file, and nothing else:
 * 1. The customer arrives over `POST /api/customers` instead of `repo.create`, so `convex` assigns the
 *    id (`convex/lib/guards.ts:46` `allocateNumericId` reads `meta/counters`, which
 *    `convex/seed.ts:221` seeds without a `customers` key → the first customer is `'1'`, the same id
 *    the Express fixture hard-writes). Every case therefore mints its own customer and owns its own
 *    outstanding figure — no state is carried between tests the way the p8 chain carried it.
 * 2. The p8 `sequence` counter and hand-written `idempotency-key` headers are gone: this harness mints
 *    one key per `POST` (`convex/lib/idempotency.ts:26` is what demands it).
 * 3. Timestamps carry non-zero milliseconds, because `convex/lib/validate.ts:8` `isIsoUtc` rejects an
 *    instant written `.000Z` — the Express repo double never looks at it.
 */

const LINE_VALUE = 2_000_000 // divRound(1 000 000 × 2 000, 1 000)
const CREDIT_LIMIT = 2_500_000

interface Row extends Record<string, unknown> {
  id: string
}

interface InvoiceRow extends Row {
  status: string
  rev: number
}

interface PaymentRow extends Row {
  invoice: {
    total_piastres: number
    paid_piastres: number
    outstanding_piastres: number
    status: string
  }
}

function invoiceBody(customerId: string, notes: string): Record<string, unknown> {
  return {
    customer_id: customerId,
    issued_at: '2026-07-18T12:00:00.001Z',
    notes,
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  }
}

/**
 * The p8 fixture's wholesale customer, written through the router. `phone`/`notes` are
 * `textOrNull` (`convex/lib/resources.ts:174`) so the JSON `null` is a legal value here — unlike the
 * `optionalStr` legs the harness comments about — and `outstanding_piastres` /
 * `credit_available_piastres` are declared derived (`src/lib/data/schema/index.ts:64`), so sending
 * them would answer FIELD_DERIVED. They are omitted, not nulled.
 */
async function addCustomer(farm: Farm, creditLimitPiastres: number): Promise<string> {
  const created = await farm.post('/customers', {
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: null,
    credit_limit_piastres: creditLimitPiastres,
    payment_terms_days: 30,
    is_active: true,
    notes: null,
  })
  expect(created.status, describeResult(created)).toBe(201)
  return data<Row>(created).id
}

async function sell(farm: Farm, customerId: string, notes: string) {
  return farm.post('/invoices', invoiceBody(customerId, notes))
}

async function payInFull(
  farm: Farm,
  invoiceId: string,
  amountPiastres: number,
): Promise<ApiResult> {
  return farm.post(`/invoices/${invoiceId}/payments`, {
    amount_piastres: amountPiastres,
    method: 'cash',
    occurred_at: '2026-07-18T13:00:00.001Z',
  })
}

/** `DELETE /api/invoices/:id` demands the current rev in `If-Match` (`convex/http.ts:381`). */
async function voidInvoice(farm: Farm, invoiceId: string): Promise<void> {
  const read = await farm.get(`/invoices/${invoiceId}`)
  expect(read.status, describeResult(read)).toBe(200)
  const rev = data<InvoiceRow>(read).rev
  expect(typeof rev).toBe('number')
  const voided = await farm.request('DELETE', `/invoices/${invoiceId}`, { ifMatch: rev })
  expect(voided.status, describeResult(voided)).toBe(204)
}

describe('the credit ceiling counts what the customer still owes', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    // The same cost base the Express file builds in `beforeAll` (`p8/credit-limit.test.ts:38`). The
    // ceiling does not read it, so no assertion below depends on it; it is here so both suites seed
    // one farm the same way.
    await addCycle4Costs(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('accepts the first invoice and refuses the next one at the ceiling', async () => {
    const customerId = await addCustomer(farm, CREDIT_LIMIT)

    const first = await sell(farm, customerId, 'first')
    expect(first.status, describeResult(first)).toBe(201)

    const second = await sell(farm, customerId, 'second')
    expect(second.status, describeResult(second)).toBe(409)
    expect(errorCode(second)).toBe('CREDIT_LIMIT_EXCEEDED')
    // The refusal reports what is still owed — the unpaid first invoice — not the lifetime total.
    expect(errorDetails(second)?.['outstanding_piastres']).toBe(LINE_VALUE)
    expect(errorDetails(second)?.['credit_limit_piastres']).toBe(CREDIT_LIMIT)
  })

  it('lets the customer buy again once the first invoice is paid in full', async () => {
    const customerId = await addCustomer(farm, CREDIT_LIMIT)

    const first = await sell(farm, customerId, 'first')
    expect(first.status, describeResult(first)).toBe(201)
    const firstId = data<InvoiceRow>(first).id

    const paid = await payInFull(farm, firstId, LINE_VALUE)
    expect(paid.status, describeResult(paid)).toBe(201)
    const payment = data<PaymentRow>(paid)
    expect(payment.invoice['outstanding_piastres']).toBe(0)
    expect(payment.invoice['status']).toBe('paid')

    // Lifetime signed sales are now 2 × LINE_VALUE = 4 000 000, over the 2 500 000 ceiling. The old
    // guard read that figure and kept the customer blocked; the outstanding is 0, so the sale goes in.
    const second = await sell(farm, customerId, 'second after payment')
    expect(second.status, describeResult(second)).toBe(201)
    expect(data<InvoiceRow>(second).status).toBe('issued')
  })

  it('blocks the third invoice while the second is still unpaid', async () => {
    const customerId = await addCustomer(farm, CREDIT_LIMIT)

    const first = await sell(farm, customerId, 'first')
    expect(first.status, describeResult(first)).toBe(201)
    const paid = await payInFull(farm, data<InvoiceRow>(first).id, LINE_VALUE)
    expect(paid.status, describeResult(paid)).toBe(201)

    const second = await sell(farm, customerId, 'second')
    expect(second.status, describeResult(second)).toBe(201)

    const third = await sell(farm, customerId, 'third')
    expect(third.status, describeResult(third)).toBe(409)
    expect(errorCode(third)).toBe('CREDIT_LIMIT_EXCEEDED')
    // Only the unpaid second invoice is owed; the paid first one contributes nothing.
    expect(errorDetails(third)?.['outstanding_piastres']).toBe(LINE_VALUE)
  })

  it('sells up to the ceiling exactly, and refuses only past it', async () => {
    // The rule is `outstanding + total > limit` (`convex/sales_ops.ts:345`), so the ceiling itself is
    // buyable. With the limit at two lines, the second one lands on the ceiling and the third is the
    // first one that overshoots.
    const customerId = await addCustomer(farm, 2 * LINE_VALUE)

    const first = await sell(farm, customerId, 'onto the ceiling')
    expect(first.status, describeResult(first)).toBe(201)

    const second = await sell(farm, customerId, 'exactly the ceiling')
    expect(second.status, describeResult(second)).toBe(201)

    const third = await sell(farm, customerId, 'one line past the ceiling')
    expect(third.status, describeResult(third)).toBe(409)
    expect(errorCode(third)).toBe('CREDIT_LIMIT_EXCEEDED')
    expect(errorDetails(third)?.['outstanding_piastres']).toBe(2 * LINE_VALUE)
    expect(errorDetails(third)?.['credit_limit_piastres']).toBe(2 * LINE_VALUE)
  })

  it('frees the ceiling when the unpaid invoice is voided', async () => {
    // A voided invoice is no longer something the customer owes (PLAN-backend.md:340 `status: void`,
    // and `customerOutstanding` skips it at `convex/sales_ops.ts:159`).
    const customerId = await addCustomer(farm, CREDIT_LIMIT)

    const first = await sell(farm, customerId, 'first')
    expect(first.status, describeResult(first)).toBe(201)

    const blocked = await sell(farm, customerId, 'blocked while the first stands')
    expect(blocked.status, describeResult(blocked)).toBe(409)
    expect(errorCode(blocked)).toBe('CREDIT_LIMIT_EXCEEDED')

    await voidInvoice(farm, data<InvoiceRow>(first).id)

    const afterVoid = await sell(farm, customerId, 'after the void')
    expect(afterVoid.status, describeResult(afterVoid)).toBe(201)
  })
})
