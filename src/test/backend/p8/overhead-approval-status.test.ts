import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addRow, data, errorCode, startFarm, type Farm } from './farm-harness'

/**
 * One farm, one month, two queries over the same `expenses` rows.
 * `/reports/overhead-allocation` (api/routes/reports.ts:240-245) sums the pool with no
 * `status` filter; `/dashboard/kpis` (:325) filters `status == 'approved'`. PRD §5.2 and
 * INV-9 both say money the owner has not approved is not spent, so the approved-only figure
 * is the oracle and the two routes must agree.
 */

interface OverheadBody {
  pool_piastres: number
  unallocated_piastres: number
}
interface KpiBody {
  revenue_piastres: number
  expenses_piastres: number
  margin_piastres: number
}

const JULY = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.000Z' }

function overheadExpense(id: string, amount: number, status: string): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    allocated_from: 'farm_overhead',
    amount_piastres: amount,
    occurred_at: '2026-07-10T09:00:00.000Z',
    payment_method: 'cash',
    status,
    petty_cash_id: null,
    supplier_id: null,
    approved_by: status === 'approved' ? '1' : null,
    approved_at: status === 'approved' ? '2026-07-10T10:00:00.000Z' : null,
    note: null,
    receipt_url: null,
  }
}

describe('the overhead pool counts only approved expenses', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addRow(farm, 'expenses', 'e-approved', overheadExpense('e-approved', 100000, 'approved'))
    await addRow(farm, 'expenses', 'e-pending', overheadExpense('e-pending', 50000, 'pending'))
  })

  afterAll(async () => {
    await farm.close()
  })

  it('keeps a pending expense out of the dashboard total', async () => {
    const res = await farm.get(`/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`)
    expect(res.status).toBe(200)
    expect(data<KpiBody>(res).expenses_piastres).toBe(100000)
  })

  it('keeps a pending expense out of the allocation pool', async () => {
    const res = await farm.get('/reports/overhead-allocation?period=2026-07')
    expect(res.status).toBe(200)
    // Guards the fix at api/routes/reports.ts:241-246: the pool query carries
    //   `{ field: 'status', op: '==', value: 'approved' }`, so an unapproved expense never enters
    //   the split across chambers.
    expect(data<OverheadBody>(res).pool_piastres).toBe(100000)
  })

  it('reports one expense total for one farm and one month', async () => {
    const allocation = data<OverheadBody>(
      await farm.get('/reports/overhead-allocation?period=2026-07'),
    )
    const kpis = data<KpiBody>(await farm.get(`/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`))
    // Guards INV-9 on this rule: one definition of "this month's approved overhead" answers both
    //   the allocation pool and the dashboard KPI. Before the status filter they were two numbers
    //   on one farm.
    expect(allocation.pool_piastres).toBe(kpis.expenses_piastres)
  })

  it('rejects a malformed period rather than defaulting it', async () => {
    const res = await farm.get('/reports/overhead-allocation?period=2026-7')
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('PERIOD_INVALID')
  })
})
