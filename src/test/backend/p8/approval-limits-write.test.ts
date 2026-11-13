import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { devPinFor, mintDevPin } from '../../../../api/lib/dev-pins'
import {
  addUserWithRole,
  addRow,
  data,
  errorCode,
  errorDetails,
  readRev,
  startFarm,
  type ApiResult,
  type Farm,
} from './farm-harness'

/**
 * The write side of `settings/approval_limits` (`PATCH /api/settings/:key`, `api/routes/admin.ts`).
 *
 * `approval-limits.test.ts` pins what the *reader* does with a bad doc: `finance.ts:49` treats a
 * missing or non-numeric ceiling as 0 for every role but `owner`. That closed half the hole and
 * left the other half open — the route that writes the doc accepted any object at all, so
 * `{supervisor: null}` and `{supervisor: "1000"}` both stored a 200. `PLAN-backend.md:196` fixes
 * the shape: five role keys, `owner: null` meaning unlimited, the other four integer piastres.
 *
 * A ceiling is an authorization decision. It must not be removable, stringifiable or
 * truncatable by a settings write, so the shape is checked on the way in, not repaired on the way
 * out. Each test gets its own farm because every case asserts on the stored doc.
 */

const MONEY_CAP = 10_000_000_000
const SEEDED_SUPERVISOR = 200_000
const SEEDED_STOREKEEPER = 200_000

// The storekeeper is created by this test, so its PIN is minted at runtime (never a literal).
const STOREKEEPER_PIN = mintDevPin()

function expense(id: string, amount: number): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    allocated_from: 'farm_overhead',
    amount_piastres: amount,
    occurred_at: '2026-07-15T09:00:00.000Z',
    payment_method: 'cash',
    status: 'pending_approval',
    petty_cash_id: null,
    supplier_id: null,
    approved_by: null,
    approved_at: null,
    note: null,
    receipt_url: null,
  }
}

describe('PATCH /settings/approval_limits validates the doc it writes', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
  })

  afterEach(async () => {
    await farm.close()
  })

  async function patchLimits(body: unknown): Promise<ApiResult> {
    const rev = await readRev(farm, 'settings', 'approval_limits')
    return farm.request('PATCH', '/settings/approval_limits', { body, ifMatch: rev })
  }

  async function storedCeiling(role: string): Promise<unknown> {
    const doc = await farm.repo.get('settings', 'approval_limits')
    return doc?.[role]
  }

  it('refuses to null out a capped role and leaves the ceiling it was given', async () => {
    const res = await patchLimits({ supervisor: null })
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('supervisor')
    expect(await storedCeiling('supervisor')).toBe(SEEDED_SUPERVISOR)
  })

  it('refuses a string ceiling, the value that used to store and then deny a real approval', async () => {
    const res = await patchLimits({ supervisor: '200000' })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('supervisor')
    expect(await storedCeiling('supervisor')).toBe(SEEDED_SUPERVISOR)
  })

  it('refuses a fractional ceiling: piastres are integers', async () => {
    const res = await patchLimits({ accountant: 1000.5 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('accountant')
  })

  it('refuses a negative ceiling', async () => {
    const res = await patchLimits({ storekeeper: -1 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('storekeeper')
  })

  it('refuses a ceiling past the money cap', async () => {
    const res = await patchLimits({ supervisor: MONEY_CAP + 1 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('supervisor')
  })

  it('refuses a field that is not a role ceiling', async () => {
    const res = await patchLimits({ supervisor_max: 1000 })
    expect(res.status).toBe(400)
    expect(errorDetails(res)?.['field']).toBe('supervisor_max')
  })

  it('keeps owner as the only role that may be unlimited', async () => {
    const res = await patchLimits({ owner: null })
    expect(res.status).toBe(200)
    expect(await storedCeiling('owner')).toBeNull()
  })

  it('accepts a legitimate retune and the new ceiling binds', async () => {
    const res = await patchLimits({ supervisor: 300_000 })
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res)['supervisor']).toBe(300_000)
    expect(await storedCeiling('supervisor')).toBe(300_000)

    await addRow(farm, 'expenses', 'at-limit', expense('at-limit', 300_000))
    await addRow(farm, 'expenses', 'over-limit', expense('over-limit', 300_001))
    const supervisor = await farm.loginAs('3', devPinFor('3'))
    const approved = await farm.request('POST', '/expenses/at-limit/approve', {
      body: { decision: 'approve' },
      token: supervisor,
    })
    expect(approved.status).toBe(200)
    const refused = await farm.request('POST', '/expenses/over-limit/approve', {
      body: { decision: 'approve' },
      token: supervisor,
    })
    expect(refused.status).toBe(403)
    expect(errorCode(refused)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(errorDetails(refused)?.['limit_piastres']).toBe(300_000)
  })

  it('leaves a capped role capped after a refused write', async () => {
    // The end-to-end consequence, asserted over HTTP with no repo access: the bad write never
    // lands, so the storekeeper still meets the ceiling the seed gave them.
    const refused = await patchLimits({ storekeeper: null })
    expect(refused.status).toBe(400)

    await addRow(farm, 'expenses', 'big-cash', expense('big-cash', 5_000_000))
    const storekeeper = await addUserWithRole(farm, 'أمين المخزن', 'storekeeper', STOREKEEPER_PIN)
    const res = await farm.request('POST', '/expenses/big-cash/approve', {
      body: { decision: 'approve' },
      token: storekeeper,
    })
    expect(res.status).toBe(403)
    expect(errorCode(res)).toBe('APPROVAL_LIMIT_EXCEEDED')
    expect(errorDetails(res)?.['limit_piastres']).toBe(SEEDED_STOREKEEPER)
  })
})
