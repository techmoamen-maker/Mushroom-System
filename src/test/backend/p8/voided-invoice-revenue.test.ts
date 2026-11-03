import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  addRow,
  addWholesaleCustomer,
  data,
  readRev,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * `DELETE /invoices/:id` (api/routes/sales.ts:373) flips the invoice to `status: 'void'` and
 * touches nothing in `transactions`. Every revenue read path (`api/lib/aggregate.ts:87-95`,
 * `api/routes/reports.ts:316-346`, `api/routes/sales.ts:84-96`) sums the transaction rows and
 * never joins the invoice status, so a deliberate void leaves the owner's P&L untouched.
 * Oracle: a voided sale is not revenue (INV-9: one source of truth for money).
 */

interface PlBody {
  sales_piastres: number
  total_cost_piastres: number
  net_profit_piastres: number
  operating_days: number
}
interface KpiBody {
  revenue_piastres: number
  margin_piastres: number
}

const MATERIALS = 400000
const LINE_VALUE = 2000000 // divRound(1 000 000 × 2 000, 1 000)

async function seededFarmWithSale(): Promise<Farm> {
  const farm = await startFarm()
  await addCycle4Costs(farm)
  await addWholesaleCustomer(farm)
  await addRow(farm, 'invoices', 'inv1', {
    customer_id: '1',
    issued_at: '2026-07-18T09:00:00.000Z',
    due_date: '2026-08-18',
    payment_terms_days: 30,
    dispatch_note_no: null,
    notes: null,
    status: 'issued',
  })
  await addRow(farm, 'transactions', 't1', {
    invoice_id: 'inv1',
    customer_id: '1',
    cycle_id: '4',
    grade: 'A',
    qty_milli: 1000000,
    unit_price_piastres: 2000,
    is_return: false,
    return_reason: null,
    waste_category: null,
  })
  return farm
}

async function voidInvoice1(farm: Farm): Promise<void> {
  const rev = await readRev(farm, 'invoices', 'inv1')
  const res = await farm.request('DELETE', '/invoices/inv1', { ifMatch: rev })
  if (res.status !== 204) {
    throw new Error(`void failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
}

describe('a booked sale is revenue', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await seededFarmWithSale()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('counts the invoice line in the cycle P&L', async () => {
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status).toBe(200)
    const body = data<PlBody>(res)
    expect(body.sales_piastres).toBe(LINE_VALUE)
    expect(body.total_cost_piastres).toBe(MATERIALS)
    expect(body.net_profit_piastres).toBe(LINE_VALUE - MATERIALS)
  })

  it('marks the invoice void when the owner withdraws it', async () => {
    await voidInvoice1(farm)
    const rev = await readRev(farm, 'invoices', 'inv1')
    const doc = await farm.repo.get('invoices', 'inv1')
    expect(doc?.['status']).toBe('void')
    expect(rev).toBeGreaterThan(1)
  })
})

describe('a voided invoice is not revenue', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await seededFarmWithSale()
    await voidInvoice1(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('drops the withdrawn line from the cycle P&L', async () => {
    const body = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    // Guards the fix at api/lib/aggregate.ts:77-118: `voidedInvoiceIds` reads the invoice status and
    //   the cycle totals skip every line of a voided invoice, so a cancelled sale leaves no
    //   revenue behind.
    expect(body.sales_piastres).toBe(0)
  })

  it('moves net profit down by the full withdrawn line value', async () => {
    const body = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    // Guards the same join on the profit side: a cancelled sale cannot keep paying for itself, so
    //   the cycle shows 0 − 400 000 = −400 000.
    expect(body.net_profit_piastres).toBe(-MATERIALS)
  })

  it('drops the withdrawn line from the dashboard revenue', async () => {
    const body = data<KpiBody>(
      await farm.get('/dashboard/kpis?from=2026-07-01T00:00:00.000Z&to=2026-07-31T23:59:59.000Z'),
    )
    // Guards the farm-wide surface too: api/routes/reports.ts reads the same void set, so the
    //   period revenue agrees with the cycle it is made of.
    expect(body.revenue_piastres).toBe(0)
  })

  it('refuses to void the same invoice twice', async () => {
    const rev = await readRev(farm, 'invoices', 'inv1')
    const res = await farm.request('DELETE', '/invoices/inv1', { ifMatch: rev })
    expect(res.status).toBe(400)
  })
})
