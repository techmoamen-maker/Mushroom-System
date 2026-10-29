import { describe, expect, it } from 'vitest'
import {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  hasPermission,
  permissionsFor,
  type Permission,
} from '../../../../api/lib/permissions'
import type { UserRole } from '../../../lib/data/schema/conventions'

/**
 * PLAN-backend.md §4.2 fixes who may do what. Nothing in the repo asserted a single line of it:
 * the matrix is only ever re-typed by hand (`src/test/ui/render.tsx:59-81`) and no test read
 * `ROLE_PERMISSIONS` at all. This table is transcribed from the plan, not from the code — a
 * copy of the code would make the test unable to fail.
 *
 * `expenses.approve` is written «≤ limit» for supervisor, storekeeper and accountant in the plan:
 * the permission is granted, the cap lives in `settings/approval_limits` and is pinned by
 * `approval-limits.test.ts`.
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

describe('the server permission matrix is the one the plan declares', () => {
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
