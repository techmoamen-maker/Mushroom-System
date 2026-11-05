import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  data,
  describeResult,
  maintenanceExpense,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/pnl-other-expenses.test.ts` (P1-10). An approved
 * `general`/`other` expense tied to a cycle used to vanish from the P&L while the dashboard counted the
 * same row, so `net_profit_piastres` was overstated (`plan /REVIEW-REPORT.md:166-170`). The pool now
 * exists on both backends: `convex/lib/aggregate.ts:138-146` sums approved `general`/`other` for the
 * cycle, the port of `api/lib/aggregate.ts:161-166`, and `convex/lib/cost_engine.ts:85,94` puts
 * `pools.other` into `total_cost_piastres` exactly once.
 *
 * Oracle: INV-9 (one expense total across surfaces) and PLAN-backend.md §7.3's profit formula
 * (`plan /PLAN-backend.md:913`) — a cost the ledger carries and the P&L drops is an overstated profit.
 *
 * Hand-computed figures for this fixture:
 * - approved general 100 000 + approved other 25 000 → `pools.other = 125 000`.
 * - materials `= divRound(4 000 milli × 100 000 piastres, 1 000) = 400 000` from `addCycle4Costs`;
 *   rent, utilities, depreciation, labour and maintenance are 0 on this farm (`convex/seed.ts:70-71`
 *   gives greenhouse 1 no rent, and the seed writes no `assets`, `employees`, `utility_readings`,
 *   `labour_entries` or `maintenance` expense rows).
 * - So `before`: total cost 400 000, profit 0 − 400 000 = −400 000. `after`: 525 000 and −525 000.
 * - The two pending rows (general 50 000, maintenance 70 000) are money to nobody: INV-9's
 *   approved-only rule is the same rule the dashboard window uses.
 *
 * Port deltas, each equal to or stronger than the Express case it replaces:
 * 1. `status: 'approved'` cannot be written by a client on either backend — `api/lib/resources.ts:587-589`
 *    and `convex/lib/resources.ts:577-581` both answer FIELD_DERIVED — so the two approved rows go
 *    through `POST /api/expenses` + `POST /api/expenses/:id/approve` (`convex/finance_ops.ts:63-147`)
 *    instead of p8's `repo.create` back door. The approval stamps `approved_by`/`approved_at` itself, so
 *    the fixture no longer hand-writes either (they are derived: `convex/lib/resources.ts:576`). This is
 *    the only way a row becomes money on this backend, and it makes the approved-only assertion carry
 *    its own proof of the approval step.
 * 2. `allocated_from: 'cycle'` in the p8 body is not a value of the enum on either backend
 *    (`api/lib/resources.ts:564`, `convex/lib/resources.ts:555`, and PLAN-backend.md:350 lists
 *    `direct|farm_overhead|rent|depreciation|utilities`). The Express fixture never met a validator —
 *    `repo.create` skips `parseWriteBody`. The port writes `'direct'`, which is the value that means
 *    "charged to this cycle, not pooled from the farm". It changes no figure: the `other` pool keys on
 *    `cycle_id`, `expense_type` and `status` only (`convex/lib/aggregate.ts:138-142`), and
 *    `allocated_from` is read only by the overhead report. The p8 body also carried `.000Z` instants,
 *    which `convex/lib/validate.ts:8` `isIsoUtc` rejects, so they carry `.001Z` here.
 * 3. p8's third case asserted `pools.other` was **not** `125 000 + 50 000`
 *    (`p8/pnl-other-expenses.test.ts:73`). A money suite should name the number, so the port asserts the
 *    exact 125 000 — the same fact, and strictly stronger.
 *
 * Two cases beyond the p8 four: the same approved spend counted once on the dashboard window (the other
 * half of P1-10's «the dashboard counted the same row»), and the same 125 000 in the performance report,
 * which reads the P&L's totals through a second surface (`convex/reports_ops.ts:256-265`).
 */

const GENERAL_APPROVED = 100_000
const OTHER_APPROVED = 25_000
const APPROVED_TOTAL = GENERAL_APPROVED + OTHER_APPROVED // 125 000
const GENERAL_PENDING = 50_000
const MAINTENANCE_PENDING = 70_000
/** `addCycle4Costs` issues 4 000 milli at 100 000: `divRound(4 000 × 100 000, 1 000)`. */
const MATERIALS_BASE = 400_000
const JULY = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.000Z' }

interface PlBody {
  pools: Record<string, number>
  total_cost_piastres: number
  net_profit_piastres: number
}

interface CostBody {
  total_cost_piastres: number
  net_profit_piastres: number
}

interface KpiBody {
  revenue_piastres: number
  expenses_piastres: number
  margin_piastres: number
}

interface ExpenseRow extends Record<string, unknown> {
  id: string
  status: string
  amount_piastres: number
}

/**
 * The p8 fixture row (`p8/pnl-other-expenses.test.ts:17-33`) in the shape this backend's validator
 * accepts: `allocated_from: 'direct'` instead of the non-enum `'cycle'`, `pending_approval` as the
 * canonical unapproved status (`src/lib/data/schema/group-finance.ts:50`), and no client-written
 * `approved_by`/`approved_at`.
 */
function otherExpenseBody(
  amountPiastres: number,
  expenseType: 'general' | 'other',
  note: string,
): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: expenseType,
    allocated_from: 'direct',
    amount_piastres: amountPiastres,
    occurred_at: '2026-07-18T09:00:00.001Z',
    payment_method: 'cash',
    status: 'pending_approval',
    petty_cash_id: null,
    supplier_id: null,
    note,
    receipt_url: null,
  }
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

async function windowKpis(farm: Farm): Promise<KpiBody> {
  const res = await farm.get(`/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`)
  expect(res.status, describeResult(res)).toBe(200)
  return data<KpiBody>(res)
}

async function createPending(
  farm: Farm,
  body: Record<string, unknown>,
): Promise<string> {
  const created = await farm.post('/expenses', body)
  expect(created.status, describeResult(created)).toBe(201)
  const row = data<ExpenseRow>(created)
  expect(row['status']).toBe('pending_approval')
  return row.id
}

/** The only door this backend has to money: the approval itself. */
async function createApproved(
  farm: Farm,
  amountPiastres: number,
  expenseType: 'general' | 'other',
  note: string,
): Promise<string> {
  const id = await createPending(farm, otherExpenseBody(amountPiastres, expenseType, note))
  const approved = await farm.post(`/expenses/${id}/approve`, { decision: 'approve' })
  expect(approved.status, describeResult(approved)).toBe(200)
  const row = data<ExpenseRow>(approved)
  expect(row['status']).toBe('approved')
  expect(row['amount_piastres']).toBe(amountPiastres)
  expect(row['approved_by']).toBe('1')
  return id
}

describe('the P&L counts approved general and other spend', () => {
  let farm: Farm
  let before: PlBody
  let beforePerformance: CostBody

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
    before = await pl(farm)
    beforePerformance = await performance(farm)
    await createApproved(farm, GENERAL_APPROVED, 'general', 'gen-approved')
    await createApproved(farm, OTHER_APPROVED, 'other', 'oth-approved')
    await createPending(farm, otherExpenseBody(GENERAL_PENDING, 'general', 'gen-pending'))
    await createPending(farm, maintenanceExpense(MAINTENANCE_PENDING, 'pending_approval', 'mnt-pending'))
  })

  afterAll(async () => {
    await farm.close()
  })

  it('puts approved general/other spend in pools.other', async () => {
    const after = await pl(farm)
    expect(after.pools['other']).toBe(APPROVED_TOTAL)
    expect(after.pools['general']).toBeUndefined()
  })

  it('raises total cost and lowers net profit by exactly that amount', async () => {
    const after = await pl(farm)
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres + APPROVED_TOTAL)
    expect(after.total_cost_piastres).toBe(MATERIALS_BASE + APPROVED_TOTAL)
    expect(after.net_profit_piastres).toBe(before.net_profit_piastres - APPROVED_TOTAL)
    expect(after.net_profit_piastres).toBe(0 - (MATERIALS_BASE + APPROVED_TOTAL))
    expect(after.total_cost_piastres).toBe(
      Object.values(after.pools).reduce((sum, value) => sum + value, 0),
    )
  })

  it('keeps a pending expense out of every pool, maintenance included', async () => {
    const after = await pl(farm)
    expect(after.pools['maintenance']).toBe(before.pools['maintenance'] ?? 0)
    expect(after.pools['maintenance']).toBe(0)
    // The pending general row must not join its approved twin: one number, not two candidates.
    expect(after.pools['other']).toBe(APPROVED_TOTAL)
  })

  it('reports pools.other as zero when no such expense exists', async () => {
    expect(before.pools['other']).toBe(0)
  })

  it('agrees with the dashboard window on the same approved spend', async () => {
    // The second half of P1-10: the window already counted these rows while the P&L dropped them, so
    // one farm had two expense totals. Here both surfaces are fed by the same approved ledger.
    const kpis = await windowKpis(farm)
    const after = await pl(farm)
    expect(kpis.expenses_piastres).toBe(APPROVED_TOTAL)
    expect(kpis.expenses_piastres).toBe(after.pools['other'])
    expect(kpis.revenue_piastres).toBe(0)
    expect(kpis.margin_piastres).toBe(0 - APPROVED_TOTAL)
  })

  it('carries the one count into the performance report as well', async () => {
    const after = await performance(farm)
    expect(after.total_cost_piastres).toBe(beforePerformance.total_cost_piastres + APPROVED_TOTAL)
    expect(after.net_profit_piastres).toBe(beforePerformance.net_profit_piastres - APPROVED_TOTAL)
  })
})
