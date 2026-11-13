import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devPinFor } from '../../../../api/lib/dev-pins'
import {
  addRow,
  data,
  errorCode,
  errorDetails,
  readRev,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * P0-6 — an approval is the server's decision, never the caller's.
 *
 * Three guards hold that line, and until this file none of them had a test that could fail:
 * `expenseConfig.validate` (api/lib/resources.ts) refuses a client write that sets
 * `status: 'approved' | 'rejected'` with 409 FIELD_DERIVED;
 * `derivedExtra: ['approved_by', 'approved_at']` (api/lib/resources.ts) makes the approver
 * identity server-only;
 * `guardUpdate` (api/lib/resources.ts) freezes the money fields of a decided row with
 * 409 ALREADY_DECIDED.
 * Only `POST /expenses/:id/approve` (api/routes/finance.ts:36-92) may decide, and it is the only
 * place the role ceiling is read — which is exactly why a self-approval is an authorization
 * bypass on money (PRD R11/§9, INV-8).
 */

const SUPERVISOR_ID = '3'
const SUPERVISOR_PIN = devPinFor('3')
/** The harness freezes the clock at this instant (`FROZEN_NOW` in farm-harness.ts). */
const APPROVED_AT = '2026-07-18T08:00:00.000Z'
const AMOUNT = 50_000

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

async function postExpense(session: Farm, token: string, body: Record<string, unknown>) {
  keySeq += 1
  return session.request('POST', '/expenses', {
    body,
    token,
    headers: { 'idempotency-key': `expense-self-approval-${String(keySeq)}` },
  })
}

/** A real pending row, created over the API by the same caller who will try to decide it. */
async function createPending(
  session: Farm,
  token: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await postExpense(session, token, expenseBody(overrides))
  if (res.status !== 201) {
    throw new Error(`expense create failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
  return data<{ id: string }>(res).id
}

function approve(session: Farm, token: string, id: string) {
  return session.request('POST', `/expenses/${id}/approve`, {
    body: { decision: 'approve' },
    token,
  })
}

/** PATCH carries the row's current revision, read fresh so no attempt fails on `If-Match` alone. */
async function patch(session: Farm, token: string, id: string, body: Record<string, unknown>) {
  return session.request('PATCH', `/expenses/${id}`, {
    body,
    ifMatch: await readRev(session, 'expenses', id),
    token,
  })
}

function stored(session: Farm, id: string): Promise<Record<string, unknown> | null> {
  return session.repo.get('expenses', id)
}

describe('a client cannot decide an expense through its own collection', () => {
  let farm: Farm
  let supervisor = ''

  beforeAll(async () => {
    farm = await startFarm()
    supervisor = await farm.loginAs(SUPERVISOR_ID, SUPERVISOR_PIN)
    // A second open cycle: the re-parenting test changes `cycle_id`, and a closed or missing
    // target would answer CYCLE_CLOSED / NOT_FOUND before `guardUpdate` ever sees the patch.
    await addRow(farm, 'cycles', '5', {
      cycle_number: 'دورة اختبار',
      variety_id: '1',
      greenhouse_id: '1',
      start_date: '2026-07-18',
      current_phase: 'harvesting',
      status: 'active',
      closed_at: null,
    })
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses a supervisor self-approving an expense on POST /expenses', async () => {
    const res = await postExpense(farm, supervisor, expenseBody({ status: 'approved' }))
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)?.['field']).toBe('status')
  })

  it('refuses a self-approval on PATCH /expenses/:id and leaves the stored row pending', async () => {
    const id = await createPending(farm, supervisor)
    const res = await patch(farm, supervisor, id, { status: 'approved' })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)?.['field']).toBe('status')
    const row = await stored(farm, id)
    expect(row?.['status']).toBe('pending_approval')
    expect(row?.['approved_by']).not.toBe(SUPERVISOR_ID)
  })

  it('refuses a client-supplied approver identity on POST /expenses', async () => {
    const res = await postExpense(farm, supervisor, expenseBody({ approved_by: SUPERVISOR_ID }))
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)?.['field']).toBe('approved_by')
  })

  it('refuses a client-supplied approval timestamp on PATCH /expenses/:id', async () => {
    const id = await createPending(farm, supervisor)
    const res = await patch(farm, supervisor, id, { approved_at: APPROVED_AT })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)?.['field']).toBe('approved_at')
    expect(await stored(farm, id)).not.toHaveProperty('approved_at')
  })

  it('stamps the approver and the approval moment itself on POST /expenses/:id/approve', async () => {
    const id = await createPending(farm, supervisor)
    const res = await approve(farm, supervisor, id)
    expect(res.status).toBe(200)
    const row = await stored(farm, id)
    expect(row?.['status']).toBe('approved')
    expect(row?.['approved_by']).toBe(SUPERVISOR_ID)
    expect(row?.['approved_at']).toBe(APPROVED_AT)
  })

  it('refuses a new amount on an approved expense and keeps the decided one', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, { amount_piastres: 90_000 })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)?.['field']).toBe('amount_piastres')
    const row = await stored(farm, id)
    expect(row?.['amount_piastres']).toBe(AMOUNT)
    expect(row?.['status']).toBe('approved')
  })

  it('refuses moving an approved expense to another open cycle', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, { cycle_id: '5' })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)?.['field']).toBe('cycle_id')
    expect((await stored(farm, id))?.['cycle_id']).toBe('4')
  })

  it('refuses re-typing an approved expense, which would move it to another cost pool', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, { expense_type: 'maintenance' })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)?.['field']).toBe('expense_type')
    expect((await stored(farm, id))?.['expense_type']).toBe('general')
  })

  it('refuses re-tagging an approved expense from overhead to direct', async () => {
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)
    const res = await patch(farm, supervisor, id, { allocated_from: 'direct' })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
    expect(errorDetails(res)?.['field']).toBe('allocated_from')
    expect((await stored(farm, id))?.['allocated_from']).toBe('farm_overhead')
  })

  it('refuses a decided expense back to draft, which would re-open it for re-pricing', async () => {
    // Guards the hole the P0-6 wave missed: `guardUpdate` froze the money fields of a decided row
    //   but not `status` itself, so the creator could downgrade their own approved expense and then
    //   edit the very amount the approval was given for — leaving `approved_by`/`approved_at` on a
    //   row that is no longer approved. PRD R11/§9: a decision changes only through the
    //   approve/reject path. `status` is now the first field in `expenseConfig.guardUpdate`'s list.
    const id = await createPending(farm, supervisor)
    await approve(farm, supervisor, id)

    const downgrade = await patch(farm, supervisor, id, { status: 'draft' })
    expect(downgrade.status).toBe(409)
    expect(errorCode(downgrade)).toBe('ALREADY_DECIDED')
    expect((await stored(farm, id))?.['status']).toBe('approved')

    // The consequence, pinned: the decided amount is still decided.
    const repriced = await patch(farm, supervisor, id, { amount_piastres: 90_000 })
    expect(repriced.status).toBe(409)
    expect(errorCode(repriced)).toBe('ALREADY_DECIDED')
    expect((await stored(farm, id))?.['amount_piastres']).toBe(AMOUNT)
  })

  it('refuses an expense created with no status at all', async () => {
    // `status` is a required stored field of `ExpenseDoc`
    // (src/lib/data/schema/group-finance.ts:50) and every cost pool reads it back
    // (api/lib/aggregate.ts:145,158 filter `status == 'approved'`), yet `expenseConfig.required`
    // (api/lib/resources.ts → `expenseConfig.required`) does not list it. A row written without one spends petty cash
    // while staying invisible to overhead, maintenance and the cycle P&L.
    // DEFECT: api/lib/resources.ts → `expenseConfig.required` — `status` is absent from it, so
    //   POST /api/expenses without a status is accepted and stores an undecided expense that no
    //   approval path or cost pool can ever see. Owner: backend lead.
    //   (Left red: whether a missing status is refused or defaulted server-side is a product call.)
    const res = await postExpense(farm, supervisor, {
      cycle_id: '4',
      expense_type: 'general',
      allocated_from: 'farm_overhead',
      amount_piastres: AMOUNT,
      occurred_at: '2026-07-15T09:00:00.001Z',
      payment_method: 'cash',
    })
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('status')
  })
})
