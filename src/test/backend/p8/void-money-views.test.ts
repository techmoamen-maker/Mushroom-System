import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  addRow,
  addWholesaleCustomer,
  data,
  errorCode,
  errorDetails,
  readRev,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * P0-2 — a withdrawn invoice must stop being money in every view, not only the three the
 * existing suite already pins. `voidedInvoiceIds` (api/lib/aggregate.ts:77-88) is joined into the
 * per-cycle sums at `api/lib/aggregate.ts:114-122` and into the credit ceiling at
 * `api/routes/sales.ts:114-120`. Neither of those two views had a test that could fail:
 *   the cycle P&L's `by_grade[].revenue_piastres` (the grade table the owner reads to price the
 *   next flush), and
 *   the outstanding figure the credit guard compares to `credit_limit_piastres`.
 * Oracle: PRD §12/§14.3 and INV-9 — one source of truth for money; a void is a withdrawal, not a
 * discount.
 */

const LINE_VALUE = 2_000_000 // divRound(1 000 000 qty_milli × 2 000 piastres, 1 000)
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

let keySeq = 0

function invoiceBody(customerId: string) {
  keySeq += 1
  return {
    body: {
      customer_id: customerId,
      issued_at: '2026-07-18T12:00:00.001Z',
      lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
    },
    headers: { 'idempotency-key': `void-view-${String(keySeq)}` },
  }
}

/** Sells one grade-A line of `LINE_VALUE` over the real invoice path. */
async function sell(session: Farm, customerId: string): Promise<string> {
  const res = await session.request('POST', '/invoices', invoiceBody(customerId))
  if (res.status !== 201) {
    throw new Error(`invoice failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
  return data<{ id: string }>(res).id
}

async function voidInvoice(session: Farm, invoiceId: string): Promise<void> {
  const res = await session.request('DELETE', `/invoices/${invoiceId}`, {
    ifMatch: await readRev(session, 'invoices', invoiceId),
  })
  if (res.status !== 204) {
    throw new Error(`void failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
}

async function gradeRow(session: Farm, grade: string): Promise<GradeRow | undefined> {
  const body = data<PlView>(await session.get('/cycles/4/report/pl'))
  return body.by_grade.find((row) => row.grade === grade)
}

async function customerWithCreditLimit(session: Farm, id: string): Promise<void> {
  await addRow(session, 'customers', id, {
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: null,
    credit_limit_piastres: CREDIT_LIMIT,
    payment_terms_days: 30,
    is_active: true,
    notes: null,
  })
}

describe('the grade table of the cycle P&L', () => {
  const standing: { farm: Farm } = { farm: undefined as unknown as Farm }
  const withdrawn: { farm: Farm } = { farm: undefined as unknown as Farm }

  beforeAll(async () => {
    standing.farm = await startFarm()
    await addCycle4Costs(standing.farm)
    await addWholesaleCustomer(standing.farm)
    await sell(standing.farm, '1')

    withdrawn.farm = await startFarm()
    await addCycle4Costs(withdrawn.farm)
    await addWholesaleCustomer(withdrawn.farm)
    const invoiceId = await sell(withdrawn.farm, '1')
    await voidInvoice(withdrawn.farm, invoiceId)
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
})

describe('the credit ceiling a voided invoice freed', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addCycle4Costs(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('is spent by an unpaid invoice while that invoice stands', async () => {
    await customerWithCreditLimit(farm, 'c-standing')
    await sell(farm, 'c-standing')

    const res = await farm.request('POST', '/invoices', invoiceBody('c-standing'))
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CREDIT_LIMIT_EXCEEDED')
    expect(errorDetails(res)?.['outstanding_piastres']).toBe(LINE_VALUE)
  })

  it('opens again once the owner voids the invoice that spent it', async () => {
    await customerWithCreditLimit(farm, 'c-voided')
    const first = await sell(farm, 'c-voided')
    await voidInvoice(farm, first)

    const res = await farm.request('POST', '/invoices', invoiceBody('c-voided'))
    expect(res.status).toBe(201)
  })

  it('reports an outstanding figure that has stopped counting the voided invoice', async () => {
    await customerWithCreditLimit(farm, 'c-report')
    const withdrawn = await sell(farm, 'c-report')
    await voidInvoice(farm, withdrawn)

    const standing = await farm.request('POST', '/invoices', invoiceBody('c-report'))
    expect(standing.status).toBe(201)

    const res = await farm.request('POST', '/invoices', invoiceBody('c-report'))
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CREDIT_LIMIT_EXCEEDED')
    // One line stands and one is withdrawn: the figure must be 2 000 000, never 4 000 000.
    expect(errorDetails(res)?.['outstanding_piastres']).toBe(LINE_VALUE)
    expect(errorDetails(res)?.['credit_limit_piastres']).toBe(CREDIT_LIMIT)
  })
})
