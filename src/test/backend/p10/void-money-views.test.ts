import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * P0-2 on the Convex backend — the Convex twin of `src/test/backend/p8/void-money-views.test.ts`.
 * A withdrawn invoice must stop being money in *every* view, not only the totals the sibling suite
 * already pins. The two views this file exists for are the cycle P&L's `by_grade[].revenue_piastres`
 * (the grade table the owner reads to price the next flush) and the outstanding figure the credit
 * guard compares to `credit_limit_piastres`. Both join the void set:
 * `convex/lib/aggregate.ts:92-105` (grade table), `convex/sales_ops.ts:151-175` + `:343-351`
 * (customerOutstanding → CREDIT_LIMIT_EXCEEDED).
 *
 * Oracle: PRD §12/§14.3 and INV-9 — one source of truth for money; a void is a withdrawal, not a
 * discount (`plan /REVIEW-REPORT.md:74-78`).
 *
 * Hand-computed fixture figures: one line `= divRound(1 000 000 qty_milli × 2 000 piastres, 1 000) =
 * 2 000 000`; the credit ceiling is 2 500 000, so one unpaid line already blocks the next one and the
 * guard must report the outstanding as exactly 2 000 000 — never 0 (the void ignored) and never
 * 4 000 000 (the voided line still counted).
 *
 * Port deltas, each equal to or stronger than the Express case it replaces:
 * 1. Every row arrives over the API. `POST /api/customers` (`convex/lib/resources.ts:163-183`) and
 *    `POST /api/invoices` (`convex/special_routes.ts:437-446`) replace p8's `addRow`/`repo.create`
 *    back door, so the route validators are part of the test. The customer ids are the server's
 *    (`convex/lib/guards.ts:46` `allocateNumericId`), not the fixture's `c-standing`/`c-voided`/
 *    `c-report`; each case mints its own customer, so no case reads money a neighbour wrote — the same
 *    isolation the p8 chain got from three hand-picked ids.
 * 2. The harness mints one `idempotency-key` per `POST` (`convex/lib/idempotency.ts:26` is what demands
 *    it), so p8's `keySeq` counter and hand-written headers are gone. Repeating an identical body under
 *    a fresh key is what the credit cases need: the second attempt must reach the guard, not replay the
 *    first answer.
 * 3. `issued_at` carries `.001Z` (`convex/lib/validate.ts:8` `isIsoUtc`), and the void's `If-Match` rev
 *    is read through `GET /api/invoices/:id` instead of `farm.repo.get`.
 * 4. The refused sales assert `credit_limit_piastres` next to `outstanding_piastres`. p8 read only the
 *    outstanding in the first case (`p8/void-money-views.test.ts:144`); this backend returns both in the
 *    same details object (`convex/sales_ops.ts:346-349`, ported from `api/routes/sales.ts:114-120`), so
 *    the port pins the whole guard input instead of half of it.
 *
 * One case beyond the p8 five: a void must withdraw one invoice, not the customer's whole ledger — the
 * over-broad join is the same class of defect and only a second sale can show it.
 */

const LINE_VALUE = 2_000_000 // divRound(1 000 000 × 2 000, 1 000)
const GRADE_A_NET_WEIGHT_G = 1_234_567 // the harvest `addCycle4Costs` books on cycle 4
const CREDIT_LIMIT = 2_500_000

interface GradeRow {
  grade: string
  net_weight_g: number
  revenue_piastres: number
}

interface PlView {
  sales_piastres: number
  by_grade: GradeRow[]
}

interface Row extends Record<string, unknown> {
  id: string
}

interface InvoiceRow extends Row {
  status: string
  rev: number
}

function invoiceBody(customerId: string): Record<string, unknown> {
  return {
    customer_id: customerId,
    issued_at: '2026-07-18T12:00:00.001Z',
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  }
}

/** Sells one grade-A line of `LINE_VALUE` over the real invoice path. */
async function sell(farm: Farm, customerId: string): Promise<string> {
  const res = await farm.post('/invoices', invoiceBody(customerId))
  expect(res.status, describeResult(res)).toBe(201)
  return data<InvoiceRow>(res).id
}

async function voidInvoice(farm: Farm, invoiceId: string): Promise<void> {
  const read = await farm.get(`/invoices/${invoiceId}`)
  expect(read.status, describeResult(read)).toBe(200)
  const res = await farm.request('DELETE', `/invoices/${invoiceId}`, {
    ifMatch: data<InvoiceRow>(read).rev,
  })
  expect(res.status, describeResult(res)).toBe(204)
}

async function plView(farm: Farm): Promise<PlView> {
  const res = await farm.get('/cycles/4/report/pl')
  expect(res.status, describeResult(res)).toBe(200)
  return data<PlView>(res)
}

async function gradeRow(farm: Farm, grade: string): Promise<GradeRow | undefined> {
  return (await plView(farm)).by_grade.find((row) => row.grade === grade)
}

/**
 * The p8 `addWholesaleCustomer` fixture (`p8/farm-harness.ts:188-198`), written through the router.
 * `credit_limit_piastres: 0` means no ceiling — `convex/sales_ops.ts:343` only guards a positive one.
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

describe('the grade table of the cycle P&L', () => {
  const standing: { farm: Farm } = { farm: undefined as unknown as Farm }
  const withdrawn: { farm: Farm } = { farm: undefined as unknown as Farm }
  let withdrawnInvoiceId = ''
  let withdrawnCustomerId = ''

  beforeAll(async () => {
    standing.farm = await startConvexFarm()
    await addCycle4Costs(standing.farm)
    await sell(standing.farm, await addCustomer(standing.farm, 0))

    withdrawn.farm = await startConvexFarm()
    await addCycle4Costs(withdrawn.farm)
    withdrawnCustomerId = await addCustomer(withdrawn.farm, 0)
    withdrawnInvoiceId = await sell(withdrawn.farm, withdrawnCustomerId)
    await voidInvoice(withdrawn.farm, withdrawnInvoiceId)
  })

  afterAll(async () => {
    await standing.farm.close()
    await withdrawn.farm.close()
  })

  it('counts the sold line under its grade while the invoice stands', async () => {
    const row = await gradeRow(standing.farm, 'A')
    expect(row?.revenue_piastres).toBe(LINE_VALUE)
    expect(row?.net_weight_g).toBe(GRADE_A_NET_WEIGHT_G)
  })

  it('zeroes the grade revenue of a withdrawn invoice and keeps its harvest weight', async () => {
    const row = await gradeRow(withdrawn.farm, 'A')
    expect(row?.revenue_piastres).toBe(0)
    // The void withdraws money, not the harvest: weight feeds cost/kg and must survive.
    expect(row?.net_weight_g).toBe(GRADE_A_NET_WEIGHT_G)
  })

  it('withdraws only the one invoice: a later sale is still money under its grade', async () => {
    // The over-broad join is the same defect class — excluding a whole customer's or cycle's revenue
    // because one invoice was cancelled. One voided line and one standing line must read 2 000 000,
    // never 0 and never 4 000 000.
    const second = await sell(withdrawn.farm, withdrawnCustomerId)
    expect(second).not.toBe(withdrawnInvoiceId)

    const row = await gradeRow(withdrawn.farm, 'A')
    expect(row?.revenue_piastres).toBe(LINE_VALUE)
    const body = await plView(withdrawn.farm)
    expect(body.sales_piastres).toBe(LINE_VALUE)
  })
})

describe('the credit ceiling a voided invoice freed', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('is spent by an unpaid invoice while that invoice stands', async () => {
    const customerId = await addCustomer(farm, CREDIT_LIMIT)
    await sell(farm, customerId)

    const res = await farm.post('/invoices', invoiceBody(customerId))
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('CREDIT_LIMIT_EXCEEDED')
    expect(errorDetails(res)?.['outstanding_piastres']).toBe(LINE_VALUE)
    expect(errorDetails(res)?.['credit_limit_piastres']).toBe(CREDIT_LIMIT)
  })

  it('opens again once the owner voids the invoice that spent it', async () => {
    const customerId = await addCustomer(farm, CREDIT_LIMIT)
    const first = await sell(farm, customerId)
    await voidInvoice(farm, first)

    const res = await farm.post('/invoices', invoiceBody(customerId))
    expect(res.status, describeResult(res)).toBe(201)
    expect(data<InvoiceRow>(res).status).toBe('issued')
  })

  it('reports an outstanding figure that has stopped counting the voided invoice', async () => {
    const customerId = await addCustomer(farm, CREDIT_LIMIT)
    const withdrawnId = await sell(farm, customerId)
    await voidInvoice(farm, withdrawnId)

    const standingInvoice = await farm.post('/invoices', invoiceBody(customerId))
    expect(standingInvoice.status, describeResult(standingInvoice)).toBe(201)

    const res = await farm.post('/invoices', invoiceBody(customerId))
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('CREDIT_LIMIT_EXCEEDED')
    // One line stands and one is withdrawn: the figure must be 2 000 000, never 4 000 000.
    expect(errorDetails(res)?.['outstanding_piastres']).toBe(LINE_VALUE)
    expect(errorDetails(res)?.['credit_limit_piastres']).toBe(CREDIT_LIMIT)
  })
})
