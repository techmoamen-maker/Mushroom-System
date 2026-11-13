import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { devPinFor, mintDevPin } from '../../../../api/lib/dev-pins'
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
 * The Convex twin of `src/test/backend/p8/approval-limits-write.test.ts`, case for case.
 *
 * `PATCH /api/settings/approval_limits` (`convex/admin_ops.ts:333-400`) runs
 * `validateApprovalLimits` (`convex/admin_ops.ts:51-78`) when `key === 'approval_limits'`, before
 * the revision check — Express order NOT_FOUND → validate → rev CONFLICT
 * (`api/routes/admin.ts:248-250`). Every role key must be an integer `>= 0` within
 * `MONEY_CAP_PIASTRES` (`convex/lib/resources.ts:62`), and only `owner` may be `null`.
 *
 * Port deltas versus p8 (none weaken an assertion):
 * 1. The rev is read over `GET /api/settings` (`convex/admin_ops.ts:309-331`), which returns the
 *    `approval_limits` doc including its `rev`; p8 read it through the repo.
 * 2. The storekeeper user is created over `POST /api/users` (`convex/admin_node.ts:45`) and logged
 *    in with the returned id; the p10 harness exposes no repo back door.
 * 3. The approve decision goes through `POST /api/expenses/:id/approve`; the expense is created
 *    over `POST /api/expenses` with `status: 'pending_approval'` (Convex's spelling of p8's
 *    `pending`) and a `.001Z` instant.
 */

const MONEY_CAP = 10_000_000_000
const SEEDED_SUPERVISOR = 200_000
const SEEDED_STOREKEEPER = 200_000

// The storekeeper is created by this test, so its PIN is minted at runtime (never a literal).
const STOREKEEPER_PIN = mintDevPin()

interface ExpenseRow extends Record<string, unknown> {
  id: string
  status: string
}

function expense(amount: number): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    allocated_from: 'farm_overhead',
    amount_piastres: amount,
    occurred_at: '2026-07-15T09:00:00.001Z',
    payment_method: 'cash',
    status: 'pending_approval',
    petty_cash_id: null,
    supplier_id: null,
    note: null,
    receipt_url: null,
  }
}

async function createExpense(farm: Farm, amount: number): Promise<string> {
  const res = await farm.post('/expenses', expense(amount))
  expect(res.status, describeResult(res)).toBe(201)
  return String(data<ExpenseRow>(res).id)
}

async function settings(farm: Farm): Promise<{ rev: number; limits: Record<string, unknown> }> {
  const res = await farm.get('/settings')
  expect(res.status, describeResult(res)).toBe(200)
  const body = data<Record<string, unknown>>(res)
  const section = body['approval_limits']
  if (typeof section !== 'object' || section === null) {
    throw new Error(`GET /settings returned no approval_limits object: ${describeResult(res)}`)
  }
  const limits = section as Record<string, unknown>
  const revRaw = limits['rev']
  if (typeof revRaw !== 'number') {
    throw new Error(`approval_limits.rev is not a number: ${describeResult(res)}`)
  }
  return { rev: revRaw, limits }
}

async function storedCeiling(farm: Farm, role: string): Promise<unknown> {
  const { limits } = await settings(farm)
  return limits[role]
}

async function patchLimits(farm: Farm, body: unknown): Promise<ApiResult> {
  const { rev } = await settings(farm)
  return farm.request('PATCH', '/settings/approval_limits', { body, ifMatch: rev })
}

async function approve(farm: Farm, token: string, id: string) {
  return farm.request('POST', `/expenses/${id}/approve`, { body: { decision: 'approve' }, token })
}

describe('PATCH /settings/approval_limits validates the doc it writes', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startConvexFarm()
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses to null out a capped role and leaves the ceiling it was given', async () => {
    const res = await patchLimits(farm, { supervisor: null })
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('supervisor')
    expect(await storedCeiling(farm, 'supervisor')).toBe(SEEDED_SUPERVISOR)
  })

  it('refuses a string ceiling, the value that used to store and then deny a real approval', async () => {
    const res = await patchLimits(farm, { supervisor: '200000' })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('supervisor')
    expect(await storedCeiling(farm, 'supervisor')).toBe(SEEDED_SUPERVISOR)
  })

  it('refuses a fractional ceiling: piastres are integers', async () => {
    const res = await patchLimits(farm, { accountant: 1000.5 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('accountant')
  })

  it('refuses a negative ceiling', async () => {
    const res = await patchLimits(farm, { storekeeper: -1 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('storekeeper')
  })

  it('refuses a ceiling past the money cap', async () => {
    const res = await patchLimits(farm, { supervisor: MONEY_CAP + 1 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('supervisor')
  })

  it('refuses a field that is not a role ceiling', async () => {
    const res = await patchLimits(farm, { supervisor_max: 1000 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('supervisor_max')
  })

  it('keeps owner as the only role that may be unlimited', async () => {
    const res = await patchLimits(farm, { owner: null })
    expect(res.status).toBe(200)
    expect(await storedCeiling(farm, 'owner')).toBeNull()
  })

  it('accepts a legitimate retune and the new ceiling binds', async () => {
    const res = await patchLimits(farm, { supervisor: 300_000 })
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res)['supervisor']).toBe(300_000)
    expect(await storedCeiling(farm, 'supervisor')).toBe(300_000)

    const atLimit = await createExpense(farm, 300_000)
    const overLimit = await createExpense(farm, 300_001)
    const supervisor = await farm.loginAs('3', devPinFor('3'))
    const approved = await approve(farm, supervisor, atLimit)
    expect(approved.status).toBe(200)
    const refused = await approve(farm, supervisor, overLimit)
    expect(refused.status).toBe(403)
    expect(errorCode(refused)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(errorDetails(refused)?.['limit_piastres']).toBe(300_000)
  })

  it('leaves a capped role capped after a refused write', async () => {
    // The end-to-end consequence, asserted over HTTP with no repo access: the bad write never
    // lands, so the storekeeper still meets the ceiling the seed gave them.
    const refused = await patchLimits(farm, { storekeeper: null })
    expect(refused.status).toBe(400)

    const bigCash = await createExpense(farm, 5_000_000)
    const storekeeperCreated = await farm.post('/users', {
      name: 'أمين المخزن',
      role: 'storekeeper',
      pin: STOREKEEPER_PIN,
      is_active: true,
      color: '000000',
    })
    expect(storekeeperCreated.status, describeResult(storekeeperCreated)).toBe(201)
    const storekeeper = await farm.loginAs(
      String(data<{ id: string }>(storekeeperCreated).id),
      STOREKEEPER_PIN,
    )
    const res = await approve(farm, storekeeper, bigCash)
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(errorDetails(res)?.['limit_piastres']).toBe(SEEDED_STOREKEEPER)
  })
})
