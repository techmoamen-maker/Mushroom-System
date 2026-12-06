export const USER_ROLES = [
  'owner',
  'supervisor',
  'harvesting_lead',
  'storekeeper',
  'accountant',
] as const

export type UserRole = (typeof USER_ROLES)[number]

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

export const GRADES = ['A', 'B', 'C'] as const
export const CHAMBER_STATES = [
  'idle',
  'sanitation',
  'incubation',
  'casing',
  'cropping',
  'steam_out',
  'maintenance',
] as const
export const CYCLE_PHASES = [
  'incubation',
  'casing',
  'pinning',
  'harvesting',
  'rest',
  'steam_out',
  'closed',
] as const

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000
/** A trusted device may stay signed in for a month so the app opens with no network. */
export const DEVICE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_LOGIN_ATTEMPTS = 5
export const LOCKOUT_MS = 15 * 60 * 1000
export const LOGIN_RATE_WINDOW_MS = 60 * 1000
export const LOGIN_RATE_LIMIT = 10
export const AUTH_USERS_RATE_LIMIT = 30

export const MONEY_CAP_PIASTRES = 10_000_000_000
export const WEIGHT_CAP_G = 100_000_000
export const DAYS_PER_MONTH = 30
