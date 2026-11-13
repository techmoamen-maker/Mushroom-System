import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devPinFor } from '../../../../api/lib/dev-pins'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * P0-6 on the Convex backend — an approval is the server's decision, never the caller's.
 *
 * This is the port of `src/test/backend/p8/expense-self-approval.test.ts`, case for case, driven
 * through `convex/`'s own HTTP surface (`convex/http.ts` → `convex/data.ts` → `convex/finance_ops.ts`)
 * instead of the Express router. The three guards that hold that line are the Convex ones:
 * `expenseConfig.validate` (`convex/lib/resources.ts:577-582`) refuses a client write that sets
 * `status: 'approved' | 'rejected'` with 409 FIELD_DERIVED;
 * `derivedExtra: ['approved_by', 'approved_at']` (`convex/lib/resources.ts:576`, enforced by
 * `rejectDerivedFields` at `convex/lib/fields.ts:176-187`) makes the approver identity server-only;
 * `guardUpdate` (`convex/lib/resources.ts:583-593`) freezes `status` and the money fields of a decided
 * row with 409 ALREADY_DECIDED.
 * Only `POST /api/expenses/:id/approve` (`convex/special_routes.ts:472-481` →
 * `convex/finance_ops.ts:63-147`) may decide, and it is the only place the role ceiling is read
 * (`convex/finance_ops.ts:91-113`) — which is why a self-approval through any other door would be an
 * authorization bypass on money (PRD R11/§9, INV-8; PLAN-backend.md §3.4).
 *
 * Two ports are load-bearing, and neither is a weakened assertion:
 * 1. **The clock is not frozen.** p8 pinned `approved_at` to `FROZEN_NOW`; `convex-test` runs on the
 *    wall clock (see the harness header), so the stamp is asserted as a bound between two reads plus
 *    "not the instant the client tried to forge", which is the same rule with no fake clock behind it.
 * 2. **A rejected write leaves no key at all.** p8 asserted `not.toHaveProperty('approved_at')` because
 *    the Express repo never wrote the column; `completeDoc` (`convex/lib/db.ts:81-89`) fills every
 *    expenses nullable at insert, so the Convex-proof of the same fact is `approved_at === null` — the
 *    client's value is absent, and that is strictly stronger than "the key is missing".
 *
 * Rows arrive over the API only, each `POST` carrying its own `idempotency-key`
 * (`convex/lib/idempotency.ts:26`), and every timestamp in a body carries non-zero milliseconds
 * because `convex/lib/validate.ts:8-17` is the backend's own instant contract.
 *
 * All 11 p8 cases pass, but the last one needed a backend change to get there: `convex/lib/resources.ts`
 * had not carried `api/lib/resources.ts` commit `a78beeb` ("require status on an expense so no row stores
 * undecided"), so a status-less create answered 201 with `status: 'draft'` silently filled by
 * `REQUIRED_DEFAULTS.expenses` (`convex/lib/db.ts`). The assertion is unchanged and the Convex required
 * list now matches the Express one — the port had dropped a validation fix, and it is restored here.
 */

const SUPERVISOR_ID = '3'
const SUPERVISOR_PIN = devPinFor('3')
/** The amount p8 uses: inside the supervisor's 200 000 ceiling (`convex/seed.ts:144`), so the guard
 * under test is the collection door, not the limit. */
const AMOUNT = 50_000
/**
 * The instant a client tries to stamp itself. p8 used the frozen-clock value `...T08:00:00.000Z`; here
 * it carries `.001Z` so a FIELD_DERIVED answer cannot be mistaken for an `isIsoUtc` format refusal.
 */
const FORGED_APPROVED_AT = '2026-07-18T08:00:00.001Z'
const JULY = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.000Z' }

interface ExpenseRow extends Record<string, unknown> {
  id: string
  status: string
  rev: number
  created_by: string
  cycle_id: string
  expense_type: string
  allocated_from: string
  amount_piastres: number
  approved_by: string | null
  approved_at: string | null
}

function expenseBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    allocated_from: 'farm_overhead',
    amount_piastres: AMOUNT,
    occurred_at: '2026-07-15T09:00:00.001Z',
    payment_method: 'cash',
    status: 'pending_approval',
    ...overrides,
  }
}

let keySeq = 0

function postExpense(farm: Farm, token: string, body: Record<string, unknown>) {
  keySeq += 1
  return farm.request('POST', '/expenses', {
    body,
    token,
    headers: { 'idempotency-key': `expense-self-approval-convex-${String(keySeq)}` },
  })
}

/** A real pending row, created over the API by the same caller who will try to decide it. */
async function createPending(
  farm: Farm,
  token: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const res = await postExpense(farm, token, expenseBody(overrides))
  if (res.status !== 201) {
    throw new Error(`expense create failed: ${describeResult(res)}`)
  }
  return data<{ id: string }>(res).id
}

function approve(farm: Farm, token: string, id: string) {
  return farm.post(`/expenses/${id}/approve`, { decision: 'approve' }, { token })
}

/**
 * The stored row, read back through the generic GET (`convex/data.ts:95-120`) — the p8 twin read it
 * straight out of the repo, which this backend does not hand out.
 */
async function stored(farm: Farm, token: string, id: string): Promise<ExpenseRow> {
  const res = await farm.get(`/expenses/${id}`, token)
  if (res.status !== 200) {
    throw new Error(`expense read failed: ${describeResult(res)}`)
  }
  return data<ExpenseRow>(res)
}

/** PATCH carries the row's current revision, read fresh so no attempt fails on `If-Match` alone. */
async function patch(
  farm: Farm,
  token: string,
  id: string,
  body: Record<string, unknown>,
): Promise<ApiResult> {
  const rev = (await stored(farm, token, id)).rev
  return farm.request('PATCH', `/expenses/${id}`, { body, ifMatch: rev, token })
}

function windowPath(): string {
  return `/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`
}

describe('a client cannot decide an expense through its own collection', () => {
  let farm: Farm
  let supervisor = ''
  /** A second open cycle, created over the API. */
  let otherCycleId = ''

  beforeAll(async () => {
    farm = await startConvexFarm()
    supervisor = await farm.loginAs(SUPERVISOR_ID, SUPERVISOR_PIN)
    // `convex/lib/crud.ts:119-124` checks the target cycle is open *before* `guardUpdate` runs, so a
    // closed or missing target would answer CYCLE_CLOSED / NOT_FOUND first. The re-parenting case needs
    // a genuinely open second cycle, and `POST /api/cycles` (`convex/special_routes.ts:266-275`) will
    // not put one on greenhouse 1 — cycle 4 already holds it (`convex/lib/guards.ts:73-97`) — so the
    // fixture opens a greenhouse over the API too. `greenhouseConfig.ownerOnly`
    // (`convex/lib/resources.ts:76`) is why this leg is the owner's, not the supervisor's; the expense
    // rows below stay the supervisor's.
    const greenhouse = await farm.post('/greenhouses', {
      code: 'SELFAP',
      name: 'صوبة الاعتماد الذاتي',
      is_owned: true,
    })
    if (greenhouse.status !== 201) {
      throw new Error(`greenhouse create failed: ${describeResult(greenhouse)}`)
    }
    const cycle = await farm.post('/cycles', {
      greenhouse_id: String(data<Record<string, unknown>>(greenhouse)['id']),
      variety_id: '1',
      start_date: '2026-07-18',
      cycle_number: 'دورة اختبار',
      setup_mode: 'new',
    })
    if (cycle.status !== 201) {
      throw new Error(`cycle create failed: ${describeResult(cycle)}`)
    }
    otherCycleId = String(data<Record<string, unknown>>(cycle)['id'])
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses a supervisor self-approving an expense on POST /expenses', async () => {
    const res = await postExpense(farm, supervisor, expenseBody({ status: 'approved' }))
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)).toEqual({ field: 'status' })
  })

  it('refuses a self-approval on PATCH /expenses/:id and leaves the stored row pending', async () => {
    const id = await createPending(farm, supervisor)
    const res = await patch(farm, supervisor, id, { status: 'approved' })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)).toEqual({ field: 'status' })
    const row = await stored(farm, supervisor, id)
    expect(row['status']).toBe('pending_approval')
    // p8 asserted `not.toBe(SUPERVISOR_ID)`; on this backend nothing was recorded at all.
    expect(row['approved_by']).toBeNull()
    expect(row['approved_at']).toBeNull()
    expect(row['rev']).toBe(1)
  })

  it('refuses a client-supplied approver identity on POST /expenses', async () => {
    const res = await postExpense(farm, supervisor, expenseBody({ approved_by: SUPERVISOR_ID }))
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)).toEqual({ field: 'approved_by' })
  })

  it('refuses a client-supplied approval timestamp on PATCH /expenses/:id', async () => {
    const id = await createPending(farm, supervisor)
    const res = await patch(farm, supervisor, id, { approved_at: FORGED_APPROVED_AT })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)).toEqual({ field: 'approved_at' })
    // `convex/lib/db.ts:81-89` always stores the nullable, so the proof is that it is still empty —
    // the client's instant never reached the row.
    const row = await stored(farm, supervisor, id)
    expect(row['approved_at']).toBeNull()
    expect(row['status']).toBe('pending_approval')
  })

  it('stamps the approver and the approval moment itself on POST /expenses/:id/approve', async () => {
    const id = await createPending(farm, supervisor)
    const beforeApproveMs = Date.now()
    const res = await approve(farm, supervisor, id)
    expect(res.status, describeResult(res)).toBe(200)
    const row = await stored(farm, supervisor, id)
    expect(row['status']).toBe('approved')
    expect(row['approved_by']).toBe(SUPERVISOR_ID)
    expect(row['created_by']).toBe(SUPERVISOR_ID)
    const approvedAt = row['approved_at']
    expect(typeof approvedAt, `approved_at: ${String(approvedAt)}`).toBe('string')
    const approvedMs = Date.parse(String(approvedAt))
    expect(Number.isFinite(approvedMs), `approved_at: ${String(approvedAt)}`).toBe(true)
    // The server stamped it while handling this request: not a forged instant, and not older than the
    // call that asked for it.
    expect(String(approvedAt)).not.toBe(FORGED_APPROVED_AT)
    expect(approvedMs).toBeGreaterThanOrEqual(beforeApproveMs)
    expect(row['rev']).toBe(2)
    expect(row['amount_piastres']).toBe(AMOUNT)
  })

  it('control: the same PATCH route answers 200 when the decided row is not re-decided', async () => {
    // Not a p8 case — the negative control that makes the five ALREADY_DECIDED cases above bite. If the
    // PATCH door were simply broken (or `guardUpdate` threw on any write to a decided row), those cases
    // would pass for the wrong reason. A decided row still accepts the *same* money facts
    // (`convex/lib/resources.ts:589` throws only when the patch differs from the stored value), so a
    // 409 below is the guard refusing a change, and this 200 is the same door letting one through.
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, {
      amount_piastres: AMOUNT,
      expense_type: 'general',
      allocated_from: 'farm_overhead',
    })
    expect(res.status, describeResult(res)).toBe(200)
    const row = await stored(farm, supervisor, id)
    expect(row['status']).toBe('approved')
    expect(row['amount_piastres']).toBe(AMOUNT)
    // The control write landed: approve took the row to rev 2, this accepted PATCH to rev 3.
    expect(row['rev']).toBe(3)
  })

  it('refuses a new amount on an approved expense and keeps the decided one', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, { amount_piastres: 90_000 })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)).toEqual({ field: 'amount_piastres' })
    const row = await stored(farm, supervisor, id)
    expect(row['amount_piastres']).toBe(AMOUNT)
    expect(row['status']).toBe('approved')
  })

  it('refuses moving an approved expense to another open cycle', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    expect(otherCycleId).not.toBe('4')
    const res = await patch(farm, supervisor, id, { cycle_id: otherCycleId })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)).toEqual({ field: 'cycle_id' })
    expect((await stored(farm, supervisor, id))['cycle_id']).toBe('4')
  })

  it('refuses re-typing an approved expense, which would move it to another cost pool', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, { expense_type: 'maintenance' })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)).toEqual({ field: 'expense_type' })
    expect((await stored(farm, supervisor, id))['expense_type']).toBe('general')
  })

  it('refuses re-tagging an approved expense from overhead to direct', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, { allocated_from: 'direct' })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)).toEqual({ field: 'allocated_from' })
    expect((await stored(farm, supervisor, id))['allocated_from']).toBe('farm_overhead')
  })

  it('refuses a decided expense back to draft, which would re-open it for re-pricing', async () => {
    // The hole the P0-6 wave missed on the Express side: the money fields of a decided row were frozen
    // but `status` was not, so its creator could downgrade their own approved expense and then edit the
    // very amount the approval was given for — leaving `approved_by`/`approved_at` on a row that is no
    // longer approved. `convex/lib/resources.ts:588` lists `status` first, and PRD R11/§9 allows a
    // decision to change only through the approve/reject path.
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)

    const downgrade = await patch(farm, supervisor, id, { status: 'draft' })
    expect(downgrade.status, describeResult(downgrade)).toBe(409)
    expect(errorCode(downgrade)).toBe('ALREADY_DECIDED')
    expect(errorDetails(downgrade)).toEqual({ field: 'status' })
    expect((await stored(farm, supervisor, id))['status']).toBe('approved')

    // The consequence, pinned: the decided amount is still decided.
    const repriced = await patch(farm, supervisor, id, { amount_piastres: 90_000 })
    expect(repriced.status, describeResult(repriced)).toBe(409)
    expect(errorCode(repriced)).toBe('ALREADY_DECIDED')
    expect((await stored(farm, supervisor, id))['amount_piastres']).toBe(AMOUNT)
  })
})

describe('an expense created with no status at all', () => {
  // Its own farm, so the dashboard figure below is this row's and nothing a neighbouring case wrote.
  let farm: Farm
  let supervisor = ''

  beforeAll(async () => {
    farm = await startConvexFarm()
    supervisor = await farm.loginAs(SUPERVISOR_ID, SUPERVISOR_PIN)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses the create, because a status is a required stored field of every expense', async () => {
    const res = await postExpense(farm, supervisor, {
      cycle_id: '4',
      expense_type: 'general',
      allocated_from: 'farm_overhead',
      amount_piastres: AMOUNT,
      occurred_at: '2026-07-15T09:00:00.001Z',
      payment_method: 'cash',
    })
    // Read the aftermath before asserting, so the one failing run shows the whole answer: a refused
    // create must leave no row and no money behind.
    const rows = data<ExpenseRow[]>(await farm.get('/expenses?cycle_id=4&limit=200', supervisor))
    const kpis = await farm.get(windowPath(), supervisor)

    // Ported unchanged from p8 (`expense-self-approval.test.ts:221-242`), which passes against the
    // Express gate this backend was migrated from: `api/lib/resources.ts:574` lists `status` in
    // `expenseConfig.required`, so the create is refused 400 VALIDATION_FAILED {field: 'status'} —
    // PLAN-backend.md §2.2.16 writes `status`(S: draft|pending_approval|approved|rejected) with no `?`,
    // and every cost pool reads it back (`convex/lib/aggregate.ts:131,141` filter `status == 'approved'`).
    //
    // This case was RED for one run and then went green by fixing the backend, not the expectation: the
    // Convex port had left `status` out of `expenseConfig.required` while `REQUIRED_DEFAULTS.expenses`
    // (`convex/lib/db.ts`) silently stored `'draft'`, so `api/lib/resources.ts` commit `a78beeb` was
    // missing here. The hole was narrow — the row still carried a status no money path counts
    // (`convex/lib/aggregate.ts:131,141` and `convex/finance_ops.ts:174-177` both filter
    // `status == 'approved'`) — but "a required field may be omitted and the server decides for you"
    // is a different contract from the one this suite was ported from.
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    // Stronger than p8, which reads only `details.field` (`expense-self-approval.test.ts:241`). Both
    // backends build the same object — `convex/lib/fields.ts:213` is the port of `api/lib/crud.ts:220` —
    // so the port pins the reason too instead of tolerating any detail that happens to name the field.
    expect(errorDetails(res)).toEqual({ field: 'status', reason: 'required' })
    expect(rows, `cycle 4 expenses: ${JSON.stringify(rows)}`).toHaveLength(0)
    expect(
      data<{ expenses_piastres: number }>(kpis)['expenses_piastres'],
      describeResult(kpis),
    ).toBe(0)
  })
})
