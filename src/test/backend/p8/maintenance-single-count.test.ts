import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addCycle4Costs, addRow, data, startFarm, type Farm } from './farm-harness'

/**
 * The second half of P1-10, decided by the owner on 2026-11-03: a maintenance cost enters the cycle
 * P&L **once**. Before this, `api/lib/aggregate.ts` added `maintenance_logs.cost_piastres` *and*
 * approved `expenses` rows of type `maintenance`, so a workshop job the farmer both logged and paid
 * for was charged twice — PLAN §7.3 asked for that direct sum, PLAN §13.28 records the deviation.
 *
 * The ledger won because it is the only maintenance surface with an approval step (INV-9: money the
 * owner has not approved is not spent), the only one a screen writes (`src/screens/Expenses.tsx`),
 * and the one the dashboard window already sums, so the two surfaces now agree by construction.
 * `maintenance_logs` stays the maintenance *schedule* the PRD asks for (prd.md:223).
 *
 * Mutation note for the next reader: revert the fix and cases 1 and 2 go red at 30 000 and 140 000.
 */

const LOG_SOLO = 30000
const JOB_BOTH = 70000
const PENDING = 50000

interface PlBody {
  pools: Record<string, number>
  total_cost_piastres: number
  net_profit_piastres: number
}

/** The performance report answers the same two totals, but no pool breakdown. */
interface CostBody {
  total_cost_piastres: number
  net_profit_piastres: number
}

function maintenanceLog(id: string, costPiastres: number): Record<string, unknown> {
  return {
    asset_id: '1',
    performed_at: '2026-07-16T09:00:00.001Z',
    cost_piastres: costPiastres,
    type: 'corrective',
    cycle_id: '4',
    vendor: 'ورشة الصيانة',
    note: id,
  }
}

function maintenanceExpense(id: string, amountPiastres: number, status: string): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'maintenance',
    allocated_from: 'direct',
    amount_piastres: amountPiastres,
    occurred_at: '2026-07-16T09:00:00.001Z',
    payment_method: 'cash',
    status,
    petty_cash_id: null,
    supplier_id: null,
    approved_by: status === 'approved' ? '1' : null,
    approved_at: status === 'approved' ? '2026-07-16T10:00:00.001Z' : null,
    note: id,
    receipt_url: null,
  }
}

describe('a maintenance cost enters the P&L once', () => {
  let farm: Farm
  let before: PlBody
  let beforePerformance: CostBody

  beforeAll(async () => {
    farm = await startFarm()
    await addCycle4Costs(farm)
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status).toBe(200)
    before = data<PlBody>(res)
    const performance = await farm.get('/cycles/4/report/performance')
    expect(performance.status).toBe(200)
    beforePerformance = data<CostBody>(performance)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('starts from an empty maintenance pool, so every figure below is this file doing the adding', async () => {
    expect(before.pools['maintenance']).toBe(0)
  })

  it('treats a maintenance log on its own as the schedule, not as money', async () => {
    await addRow(farm, 'maintenance_logs', 'ml-solo', maintenanceLog('ml-solo', LOG_SOLO))
    const after = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    expect(after.pools['maintenance']).toBe(0)
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres)
    expect(after.net_profit_piastres).toBe(before.net_profit_piastres)
  })

  it('charges a job that is logged and paid once, not twice', async () => {
    await addRow(farm, 'expenses', 'mnt-paid', maintenanceExpense('mnt-paid', JOB_BOTH, 'approved'))
    await addRow(farm, 'maintenance_logs', 'ml-same-job', maintenanceLog('ml-same-job', JOB_BOTH))
    const after = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    expect(after.pools['maintenance']).toBe(JOB_BOTH)
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres + JOB_BOTH)
    expect(after.net_profit_piastres).toBe(before.net_profit_piastres - JOB_BOTH)
    expect(after.total_cost_piastres).toBe(
      Object.values(after.pools).reduce((sum, value) => sum + value, 0),
    )
  })

  it('still requires the approval, the same rule the dashboard window uses', async () => {
    await addRow(farm, 'expenses', 'mnt-pending', maintenanceExpense('mnt-pending', PENDING, 'pending'))
    const after = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    expect(after.pools['maintenance']).toBe(JOB_BOTH)
  })

  it('carries the one count into the performance report as well', async () => {
    const after = data<CostBody>(await farm.get('/cycles/4/report/performance'))
    expect(after.total_cost_piastres).toBe(beforePerformance.total_cost_piastres + JOB_BOTH)
    expect(after.net_profit_piastres).toBe(beforePerformance.net_profit_piastres - JOB_BOTH)
  })
})
