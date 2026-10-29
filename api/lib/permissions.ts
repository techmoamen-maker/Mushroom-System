import type { UserRole } from '../../src/lib/data/schema/conventions'

/**
 * One server-side matrix (PLAN-backend.md §4.2). The token carries the computed
 * list so the client can hide menus, but every request is re-checked here.
 */
export const PERMISSIONS = [
  'cycles.read',
  'cycles.create',
  'cycles.update',
  'cycles.phase',
  'cycles.close',
  'cycles.amend_closed',
  'production.read',
  'production.create',
  'expenses.read',
  'expenses.create',
  'expenses.approve',
  'inventory.read',
  'inventory.issue',
  'inventory.receive',
  'inventory.adjust',
  'sales.read',
  'sales.create',
  'sales.return',
  'payments.create',
  'telemetry.read',
  'telemetry.manual',
  'reports.read',
  'reports.financial',
  'masterdata.read',
  'masterdata.write',
  'users.manage',
  'audit.read',
  'alerts.read',
  'ai.diagnose',
] as const

export type Permission = (typeof PERMISSIONS)[number]

const OWNER: readonly Permission[] = PERMISSIONS

const SUPERVISOR: readonly Permission[] = [
  'cycles.read',
  'cycles.create',
  'cycles.update',
  'cycles.phase',
  'production.read',
  'production.create',
  'expenses.read',
  'expenses.create',
  'expenses.approve',
  'inventory.read',
  'inventory.issue',
  'sales.read',
  'telemetry.read',
  'telemetry.manual',
  'reports.read',
  'masterdata.read',
  'alerts.read',
  'ai.diagnose',
]

const HARVESTING_LEAD: readonly Permission[] = [
  'cycles.read',
  'production.read',
  'production.create',
  'inventory.read',
  'telemetry.read',
  'reports.read',
  'masterdata.read',
  'alerts.read',
]

const STOREKEEPER: readonly Permission[] = [
  'cycles.read',
  'expenses.read',
  'expenses.create',
  'expenses.approve',
  'inventory.read',
  'inventory.issue',
  'inventory.receive',
  'inventory.adjust',
  'reports.read',
  'masterdata.read',
  'masterdata.write',
  'alerts.read',
]

const ACCOUNTANT: readonly Permission[] = [
  'cycles.read',
  'production.read',
  'expenses.read',
  'expenses.create',
  'expenses.approve',
  'inventory.read',
  'sales.read',
  'sales.create',
  'sales.return',
  'payments.create',
  'reports.read',
  'reports.financial',
  'masterdata.read',
  'masterdata.write',
  'audit.read',
  'alerts.read',
]

export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  owner: OWNER,
  supervisor: SUPERVISOR,
  harvesting_lead: HARVESTING_LEAD,
  storekeeper: STOREKEEPER,
  accountant: ACCOUNTANT,
}

export function permissionsFor(role: UserRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]]
}

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission)
}
