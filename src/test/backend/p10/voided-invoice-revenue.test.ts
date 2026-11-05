import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  data,
  describeResult,
  errorCode,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/voided-invoice-revenue.test.ts` (P0-2). `DELETE
 * /api/invoices/:id` flips the header to `void` and touches nothing else
 * (`convex/sales_ops.ts:565-570`, the port of `api/routes/sales.ts:420`), so every revenue read has to
 * join the invoice status itself: `convex/lib/aggregate.ts:92-97` for the cycle P&L and its grade
 * table, `convex/reports_ops.ts:420-426` for the dashboard window.
 *
 * Oracle: PRD §12/§14.3 and INV-9 — «VOID does not reduce `sales_piastres` or `net_profit_piastres`»
 * was the finding (`plan /REVIEW-REPORT.md:74-78`); a deliberate withdrawal is not a discount and the
 * owner's P&L must show it.
 *
 * Hand-computed fixture arithmetic, from `convex/seed.ts` plus the rows below and nothing else:
 * - materials `= divRound(4 000 milli × 100 000 piastres, 1 000) = 400 000` — the one issue
 *   `addCycle4Costs` books (its receive leg is a `receive` movement, which the materials pool skips).
 * - rent, utilities, depreciation, labour, maintenance and other are all 0 here:
 *   `convex/seed.ts:70-71` gives greenhouse 1 `rent_amount_piastres: null`, and the seed writes no
 *   `assets`, `employees`, `utility_readings`, `labour_entries` or `expenses` rows. So
 *   `total_cost_piastres` is the materials pool alone — the same 400 000 the Express file asserts.
 * - one grade-A line `= divRound(1 000 000 × 2 000, 1 000) = 2 000 000`.
 * - Standing: sales 2 000 000, cost 400 000, profit 1 600 000. Withdrawn: 0, 400 000, −400 000.
 *
 * Port deltas, each equal to or stronger than the Express case it replaces:
 * 1. The invoice and its line arrive over `POST /api/invoices` (`convex/special_routes.ts:437-446`)
 *    instead of `repo.create`. The route writes `status: 'issued'` and one `transactions` row carrying
 *    the body's own `qty_milli` and `unit_price_piastres` (`convex/sales_ops.ts:380-423`), so the
 *    asserted 2 000 000 comes from the same two numbers the p8 fixture hand-wrote, only validated on
 *    the way in. The client no longer sends `status` at all: `convex/sales_ops.ts:386` decides it.
 * 2. The dashboard window is anchored to this run's clock, and the figure *before* the void is read and
 *    asserted as well. p8 could name July 2026 because its repo clock is frozen to
 *    `FROZEN_NOW = 2026-07-18T08:00:00.000Z` (`src/test/backend/p8/farm-harness.ts:15,76,88`, stamped by
 *    `api/lib/repo/memory.ts:93` and `:314-319`), which puts the line's `created_at` inside that window.
 *    This backend filters the same collection on `created_at` (`convex/reports_ops.ts:406-409`) and
 *    stamps it with the real wall clock (`convex/sales_ops.ts:367`), so July is a window the row was
 *    never in — the harness header, rule 1. Asserting 2 000 000 in and 0 out is the same rule, and it
 *    is strictly stronger than p8's lone post-void 0, which would also pass on a window that never saw
 *    the line. The cycle P&L gets the same before/after treatment for the same reason.
 * 3. `rev` after the void is asserted as exactly 2 (p8: `toBeGreaterThan(1)`), and the voided status is
 *    read through `GET /api/invoices/:id` (`convex/data.ts:95-120`) instead of `farm.repo.get`.
 * 4. The double void asserts the error code next to the 400 (p8: `p8/voided-invoice-revenue.test.ts:137`
 *    reads the status alone): `convex/sales_ops.ts:556-558` and `api/routes/sales.ts:417-419` both
 *    answer VALIDATION_FAILED `already void`.
 * 5. Timestamps in bodies carry non-zero milliseconds, because `convex/lib/validate.ts:8` `isIsoUtc`
 *    refuses an instant written `.000Z` — the Express repo double never looks at it.
 *
 * Two cases beyond the p8 six, both on this same rule: the withdrawn invoice is still a document with
 * its lines (`PLAN-backend.md:810` «Issued invoice header — only `status` advances (payment/void);
 * lines frozen»), and no cash may be paid into it (`convex/sales_ops.ts:621-623`, the port of
 * `api/routes/sales.ts:455`).
 */

const MATERIALS = 400_000
const LINE_VALUE = 2_000_000 // divRound(1 000 000 qty_milli × 2 000 piastres, 1 000)

interface PlBody {
  sales_piastres: number
  pools: Record<string, number>
  total_cost_piastres: number
  net_profit_piastres: number
}

interface KpiBody {
  revenue_piastres: number
  expenses_piastres: number
  margin_piastres: number
}

interface Row extends Record<string, unknown> {
  id: string
}

interface InvoiceRow extends Row {
  status: string
  rev: number
  deleted_at: string | null
}

interface Window {
  from: string
  to: string
}

/**
 * A window wide enough to contain the `created_at` this run's writes will be stamped with: an hour of
 * slack before the anchor and a day after it, which is inside the 31-day ceiling
 * (`convex/reports_ops.ts:402-404`). See port delta 2.
 */
function liveWindow(): Window {
  const anchor = Date.now()
  return {
    from: new Date(anchor - 3_600_000).toISOString(),
    to: new Date(anchor + 24 * 3_600_000).toISOString(),
  }
}

function windowPath(window: Window): string {
  return `/dashboard/kpis?from=${window.from}&to=${window.to}`
}

async function pl(farm: Farm): Promise<PlBody> {
  const res = await farm.get('/cycles/4/report/pl')
  expect(res.status, describeResult(res)).toBe(200)
  return data<PlBody>(res)
}

async function kpis(farm: Farm, window: Window): Promise<KpiBody> {
  const res = await farm.get(windowPath(window))
  expect(res.status, describeResult(res)).toBe(200)
  return data<KpiBody>(res)
}

/** The p8 fixture's wholesale customer, written through the router: no ceiling, 30-day terms. */
async function wholesaleCustomer(farm: Farm): Promise<string> {
  const created = await farm.post('/customers', {
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: null,
    credit_limit_piastres: 0,
    payment_terms_days: 30,
    is_active: true,
    notes: null,
  })
  expect(created.status, describeResult(created)).toBe(201)
  return data<Row>(created).id
}

/** Sells the p8 fixture's single grade-A line over the real invoice path. */
async function sellOneGradeALine(farm: Farm, customerId: string): Promise<string> {
  const res = await farm.post('/invoices', {
    customer_id: customerId,
    issued_at: '2026-07-18T09:00:00.001Z',
    due_date: '2026-08-18',
    payment_terms_days: 30,
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  })
  expect(res.status, describeResult(res)).toBe(201)
  return data<InvoiceRow>(res).id
}

/** `DELETE /api/invoices/:id` demands the current rev in `If-Match` (`convex/special_routes.ts:677-690`). */
async function voidInvoice(farm: Farm, invoiceId: string): Promise<ApiResult> {
  const read = await farm.get(`/invoices/${invoiceId}`)
  expect(read.status, describeResult(read)).toBe(200)
  return farm.request('DELETE', `/invoices/${invoiceId}`, { ifMatch: data<InvoiceRow>(read).rev })
}

async function rowsOf(farm: Farm, path: string): Promise<Array<Record<string, unknown>>> {
  const res = await farm.get(`${path}&limit=200`)
  expect(res.status, describeResult(res)).toBe(200)
  return data<Array<Record<string, unknown>>>(res)
}

describe('a booked sale is revenue', () => {
  let farm: Farm
  let invoiceId = ''

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
    invoiceId = await sellOneGradeALine(farm, await wholesaleCustomer(farm))
  })

  afterAll(async () => {
    await farm.close()
  })

  it('counts the invoice line in the cycle P&L', async () => {
    const body = await pl(farm)
    expect(body.sales_piastres).toBe(LINE_VALUE)
    expect(body.pools['materials']).toBe(MATERIALS)
    expect(body.total_cost_piastres).toBe(MATERIALS)
    expect(body.net_profit_piastres).toBe(LINE_VALUE - MATERIALS)
  })

  it('marks the invoice void when the owner withdraws it', async () => {
    const res = await voidInvoice(farm, invoiceId)
    expect(res.status, describeResult(res)).toBe(204)
    const row = data<InvoiceRow>(await farm.get(`/invoices/${invoiceId}`))
    expect(row['status']).toBe('void')
    expect(row['rev']).toBe(2)
    // The withdrawal is a status advance, not a deletion: the document is still there to be read.
    expect(row['deleted_at']).toBeNull()
  })
})

describe('a voided invoice is not revenue', () => {
  let farm: Farm
  let invoiceId = ''
  let before: PlBody
  let revenueBeforeVoid = 0
  const window = liveWindow()

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
    invoiceId = await sellOneGradeALine(farm, await wholesaleCustomer(farm))
    before = await pl(farm)
    revenueBeforeVoid = (await kpis(farm, window)).revenue_piastres
    const res = await voidInvoice(farm, invoiceId)
    expect(res.status, describeResult(res)).toBe(204)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('drops the withdrawn line from the cycle P&L', async () => {
    // Not vacuous: the same read one moment earlier counted the line.
    expect(before.sales_piastres, 'the line before the void').toBe(LINE_VALUE)
    const after = await pl(farm)
    expect(after.sales_piastres).toBe(0)
  })

  it('moves net profit down by the full withdrawn line value', async () => {
    const after = await pl(farm)
    // A cancelled sale cannot keep paying for itself: 0 − 400 000.
    expect(after.net_profit_piastres).toBe(0 - MATERIALS)
    expect(after.net_profit_piastres).toBe(before.net_profit_piastres - LINE_VALUE)
    // And it withdraws money, not cost: the materials pool is untouched by the void.
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres)
    expect(after.total_cost_piastres).toBe(MATERIALS)
  })

  it('drops the withdrawn line from the dashboard revenue', async () => {
    // The farm-wide surface reads the same void set, so it must agree with the cycle it is made of.
    expect(revenueBeforeVoid, 'the window before the void').toBe(LINE_VALUE)
    const kpi = await kpis(farm, window)
    expect(kpi.revenue_piastres).toBe(0)
    expect(kpi.expenses_piastres).toBe(0)
    expect(kpi.margin_piastres).toBe(0)
  })

  it('refuses to void the same invoice twice', async () => {
    const res = await voidInvoice(farm, invoiceId)
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    // The refusal changed nothing: the line is still withdrawn once.
    expect((await pl(farm)).sales_piastres).toBe(0)
    expect((await kpis(farm, window)).revenue_piastres).toBe(0)
  })

  it('keeps the withdrawn document and its frozen line', async () => {
    // The money leaves the reports through the join on `invoices.status`, not through a deleted row:
    // an invoice header that is issued only advances its status, and its lines are frozen
    // (`PLAN-backend.md:810`). If the line were gone, the owner could no longer audit the withdrawal.
    const lines = await rowsOf(farm, `/transactions?invoice_id=${invoiceId}`)
    expect(lines, `lines of invoice ${invoiceId}: ${JSON.stringify(lines)}`).toHaveLength(1)
    const line = lines[0]
    expect(line?.['invoice_id']).toBe(invoiceId)
    expect(line?.['qty_milli']).toBe(1_000_000)
    expect(line?.['unit_price_piastres']).toBe(2000)
    expect(line?.['is_return']).toBe(false)
  })

  it('refuses a payment against the withdrawn invoice', async () => {
    const res = await farm.post(`/invoices/${invoiceId}/payments`, {
      amount_piastres: LINE_VALUE,
      method: 'cash',
      occurred_at: '2026-07-18T13:00:00.001Z',
    })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('INVOICE_VOID')
    // Nothing was written, so nothing can come back as cash: no payment row, no revenue.
    expect(await rowsOf(farm, `/payments?invoice_id=${invoiceId}`)).toHaveLength(0)
    expect((await kpis(farm, window)).revenue_piastres).toBe(0)
  })
})
