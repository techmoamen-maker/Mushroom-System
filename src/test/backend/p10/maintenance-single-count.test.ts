import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  data,
  describeResult,
  maintenanceExpense,
  maintenanceLog,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/maintenance-single-count.test.ts`, and it asserts the same
 * numbers for the same reasons (fix #1: `convex/lib/aggregate.ts:124`).
 *
 * A maintenance cost must enter the cycle P&L **once**. The old Convex aggregate summed approved
 * `expenses` rows of type `maintenance` *and* `maintenance_logs.cost_piastres`, so a workshop job the
 * farmer both logged and paid for was charged twice. The ledger won: it is the only maintenance
 * surface with an approval step (INV-9), the only one a screen writes, and the one the dashboard
 * window already sums — so `maintenance_logs` is now the schedule only.
 *
 * Mutation note for the next reader: restore the `maintenance_logs` sum in
 * `convex/lib/aggregate.ts` and the two log rows below move case 2 to 30 000 and case 3 to 140 000,
 * exactly as they do on the Express side.
 *
 * Unlike the Express file there is no repo back door here, so both rows are created over the router:
 * the expense is approved with `POST /api/expenses/:id/approve`, which is the only way `convex/` will
 * let a row become `approved` at all.
 */

const LOG_SOLO = 30000
const JOB_BOTH = 70000
const PENDING = 50000
/** `addCycle4Costs` issues 4000 milli at 100 000: `divRound(4000 × 100000, 1000)`. */
const MATERIALS_BASE = 400000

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

async function pl(farm: Farm): Promise<PlBody> {
  const res = await farm.get('/cycles/4/report/pl')
  expect(res.status, describeResult(res)).toBe(200)
  return data<PlBody>(res)
}

async function performance(farm: Farm): Promise<CostBody> {
  const res = await farm.get('/cycles/4/report/performance')
  expect(res.status, describeResult(res)).toBe(200)
  return data<CostBody>(res)
}

async function approveExpense(farm: Farm, amountPiastres: number, note: string): Promise<string> {
  const created = await farm.post('/expenses', maintenanceExpense(amountPiastres, 'pending_approval', note))
  expect(created.status, describeResult(created)).toBe(201)
  const id = data<{ id: string }>(created).id
  const approved = await farm.post(`/expenses/${id}/approve`, { decision: 'approve' })
  expect(approved.status, describeResult(approved)).toBe(200)
  return id
}

/** Returns the stored row, so a caller can prove the log really is in the database. */
async function addLog(farm: Farm, costPiastres: number, note: string): Promise<Record<string, unknown>> {
  const res = await farm.post('/maintenance-logs', maintenanceLog(costPiastres, note))
  expect(res.status, describeResult(res)).toBe(201)
  return data<Record<string, unknown>>(res)
}

describe('the Convex backend counts a maintenance cost once', () => {
  let farm: Farm
  let before: PlBody
  let beforePerformance: CostBody

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
    before = await pl(farm)
    beforePerformance = await performance(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('starts from an empty maintenance pool over a known materials base', async () => {
    expect(before.pools['maintenance']).toBe(0)
    expect(before.pools['materials']).toBe(MATERIALS_BASE)
  })

  it('treats a maintenance log on its own as the schedule, not as money', async () => {
    const stored = await addLog(farm, LOG_SOLO, 'ml-solo')
    // Not vacuous: the row really is in the table with its 30 000 cost, so the old aggregate — which
    // added `maintenance_logs.cost_piastres` on top of the ledger — would have moved the pool here.
    expect(stored['cost_piastres']).toBe(LOG_SOLO)
    expect(stored['cycle_id']).toBe('4')
    const after = await pl(farm)
    expect(after.pools['maintenance']).toBe(0)
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres)
    expect(after.net_profit_piastres).toBe(before.net_profit_piastres)
  })

  it('charges a job that is logged and paid once, not twice', async () => {
    const id = await approveExpense(farm, JOB_BOTH, 'mnt-paid')
    const stored = await addLog(farm, JOB_BOTH, `ml-same-job-${id}`)
    expect(stored['cost_piastres']).toBe(JOB_BOTH)
    const after = await pl(farm)
    expect(after.pools['maintenance']).toBe(JOB_BOTH)
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres + JOB_BOTH)
    expect(after.net_profit_piastres).toBe(before.net_profit_piastres - JOB_BOTH)
    expect(after.total_cost_piastres).toBe(
      Object.values(after.pools).reduce((sum, value) => sum + value, 0),
    )
  })

  it('still requires the approval, the same rule the dashboard window uses', async () => {
    const created = await farm.post('/expenses', maintenanceExpense(PENDING, 'pending_approval', 'mnt-pending'))
    expect(created.status, describeResult(created)).toBe(201)
    const after = await pl(farm)
    expect(after.pools['maintenance']).toBe(JOB_BOTH)
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres + JOB_BOTH)
  })

  it('carries the one count into the performance report as well', async () => {
    const after = await performance(farm)
    expect(after.total_cost_piastres).toBe(beforePerformance.total_cost_piastres + JOB_BOTH)
    expect(after.net_profit_piastres).toBe(beforePerformance.net_profit_piastres - JOB_BOTH)
  })
})
