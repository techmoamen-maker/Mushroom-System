import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devPinFor, mintDevPin } from '../../../../api/lib/dev-pins'
import {
  addRow,
  addUserWithRole,
  data,
  errorCode,
  errorDetails,
  readRev,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * `POST /expenses/:id/approve` (api/routes/finance.ts:36-58) reads the cap from
 * `settings/approval_limits` and refuses above it. PLAN-backend.md:196 fixes that doc's shape:
 * five role keys, `owner: null` (the only unlimited role), supervisor 200000,
 * harvesting_lead 50000, storekeeper 200000, accountant 1000000 piastres.
 *
 * The code reads `limits[role]` and tests `limit !== null && amount > limit`. For any role whose
 * key is absent or null that is `undefined !== null` → true, and `amount > undefined` → false,
 * so the role becomes unlimited. Nothing validates the doc's shape on the way in.
 */

const SUPERVISOR_LIMIT = 200_000
const ACCOUNTANT_LIMIT = 1_000_000

// Created users mint their PIN at runtime (never a literal).
const ACCOUNTANT_PIN = mintDevPin()
const STOREKEEPER_PIN = mintDevPin()

function pendingExpense(id: string, amount: number): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    allocated_from: 'farm_overhead',
    amount_piastres: amount,
    occurred_at: '2026-07-15T09:00:00.000Z',
    payment_method: 'cash',
    status: 'pending',
    petty_cash_id: null,
    supplier_id: null,
    approved_by: null,
    approved_at: null,
    note: null,
    receipt_url: null,
  }
}

async function approve(farm: Farm, token: string, id: string) {
  return farm.request('POST', `/expenses/${id}/approve`, {
    body: { decision: 'approve' },
    token,
  })
}

describe('an approval limit binds the role it names', () => {
  const farm: { value: Farm } = { value: undefined as unknown as Farm }
  const tokens: { supervisor: string; accountant: string; harvestingLead: string } = {
    supervisor: '',
    accountant: '',
    harvestingLead: '',
  }

  beforeAll(async () => {
    farm.value = await startFarm()
    tokens.supervisor = await farm.value.loginAs('3', devPinFor('3'))
    tokens.harvestingLead = await farm.value.loginAs('4', devPinFor('4'))
    tokens.accountant = await addUserWithRole(farm.value, 'المحاسب', 'accountant', ACCOUNTANT_PIN)
    const amounts = [
      ['x-sup-at', SUPERVISOR_LIMIT],
      ['x-sup-over', SUPERVISOR_LIMIT + 1],
      ['x-sup-under', SUPERVISOR_LIMIT - 1],
      ['x-acc-at', ACCOUNTANT_LIMIT],
      ['x-acc-over', ACCOUNTANT_LIMIT + 1],
      ['x-lead-big', 50_001],
      ['x-already', 1000],
      ['x-missing-role', 5_000_000],
      ['x-null-role', 5_000_000],
    ] as const
    for (const [id, amount] of amounts) {
      await addRow(farm.value, 'expenses', id, pendingExpense(id, amount))
    }
  })

  afterAll(async () => {
    await farm.value.close()
  })

  it('lets a supervisor approve exactly their ceiling', async () => {
    const res = await approve(farm.value, tokens.supervisor, 'x-sup-at')
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res).status).toBe('approved')
  })

  it('refuses a supervisor one piastre above the ceiling and names the ceiling', async () => {
    const res = await approve(farm.value, tokens.supervisor, 'x-sup-over')
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(errorDetails(res)?.limit_piastres).toBe(SUPERVISOR_LIMIT)
  })

  it('lets an accountant approve exactly their own ceiling', async () => {
    const res = await approve(farm.value, tokens.accountant, 'x-acc-at')
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res).status).toBe('approved')
  })

  it('refuses an accountant above their own ceiling, not the supervisor ceiling', async () => {
    const res = await approve(farm.value, tokens.accountant, 'x-acc-over')
    expect(res.status).toBe(403)
    // The cap comes from the caller's role, so `details` must not echo another role's number.
    expect(errorDetails(res)?.limit_piastres).toBe(ACCOUNTANT_LIMIT)
  })

  it('refuses a harvesting lead the permission itself, before any limit is read', async () => {
    const res = await approve(farm.value, tokens.harvestingLead, 'x-lead-big')
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('FORBIDDEN')
  })

  it('refuses a second decision on an expense already decided', async () => {
    await approve(farm.value, tokens.supervisor, 'x-already')
    const res = await approve(farm.value, tokens.supervisor, 'x-already')
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('ALREADY_DECIDED')
  })

  it('leaves no non-owner role uncapped when the settings doc drops a role key', async () => {
    // Reachable through the import/seed path: a doc that simply lacks `harvesting_lead` or
    // `storekeeper` is accepted by api/routes/admin.ts:189-224 (no shape validation) and by
    // `runSeed` alike. DEFECT: api/routes/finance.ts:45,54 — `amount > undefined` is false, so
    //   a missing key removes the cap instead of refusing. Owner: backend lead.
    const rev = await readRev(farm.value, 'settings', 'approval_limits')
    await farm.value.repo.hardDelete('settings', 'approval_limits')
    await farm.value.repo.create('settings', {
      id: 'approval_limits',
      actor: 'seed',
      data: { owner: null, supervisor: SUPERVISOR_LIMIT, accountant: ACCOUNTANT_LIMIT },
    })
    const storekeeper = await addUserWithRole(farm.value, 'أمين المخزن', 'storekeeper', STOREKEEPER_PIN)
    const res = await approve(farm.value, storekeeper, 'x-missing-role')
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(rev).toBeGreaterThan(0)
  })

  it('refuses a settings write that would null out a non-owner ceiling', async () => {
    // `owner: null` is the documented unlimited role (PLAN-backend.md:196). Nothing ever said a
    // PATCH may hand that status to a role meant to be capped, and before the write gate at
    // `api/routes/admin.ts:39` (`validateApprovalLimits`, called from the settings PATCH at :248) the
    // route accepted any object, so `{supervisor: null}` stored a 200 and leaned on `finance.ts:49`'s
    // read-time fallback. Both halves are pinned now: the write is refused outright, and the ceiling
    // that survives is the one the seed gave. The shape itself — every role, string, fraction,
    // negative, past the cap — is pinned by `approval-limits-write.test.ts`.
    const rev = await readRev(farm.value, 'settings', 'approval_limits')
    const patch = await farm.value.request('PATCH', '/settings/approval_limits', {
      body: { supervisor: null },
      ifMatch: rev,
    })
    expect(patch.status).toBe(400)
    expect(errorCode(patch)).toBe('VALIDATION_FAILED')
    expect(errorDetails(patch)?.['field']).toBe('supervisor')
    const res = await approve(farm.value, tokens.supervisor, 'x-null-role')
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(rev).toBeGreaterThan(0)
  })
})
