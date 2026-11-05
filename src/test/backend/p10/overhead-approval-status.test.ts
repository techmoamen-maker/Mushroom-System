import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  data,
  describeResult,
  errorCode,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/overhead-approval-status.test.ts` (P1-3). One farm, one
 * month, two queries over the same `expenses` rows: `GET /api/reports/overhead-allocation` and
 * `GET /api/dashboard/kpis`. Money the owner has not approved is not spent, so both must answer the
 * approved figure and nothing else — INV-9 and PRD §5.2/§9.6 (`plan /REVIEW-REPORT.md:124-128`,
 * «two different expense totals for one farm and one month» was the finding).
 *
 * Both reads carry the filter on this backend: the pool is
 * `allocated_from == 'farm_overhead'` + the month range + `status == 'approved'`
 * (`convex/reports_ops.ts:314-323`, the port of `api/routes/reports.ts:242-248`), and the window is the
 * month range + `status == 'approved'` (`convex/reports_ops.ts:410-414`, the port of
 * `api/routes/reports.ts:323-331`).
 *
 * Hand-computed fixture figures: one approved overhead row of 100 000 piastres and one unapproved row
 * of 50 000 piastres, both `farm_overhead`, both `occurred_at` 2026-07-10 — inside the July window and
 * inside `?period=2026-07`. The pool is therefore 100 000, the window's expense total is 100 000, and
 * they are the same 100 000. No other `expenses` row exists in this farm (`convex/seed.ts` seeds the
 * ledger empty), and no revenue row either, so the window margin is 0 − 100 000.
 *
 * Port deltas, each equal to or stronger than the Express case it replaces:
 * 1. `status: 'approved'` is not a client-writable value on either backend — `api/lib/resources.ts:587-589`
 *    and `convex/lib/resources.ts:577-581` answer FIELD_DERIVED — so the approved row arrives as
 *    `pending_approval` over `POST /api/expenses` and is decided by `POST /api/expenses/:id/approve`
 *    (`convex/finance_ops.ts:63-147`). The p8 fixture wrote it straight through `repo.create`, skipping
 *    the validator; the port keeps the same stored state and proves the approval happened
 *    (`approved_by`/`approved_at` are stamped by the server, `convex/finance_ops.ts:115-119`).
 * 2. The p8 fixture's `status: 'pending'` (`p8/overhead-approval-status.test.ts:32`, the value passed at
 *    `:48`) is not a member of
 *    the status enum on either backend — `api/lib/resources.ts:57` and `convex/lib/resources.ts:56` both
 *    list `draft|pending_approval|approved|rejected`, as does PLAN-backend.md:352. It is a state only a
 *    back-door write could produce. The port stores the canonical `'pending_approval'`, which is the
 *    same product state («the owner has not decided»); neither surface counts it, because both filters
 *    ask for `== 'approved'` — so the rule under test is asserted on a row that could really exist.
 * 3. Timestamps carry non-zero milliseconds for `convex/lib/validate.ts:8` `isIsoUtc`.
 * 4. The two total cases assert the piastres as well as the equality between the surfaces
 *    (`p8/overhead-approval-status.test.ts:78` reads only `allocation === kpis`), so a drift that moved
 *    both numbers together still fails here.
 *
 * Two cases beyond the p8 four, both on the same approved-only rule: a **rejected** overhead expense (the
 * other undecided state the enum carries) must stay out of both totals, and whatever the allocation
 * engine hands out must add back up to the approved pool (`PLAN-backend.md:929-931`, Σ share = pool,
 * zero weight → `unallocated_piastres`).
 */

const JULY = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.000Z' }
const APPROVED = 100_000
const PENDING = 50_000
const REJECTED = 30_000

interface OverheadBody {
  pool_piastres: number
  total_weight: number
  unallocated_piastres: number
  chambers: Array<Record<string, unknown>>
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
  approved_by: string | null
  approved_at: string | null
}

/**
 * The p8 fixture row (`p8/overhead-approval-status.test.ts:24-40`) in the shape both backends accept:
 * `pending_approval` instead of the non-enum `'pending'`, and no client-written approver or stamp — the
 * approval belongs to the server (`convex/lib/resources.ts:576`).
 */
function overheadExpenseBody(amountPiastres: number, note: string): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    allocated_from: 'farm_overhead',
    amount_piastres: amountPiastres,
    occurred_at: '2026-07-10T09:00:00.001Z',
    payment_method: 'cash',
    status: 'pending_approval',
    petty_cash_id: null,
    supplier_id: null,
    note,
    receipt_url: null,
  }
}

function windowPath(): string {
  return `/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`
}

async function overheadPool(farm: Farm, period: string): Promise<OverheadBody> {
  const res = await farm.get(`/reports/overhead-allocation?period=${period}`)
  expect(res.status, describeResult(res)).toBe(200)
  return data<OverheadBody>(res)
}

async function windowKpis(farm: Farm): Promise<KpiBody> {
  const res = await farm.get(windowPath())
  expect(res.status, describeResult(res)).toBe(200)
  return data<KpiBody>(res)
}

/** An overhead expense the owner has not decided: money to nobody. */
async function createUndecided(farm: Farm, amountPiastres: number, note: string): Promise<string> {
  const created = await farm.post('/expenses', overheadExpenseBody(amountPiastres, note))
  expect(created.status, describeResult(created)).toBe(201)
  const row = data<ExpenseRow>(created)
  expect(row['status']).toBe('pending_approval')
  expect(row['approved_by']).toBeNull()
  expect(row['approved_at']).toBeNull()
  return row.id
}

/** The approved copy, decided through the only door that may decide it. */
async function createApproved(farm: Farm, amountPiastres: number, note: string): Promise<string> {
  const id = await createUndecided(farm, amountPiastres, note)
  const approved = await farm.post(`/expenses/${id}/approve`, { decision: 'approve' })
  expect(approved.status, describeResult(approved)).toBe(200)
  const row = data<ExpenseRow>(approved)
  expect(row['status']).toBe('approved')
  expect(row['approved_by']).toBe('1')
  expect(typeof row['approved_at']).toBe('string')
  return id
}

describe('the overhead pool counts only approved expenses', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    await createApproved(farm, APPROVED, 'e-approved')
    await createUndecided(farm, PENDING, 'e-pending')
  })

  afterAll(async () => {
    await farm.close()
  })

  it('keeps a pending expense out of the dashboard total', async () => {
    const kpis = await windowKpis(farm)
    expect(kpis.expenses_piastres).toBe(APPROVED)
    expect(kpis.revenue_piastres).toBe(0)
    expect(kpis.margin_piastres).toBe(0 - APPROVED)
  })

  it('keeps a pending expense out of the allocation pool', async () => {
    const allocation = await overheadPool(farm, '2026-07')
    // The pool query carries `{ field: 'status', op: '==', value: 'approved' }`, so an unapproved
    // expense never enters the split across chambers.
    expect(allocation.pool_piastres).toBe(APPROVED)
  })

  it('reports one expense total for one farm and one month', async () => {
    const allocation = await overheadPool(farm, '2026-07')
    const kpis = await windowKpis(farm)
    // INV-9 on this rule: one definition of "this month's approved overhead" answers both surfaces.
    // Before the status filter they were two numbers on one farm.
    expect(allocation.pool_piastres).toBe(kpis.expenses_piastres)
    expect(allocation.pool_piastres).toBe(APPROVED)
    expect(kpis.expenses_piastres).toBe(APPROVED)
  })

  it('rejects a malformed period rather than defaulting it', async () => {
    const res = await farm.get('/reports/overhead-allocation?period=2026-7')
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('PERIOD_INVALID')
  })

  it('keeps a rejected overhead expense out of both totals', async () => {
    // `rejected` is the other undecided state the status enum carries (`convex/lib/resources.ts:56`),
    // and the owner's «ارفض» is exactly as final as «اعتمد» for the money: a decided-not-approved row
    // must never be allocated to a chamber.
    const id = await createUndecided(farm, REJECTED, 'e-rejected')
    const rejected = await farm.post(`/expenses/${id}/approve`, { decision: 'reject' })
    expect(rejected.status, describeResult(rejected)).toBe(200)
    expect(data<ExpenseRow>(rejected)['status']).toBe('rejected')

    const allocation = await overheadPool(farm, '2026-07')
    expect(allocation.pool_piastres).toBe(APPROVED)
    const kpis = await windowKpis(farm)
    expect(kpis.expenses_piastres).toBe(APPROVED)
  })

  it('conserves the approved pool when it splits the chambers', async () => {
    // Σ share + unallocated = pool, to the piastre (`PLAN-backend.md:929-931`). The split itself depends
    // on the seeded chamber's area and days, so only the conservation is asserted here — never an
    // absolute share.
    const allocation = await overheadPool(farm, '2026-07')
    const shares = allocation.chambers.reduce(
      (sum, chamber) => sum + Number(chamber['share_piastres'] ?? 0),
      0,
    )
    expect(allocation.chambers.length).toBeGreaterThan(0)
    expect(shares + allocation.unallocated_piastres).toBe(allocation.pool_piastres)
    expect(shares + allocation.unallocated_piastres).toBe(APPROVED)
  })
})
