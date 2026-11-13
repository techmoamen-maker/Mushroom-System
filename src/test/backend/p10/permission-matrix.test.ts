import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devPinFor } from '../../../../api/lib/dev-pins'
import {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  hasPermission,
  permissionsFor,
  type Permission,
  type UserRole,
} from '../../../../convex/lib/constants'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  maintenanceExpense,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/permission-matrix.test.ts`. Same table, same oracle, different
 * module: `PLAN-backend.md:676-748` §4.2 fixes who may do what, and `convex/lib/constants.ts:11-127` is
 * the one server-side matrix this backend reads — `requirePermission` in `convex/lib/guards.ts:18` for
 * the specialised routes, `requirePermission` in `convex/data.ts:38` for every generic resource route.
 *
 * The table below is transcribed from the plan, not copied from the code — a copy of the code would make
 * this file unable to fail. `expenses.approve` is written «≤ limit» for supervisor, storekeeper and
 * accountant in the plan: the permission is granted, the cap lives in `settings/approval_limits`
 * (`convex/finance_ops.ts:89-110`) and is pinned by `approval-limits.test.ts`.
 *
 * The second block is the part only this backend can pin, and it is the same matrix read off the wire:
 * the list a session is issued (`convex/auth.ts:50` `publicUser`, from the stored row — never from the
 * body), the refusal a route gives a role that lacks the permission, and the shape of that refusal, which
 * must be a denial and not a partial answer.
 *
 * Seeded roles: `convex/seed.ts:38-43` gives users 1 and 2 `owner`, user 3 `supervisor`, user 4
 * `harvesting_lead`. `storekeeper` and `accountant` are not in the fixture, and minting them would need a
 * PIN outside the harness's documented set, so those two roles are pinned at the matrix level only — the
 * five cases the Express file has, unchanged.
 *
 * Nothing here compares a value to today's date. The token TTL is asserted as the difference of two
 * numbers inside one payload (`exp - iat`), which the real clock cannot move.
 */
const PLAN_MATRIX: Record<Permission, readonly UserRole[]> = {
  'cycles.read': ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'],
  'cycles.create': ['owner', 'supervisor'],
  'cycles.update': ['owner', 'supervisor'],
  'cycles.phase': ['owner', 'supervisor'],
  'cycles.close': ['owner'],
  'cycles.amend_closed': ['owner'],
  'production.read': ['owner', 'supervisor', 'harvesting_lead', 'accountant'],
  'production.create': ['owner', 'supervisor', 'harvesting_lead'],
  'expenses.read': ['owner', 'supervisor', 'storekeeper', 'accountant'],
  'expenses.create': ['owner', 'supervisor', 'storekeeper', 'accountant'],
  'expenses.approve': ['owner', 'supervisor', 'storekeeper', 'accountant'],
  'inventory.read': ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'],
  'inventory.issue': ['owner', 'supervisor', 'storekeeper'],
  'inventory.receive': ['owner', 'storekeeper'],
  'inventory.adjust': ['owner', 'storekeeper'],
  'sales.read': ['owner', 'supervisor', 'accountant'],
  'sales.create': ['owner', 'accountant'],
  'sales.return': ['owner', 'accountant'],
  'payments.create': ['owner', 'accountant'],
  'telemetry.read': ['owner', 'supervisor', 'harvesting_lead'],
  'telemetry.manual': ['owner', 'supervisor'],
  'reports.read': ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'],
  'reports.financial': ['owner', 'accountant'],
  'masterdata.read': ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'],
  'masterdata.write': ['owner', 'storekeeper', 'accountant'],
  'users.manage': ['owner'],
  'audit.read': ['owner', 'accountant'],
  'alerts.read': ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'],
  'ai.diagnose': ['owner', 'supervisor'],
}

const ROLES = ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'] as const

function grantedByPlan(role: UserRole): Permission[] {
  return PERMISSIONS.filter((permission) => PLAN_MATRIX[permission].includes(role))
}

function grantedByCode(role: UserRole): Permission[] {
  return PERMISSIONS.filter((permission) => ROLE_PERMISSIONS[role].includes(permission))
}

describe('the Convex server permission matrix is the one the plan declares', () => {
  it.each(ROLES)('%s holds exactly the permissions PLAN-backend.md §4.2 grants it', (role) => {
    // The declared order is `PERMISSIONS`, so a difference is a real grant/withdrawal and not
    // a re-ordering of the same set.
    expect(grantedByCode(role)).toEqual(grantedByPlan(role))
  })

  it('grants the owner everything there is to grant', () => {
    expect([...ROLE_PERMISSIONS.owner]).toEqual([...PERMISSIONS])
  })

  it('declares every permission the code knows, and no permission the code does not know', () => {
    // A new `Permission` must be assigned in the plan table before this file passes again,
    // which is what keeps an added capability from silently shipping to nobody or to everybody.
    const declared = Object.keys(PLAN_MATRIX).sort()
    const coded = [...PERMISSIONS].sort()
    expect(declared).toEqual(coded)
  })

  it('refuses roles a permission they were never given', () => {
    expect(hasPermission('harvesting_lead', 'expenses.approve')).toBe(false)
    expect(hasPermission('harvesting_lead', 'expenses.read')).toBe(false)
    expect(hasPermission('storekeeper', 'sales.read')).toBe(false)
    expect(hasPermission('supervisor', 'cycles.close')).toBe(false)
    expect(hasPermission('supervisor', 'masterdata.write')).toBe(false)
    expect(hasPermission('accountant', 'production.create')).toBe(false)
    expect(hasPermission('accountant', 'users.manage')).toBe(false)
    expect(hasPermission('owner', 'audit.read')).toBe(true)
  })

  it('hands out a copy, so a caller cannot rewrite the matrix through it', () => {
    const issued = permissionsFor('supervisor')
    issued.push('users.manage')
    issued[0] = 'users.manage'
    expect(permissionsFor('supervisor')).toEqual(grantedByPlan('supervisor'))
    expect(hasPermission('supervisor', 'users.manage')).toBe(false)
  })
})

interface SessionBody {
  user: { id: string; role: UserRole; permissions: Permission[] }
  expires_at: string
}

interface LoginBody {
  token: string
  expires_at: string
  user: { id: string; role: UserRole; permissions: Permission[] }
}

/** `{body}.{signature}` as `convex/lib/token.ts:33` writes it; only the body is read here. */
interface TokenPayload {
  v: number
  sub: string
  role: string
  perms: string[]
  sid: string
  iat: number
  exp: number
}

function tokenPayload(token: string): TokenPayload {
  const body = token.split('.')[0] ?? ''
  return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload
}

/**
 * The same matrix, read off the answers a real session gets. Each refusal below must name the permission
 * the caller lacks (`convex/lib/guards.ts:20` and `convex/data.ts:40` put it in `details`) and must answer
 * nothing else: a 403 that also carried rows would be the partial answer INV-8 forbids.
 */
describe('the matrix a session actually gets from the Convex server', () => {
  let farm: Farm
  let supervisorToken = ''
  let leadToken = ''
  let draftExpenseId = ''

  function expectForbidden(res: ApiResult, permission: Permission): void {
    expect(res.status, describeResult(res)).toBe(403)
    expect(errorCode(res)).toBe('FORBIDDEN')
    expect(errorDetails(res)).toEqual({ permission })
    expect(res.body['data']).toBeUndefined()
    expect(Object.keys(res.body)).toEqual(['error'])
  }

  beforeAll(async () => {
    farm = await startConvexFarm()
    supervisorToken = await farm.loginAs('3', devPinFor('3'))
    leadToken = await farm.loginAs('4', devPinFor('4'))
    const created = await farm.post('/expenses', maintenanceExpense(1000, 'draft', 'matrix-approval'))
    expect(created.status, describeResult(created)).toBe(201)
    draftExpenseId = data<{ id: string }>(created).id
    // The owner spent two of its ten logins-per-minute here (`convex/auth_node.ts:122`, the harness's own
    // login plus this draft's creator is the harness token), so nothing in this file can reach the
    // throttle that `auth-surface.test.ts` pins on purpose.
  }, 30_000)

  afterAll(async () => {
    await farm.close()
  })

  // Budgeted for the starved-fork reason: this case makes a real login (`scryptSync` in a `'use node'`
  // action, `convex/auth_node.ts:166`), as do the two logins in `beforeAll`.
  it('issues each signed-in role exactly the permissions the plan grants it', async () => {
    const owner = data<LoginBody>(
      await farm.request('POST', '/auth/login', { body: { user_id: '1', pin: devPinFor('1') }, token: null }),
    )
    const supervisor = tokenPayload(supervisorToken)
    const lead = tokenPayload(leadToken)
    // The list is what the server computed for the stored role (`convex/lib/token.ts:95` signs
    // `permissionsFor(role)`), so it must equal the plan row for that role and nothing else.
    expect([...owner.user.permissions]).toEqual(grantedByPlan('owner'))
    expect([...supervisor.perms].sort()).toEqual([...grantedByPlan('supervisor')].sort())
    expect([...lead.perms].sort()).toEqual([...grantedByPlan('harvesting_lead')].sort())
    expect(supervisor.role).toBe('supervisor')
    expect(lead.role).toBe('harvesting_lead')
    // 12 h, absolute, no silent renewal (PLAN-backend.md §4.3, `SESSION_TTL_MS` in
    // `convex/lib/constants.ts:149`). `exp - iat` is a difference of two numbers in one payload, so the
    // real clock under `convex-test` cannot move it.
    expect(lead.exp - lead.iat).toBe(12 * 60 * 60)
    expect(owner.user.permissions.length).toBe(PERMISSIONS.length)
  }, 60_000)

  it('answers the session route from the stored row, not from the caller', async () => {
    const session = data<SessionBody>(await farm.get('/auth/session', supervisorToken))
    expect(session.user.id).toBe('3')
    expect(session.user.role).toBe('supervisor')
    expect([...session.user.permissions].sort()).toEqual([...grantedByPlan('supervisor')].sort())
  })

  it('refuses a generic read whose permission the role does not hold', async () => {
    // `convex/lib/resources.ts:549` gates `/expenses` on `expenses.read`, which §4.2 withholds from
    // harvesting_lead; `convex/lib/resources.ts:755` gates `/audit-log` on `audit.read`, withheld from
    // both of these roles.
    expectForbidden(await farm.get('/expenses', leadToken), 'expenses.read')
    expectForbidden(await farm.get('/audit-log', leadToken), 'audit.read')
    expectForbidden(await farm.get('/audit-log', supervisorToken), 'audit.read')
  })

  it('lets the same caller read what the plan does grant it', async () => {
    // The control for the case above: the refusal is about the permission, not about the route or the
    // token. `production.read`, `cycles.read` and `expenses.read` are granted where §4.2 grants them.
    const production = await farm.get('/production', leadToken)
    expect(production.status, describeResult(production)).toBe(200)
    expect(Array.isArray(data(production))).toBe(true)
    const cycles = await farm.get('/cycles', leadToken)
    expect(cycles.status, describeResult(cycles)).toBe(200)
    const expenses = await farm.get('/expenses', supervisorToken)
    expect(expenses.status, describeResult(expenses)).toBe(200)
  })

  it('refuses a specialised write whose permission the role does not hold', async () => {
    // Each of these call sites checks the permission before it looks at the row or the body, so a refusal
    // cannot be talked out of by picking an id that is not there or a body that would not validate:
    // `convex/inventory_ops.ts:277`, `convex/cycles_ops.ts:502`, `convex/finance_ops.ts:77`.
    expectForbidden(
      await farm.post(
        '/inventory/receive',
        {
          item_id: '1',
          qty_milli: 1000,
          unit_cost_piastres: 100000,
          occurred_at: '2026-07-16T08:00:00.001Z',
        },
        { token: supervisorToken },
      ),
      'inventory.receive',
    )
    expectForbidden(
      await farm.post('/cycles/4/close', {}, { token: supervisorToken }),
      'cycles.close',
    )
    expectForbidden(
      await farm.post(
        `/expenses/${draftExpenseId}/approve`,
        { decision: 'approve' },
        { token: leadToken },
      ),
      'expenses.approve',
    )
  })

  it('takes the same decision for a caller that does hold the permission', async () => {
    const approved = await farm.post(`/expenses/${draftExpenseId}/approve`, { decision: 'approve' })
    expect(approved.status, describeResult(approved)).toBe(200)
    expect(data<{ status: string }>(approved).status).toBe('approved')
  })

  it('never lets a caller hand itself a role', async () => {
    // PLAN §4.4: «token minted for `harvesting_lead` claiming `owner` in the body → 403/401, never
    // honoured». Two ways to try it on this backend, both refused:
    // 1. Ask the users route to rewrite the stored role (`convex/admin_ops.ts:139` gates it on
    //    `users.manage`, and `:151` is the only writer of `users.role`).
    expectForbidden(
      await farm.request('PATCH', '/users/3', {
        body: { role: 'owner' },
        ifMatch: 1,
        token: supervisorToken,
      }),
      'users.manage',
    )
    // 2. Forge the role into the token payload and keep the signature (`convex/lib/token.ts:45` compares
    //    the HMAC over the body it was given, so a re-written body is not a credential).
    const parts = leadToken.split('.')
    const forgedPayload = tokenPayload(leadToken)
    const forged = `${Buffer.from(
      JSON.stringify({ ...forgedPayload, role: 'owner', perms: [...PERMISSIONS] }),
      'utf8',
    ).toString('base64url')}.${parts[1] ?? ''}`
    const refused = await farm.request('GET', '/auth/session', { token: forged })
    expect(refused.status).toBe(401)
    expect(errorCode(refused)).toBe('AUTH_REQUIRED')
    expect(refused.body['data']).toBeUndefined()

    const session = data<{ user: { role: string } }>(await farm.get('/auth/session', leadToken))
    expect(session.user.role).toBe('harvesting_lead')
  })
})
