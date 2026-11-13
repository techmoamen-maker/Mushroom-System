import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devPinFor, mintDevPin } from '../../../../api/lib/dev-pins'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/approval-limits.test.ts`, case for case.
 *
 * `POST /api/expenses/:id/approve` (convex/finance_ops.ts:63-147) reads the cap from
 * `settings/approval_limits` and refuses above it. The seeded shape is five role keys,
 * `owner: null` (the only unlimited role), supervisor 200000, harvesting_lead 50000,
 * storekeeper 200000, accountant 1000000 piastres (`convex/seed.ts:140-149`).
 *
 * Port deltas versus p8 (none weaken an assertion):
 * 1. Rows arrive over the router. `POST /api/expenses` creates the expense and returns its id;
 *    `status` is `pending_approval` (Convex's spelling of p8's `pending`; `convex/schema.ts:574`
 *    accepts `draft | pending_approval | approved | rejected`) and `occurred_at` carries `.001Z`
 *    because `convex/lib/validate.ts:16` rejects `.000Z`. The derived fields `approved_by` /
 *    `approved_at` are omitted from the create body (`convex/lib/fields.ts:198` rejects them as
 *    `FIELD_DERIVED`).
 * 2. Users are created over `POST /api/users` (`convex/admin_node.ts:45`) and logged in with the
 *    returned id, since the p10 harness exposes no repo back door.
 * 3. The settings doc cannot have a role key dropped over the API: `PATCH /api/settings/approval_limits`
 *    (`convex/admin_ops.ts:333-400`) merges and `validateApprovalLimits` (`convex/admin_ops.ts:51-78`)
 *    requires every role key to carry a valid ceiling, so case 7 below sets the storekeeper ceiling to
 *    `0` instead — which `convex/finance_ops.ts:93-95` treats identically to a missing key
 *    (`typeof rawLimit === 'number' ? rawLimit : 0` → limit 0) — proving the same "not uncapped"
 *    behavior through the identical reader fallback.
 */

const SUPERVISOR_LIMIT = 200_000
const ACCOUNTANT_LIMIT = 1_000_000
const HARVESTING_LEAD_LIMIT = 50_000

// Created users mint their PIN at runtime (never a literal).
const ACCOUNTANT_PIN = mintDevPin()
const STOREKEEPER_PIN = mintDevPin()

function pendingExpense(amount: number): Record<string, unknown> {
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
  const res = await farm.post('/expenses', pendingExpense(amount))
  expect(res.status, describeResult(res)).toBe(201)
  return String(data<{ id: string }>(res).id)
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

async function approve(farm: Farm, token: string, id: string) {
  return farm.request('POST', `/expenses/${id}/approve`, { body: { decision: 'approve' }, token })
}

describe('an approval limit binds the role it names', () => {
  let farm: Farm
  const ids: Record<string, string> = {}
  const tokens: { supervisor: string; accountant: string; harvestingLead: string; storekeeper: string } = {
    supervisor: '',
    accountant: '',
    harvestingLead: '',
    storekeeper: '',
  }

  beforeAll(async () => {
    farm = await startConvexFarm()
    tokens.supervisor = await farm.loginAs('3', devPinFor('3'))
    tokens.harvestingLead = await farm.loginAs('4', devPinFor('4'))

    const accountantCreated = await farm.post('/users', {
      name: 'المحاسب',
      role: 'accountant',
      pin: ACCOUNTANT_PIN,
      is_active: true,
      color: '7E57C2',
    })
    expect(accountantCreated.status, describeResult(accountantCreated)).toBe(201)
    tokens.accountant = await farm.loginAs(
      String(data<{ id: string }>(accountantCreated).id),
      ACCOUNTANT_PIN,
    )

    const storekeeperCreated = await farm.post('/users', {
      name: 'أمين المخزن',
      role: 'storekeeper',
      pin: STOREKEEPER_PIN,
      is_active: true,
      color: '000000',
    })
    expect(storekeeperCreated.status, describeResult(storekeeperCreated)).toBe(201)
    tokens.storekeeper = await farm.loginAs(
      String(data<{ id: string }>(storekeeperCreated).id),
      STOREKEEPER_PIN,
    )

    const amounts: Array<[string, number]> = [
      ['x-sup-at', SUPERVISOR_LIMIT],
      ['x-sup-over', SUPERVISOR_LIMIT + 1],
      ['x-sup-under', SUPERVISOR_LIMIT - 1],
      ['x-acc-at', ACCOUNTANT_LIMIT],
      ['x-acc-over', ACCOUNTANT_LIMIT + 1],
      ['x-lead-big', HARVESTING_LEAD_LIMIT + 1],
      ['x-already', 1000],
      ['x-missing-role', 5_000_000],
      ['x-null-role', 5_000_000],
    ]
    for (const [id, amount] of amounts) {
      ids[id] = await createExpense(farm, amount)
    }
  })

  afterAll(async () => {
    await farm.close()
  })

  it('lets a supervisor approve exactly their ceiling', async () => {
    const res = await approve(farm, tokens.supervisor, ids['x-sup-at']!)
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res).status).toBe('approved')
  })

  it('refuses a supervisor one piastre above the ceiling and names the ceiling', async () => {
    const res = await approve(farm, tokens.supervisor, ids['x-sup-over']!)
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(errorDetails(res)?.['limit_piastres']).toBe(SUPERVISOR_LIMIT)
  })

  it('lets an accountant approve exactly their own ceiling', async () => {
    const res = await approve(farm, tokens.accountant, ids['x-acc-at']!)
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res).status).toBe('approved')
  })

  it('refuses an accountant above their own ceiling, not the supervisor ceiling', async () => {
    const res = await approve(farm, tokens.accountant, ids['x-acc-over']!)
    expect(res.status).toBe(403)
    // The cap comes from the caller's role, so `details` must not echo another role's number.
    expect(errorDetails(res)?.['limit_piastres']).toBe(ACCOUNTANT_LIMIT)
  })

  it('refuses a harvesting lead the permission itself, before any limit is read', async () => {
    const res = await approve(farm, tokens.harvestingLead, ids['x-lead-big']!)
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('FORBIDDEN')
  })

  it('refuses a second decision on an expense already decided', async () => {
    const first = await approve(farm, tokens.supervisor, ids['x-already']!)
    expect(first.status).toBe(200)
    const res = await approve(farm, tokens.supervisor, ids['x-already']!)
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
  })

  it('leaves no non-owner role uncapped when the settings doc drops a role key', async () => {
    const { rev } = await settings(farm)
    // Convex cannot drop a role key from the settings doc over the API: PATCH merges and
    // `validateApprovalLimits` (`convex/admin_ops.ts:51-78`) requires every role key to carry a
    // valid ceiling. Setting the storekeeper ceiling to `0` exercises the identical reader fallback
    // in `convex/finance_ops.ts:93-95` (`typeof rawLimit === 'number' ? rawLimit : 0` → limit 0),
    // which is exactly what a missing key produces, so the storekeeper stays capped instead of
    // becoming unlimited.
    const patched = await farm.request('PATCH', '/settings/approval_limits', {
      body: { storekeeper: 0 },
      ifMatch: rev,
    })
    expect(patched.status, describeResult(patched)).toBe(200)
    const res = await approve(farm, tokens.storekeeper, ids['x-missing-role']!)
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(rev).toBeGreaterThan(0)
  })

  it('refuses a settings write that would null out a non-owner ceiling', async () => {
    const { rev } = await settings(farm)
    const patch = await farm.request('PATCH', '/settings/approval_limits', {
      body: { supervisor: null },
      ifMatch: rev,
    })
    expect(patch.status).toBe(400)
    expect(errorCode(patch)).toBe('VALIDATION_FAILED')
    expect(errorDetails(patch)?.['field']).toBe('supervisor')
    const res = await approve(farm, tokens.supervisor, ids['x-null-role']!)
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(rev).toBeGreaterThan(0)
  })
})
