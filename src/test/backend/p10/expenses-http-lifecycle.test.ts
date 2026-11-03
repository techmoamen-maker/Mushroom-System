import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  maintenanceExpense,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * One expense, all the way through the Convex HTTP router: draft → approved → read back → counted by
 * the dashboard window. This is the smoke test for fix #2's plumbing rather than its arithmetic — the
 * bearer token, the resource validator, the idempotency gate, the write stamps and the approval
 * mutation have to all line up for these numbers to exist at all.
 *
 * Expected values are hand-computed from the fixture: `convex/seed.ts` writes no `expenses` rows and
 * no `transactions`, so in a July window with this one approved row the totals are exactly
 * `expenses = 42 000`, `revenue = 0`, `margin = 0 − 42 000 = −42 000`.
 */

const AMOUNT = 42000
const JULY = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.000Z' }

interface ExpenseRow extends Record<string, unknown> {
  id: string
  status: string
  rev: number
  created_by: string
  updated_by: string
  approved_by: string | null
  approved_at: string | null
  amount_piastres: number
}

function windowPath(): string {
  return `/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`
}

describe('an expense over the Convex HTTP router', () => {
  let farm: Farm
  let created: ExpenseRow

  beforeAll(async () => {
    farm = await startConvexFarm()
    const res = await farm.post(
      '/expenses',
      maintenanceExpense(AMOUNT, 'draft', 'lifecycle'),
    )
    expect(res.status, describeResult(res)).toBe(201)
    created = data<ExpenseRow>(res)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('creates it as a draft stamped with the owner and rev 1', async () => {
    expect(created['status']).toBe('draft')
    expect(created['amount_piastres']).toBe(AMOUNT)
    expect(created['cycle_id']).toBe('4')
    expect(created['rev']).toBe(1)
    expect(created['created_by']).toBe('1')
    expect(created['updated_by']).toBe('1')
    expect(created['deleted_at']).toBeNull()
    expect(created['approved_by']).toBeNull()
    expect(created['approved_at']).toBeNull()
    expect(created['id']).toBeTruthy()
  })

  it('is not money until it is approved', async () => {
    const kpis = data<{ expenses_piastres: number; margin_piastres: number }>(
      await farm.get(windowPath()),
    )
    expect(kpis.expenses_piastres).toBe(0)
    expect(kpis.margin_piastres).toBe(0)
  })

  it('approves it for the owner and records who and when', async () => {
    const res = await farm.post(`/expenses/${created['id']}/approve`, { decision: 'approve' })
    expect(res.status, describeResult(res)).toBe(200)
    const approved = data<ExpenseRow>(res)
    expect(approved['status']).toBe('approved')
    expect(approved['approved_by']).toBe('1')
    expect(typeof approved['approved_at']).toBe('string')
    expect(approved['rev']).toBe(2)
    expect(approved['amount_piastres']).toBe(AMOUNT)
  })

  it('reads back as approved through the generic get', async () => {
    const res = await farm.get(`/expenses/${created['id']}`)
    expect(res.status, describeResult(res)).toBe(200)
    const row = data<ExpenseRow>(res)
    expect(row['status']).toBe('approved')
    expect(row['id']).toBe(created['id'])
    expect(row['rev']).toBe(2)
    expect(row['note']).toBe('lifecycle')
  })

  it('is now the whole expense figure of the dashboard window', async () => {
    const kpis = data<{
      revenue_piastres: number
      expenses_piastres: number
      margin_piastres: number
      cycles: Array<Record<string, unknown>>
    }>(await farm.get(windowPath()))
    expect(kpis.revenue_piastres).toBe(0)
    expect(kpis.expenses_piastres).toBe(AMOUNT)
    expect(kpis.margin_piastres).toBe(0 - AMOUNT)
    const cycleRow = kpis.cycles.find((row) => row['cycle_id'] === '4')
    expect(cycleRow, `window cycles: ${JSON.stringify(kpis.cycles)}`).toBeDefined()
    expect(cycleRow?.['expenses_piastres']).toBe(AMOUNT)
    expect(cycleRow?.['margin_piastres']).toBe(0 - AMOUNT)
  })

  it('refuses a second decision on a row that already has one', async () => {
    const again = await farm.post(`/expenses/${created['id']}/approve`, { decision: 'approve' })
    expect(again.status, describeResult(again)).toBe(409)
    expect(errorCode(again)).toBe('ALREADY_DECIDED')
    const kpis = data<{ expenses_piastres: number }>(await farm.get(windowPath()))
    expect(kpis.expenses_piastres).toBe(AMOUNT)
  })

  it('keeps the approved amount, since a decided row is not editable there', async () => {
    const patched = await farm.request('PATCH', `/expenses/${created['id']}`, {
      body: { amount_piastres: AMOUNT * 2 },
      ifMatch: 2,
    })
    expect(patched.status, describeResult(patched)).toBe(409)
    expect(errorCode(patched)).toBe('ALREADY_DECIDED')
    expect(errorDetails(patched)).toEqual({ field: 'amount_piastres' })
  })

  it('lets a decided row be annotated at the current rev', async () => {
    const patched = await farm.request('PATCH', `/expenses/${created['id']}`, {
      body: { note: 'lifecycle-amended' },
      ifMatch: 2,
    })
    expect(patched.status, describeResult(patched)).toBe(200)
    const row = data<ExpenseRow>(patched)
    expect(row['note']).toBe('lifecycle-amended')
    expect(row['rev']).toBe(3)
    expect(row['status']).toBe('approved')
  })

  it('demands the rev it does not have', async () => {
    const stale = await farm.request('PATCH', `/expenses/${created['id']}`, {
      body: { note: 'too-late' },
      ifMatch: 2,
    })
    expect(stale.status, describeResult(stale)).toBe(409)
    expect(errorCode(stale)).toBe('CONFLICT_VERSION')
    expect(errorDetails(stale)).toEqual({ expected: 3, provided: 2 })
  })

  it('rejects an approval the client tries to write itself', async () => {
    const forged = await farm.post('/expenses', {
      ...maintenanceExpense(AMOUNT, 'draft', 'forged'),
      status: 'approved',
    })
    expect(forged.status, describeResult(forged)).toBe(409)
    expect(errorCode(forged)).toBe('FIELD_DERIVED')

    const derivedApprover = await farm.post('/expenses', {
      ...maintenanceExpense(AMOUNT, 'draft', 'forged-approver'),
      approved_by: '1',
    })
    expect(derivedApprover.status, describeResult(derivedApprover)).toBe(409)
    expect(errorCode(derivedApprover)).toBe('FIELD_DERIVED')
  })

  it('demands an idempotency key on a create', async () => {
    const res = await farm.request('POST', '/expenses', {
      body: maintenanceExpense(AMOUNT, 'draft', 'no-key'),
      // The harness mints a key per POST; this call overrides it with a blank one. `convex/lib/`
      // `idempotency.ts:26` treats a blank key and an absent header as the same missing key.
      headers: { 'idempotency-key': '' },
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)).toEqual({ field: 'Idempotency-Key', reason: 'required' })
  })

  it('demands a token, and answers 404 for an expense that is not there', async () => {
    const anonymous = await farm.request('POST', '/expenses', {
      body: maintenanceExpense(AMOUNT, 'draft', 'anonymous'),
      token: null,
    })
    expect(anonymous.status, describeResult(anonymous)).toBe(401)
    expect(errorCode(anonymous)).toBe('AUTH_REQUIRED')

    const missing = await farm.get('/expenses/no-such-expense')
    expect(missing.status, describeResult(missing)).toBe(404)
    expect(errorCode(missing)).toBe('NOT_FOUND')
  })
})

/**
 * The decision is one-way and it lands once. A farmer tapping «اعتماد» twice, or a phone retrying a
 * request it believes was lost, must not put the same cost into the window twice — that is the same
 * double-charge class fix #1 closed on the aggregate side, this time at the write.
 */
describe('the expense decision cannot be taken twice', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('counts a rejected expense as nothing spent', async () => {
    const created = await farm.post('/expenses', maintenanceExpense(AMOUNT, 'draft', 'rejected-one'))
    expect(created.status, describeResult(created)).toBe(201)
    const id = data<{ id: string }>(created).id

    const rejected = await farm.post(`/expenses/${id}/approve`, { decision: 'reject' })
    expect(rejected.status, describeResult(rejected)).toBe(200)
    const row = data<ExpenseRow>(rejected)
    expect(row['status']).toBe('rejected')
    expect(row['approved_by']).toBe('1')
    expect(row['rev']).toBe(2)

    const kpis = data<{ expenses_piastres: number; margin_piastres: number }>(
      await farm.get(windowPath()),
    )
    expect(kpis.expenses_piastres).toBe(0)
    expect(kpis.margin_piastres).toBe(0)
  })

  it('approves once when two decisions arrive together, and charges it once', async () => {
    const created = await farm.post('/expenses', maintenanceExpense(AMOUNT, 'draft', 'double-tap'))
    expect(created.status, describeResult(created)).toBe(201)
    const id = data<{ id: string }>(created).id

    const [first, second] = await Promise.all([
      farm.post(`/expenses/${id}/approve`, { decision: 'approve' }),
      farm.post(`/expenses/${id}/approve`, { decision: 'approve' }),
    ])
    const statuses = [first.status, second.status].sort()
    expect(statuses, `${describeResult(first)} | ${describeResult(second)}`).toEqual([200, 409])

    const row = data<ExpenseRow>(await farm.get(`/expenses/${id}`))
    expect(row['status']).toBe('approved')
    // One write, not two: the loser of the race never touched the row.
    expect(row['rev']).toBe(2)

    const kpis = data<{ expenses_piastres: number }>(await farm.get(windowPath()))
    expect(kpis.expenses_piastres).toBe(AMOUNT)
  })
})
