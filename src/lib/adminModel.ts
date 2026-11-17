import { parseNumberField } from '@/src/components/primitives/NumberField'
import { COPY } from '@/src/lib/i18n'
import { CYCLE_PHASES, USER_ROLES, type CyclePhase, type UserRole } from '@/src/lib/data/schema/conventions'
import type {
  AppSettingsDoc,
  ApprovalLimitsDoc,
  AuditAction,
  AuditLogDoc,
  DeviceDoc,
  ThresholdsDoc,
  UserDoc,
} from '@/src/lib/data/schema/group-identity'

/**
 * The admin view models (PLAN §4.26–§4.27), typed against the server's own validators:
 * `createUserSchema` / `updateUserSchema` (`api/routes/admin.ts:12-25`), `SETTING_KEYS`
 * (`admin.ts:27`) and `deviceConfig` (`api/lib/resources.ts:300`). A body carries those
 * field names and nothing else, and a patch carries only what the farmer changed.
 */

export type UserRow = UserDoc & { id: string }
export type DeviceRow = DeviceDoc & { id: string }
export type AuditRow = AuditLogDoc & { id: string }

/** The five roles the server accepts — not the chamber states, which share the words. */
export const ASSIGNABLE_ROLES: readonly UserRole[] = USER_ROLES

/**
 * `POST /users` validates the colour as six bare hex digits (`admin.ts:17`), and the seed
 * data stores it that way. `cssColor` adds the `#` at the paint edge.
 */
export const USER_COLORS: readonly string[] = ['8B5CF6', '2563EB', '059669', 'D97706', 'DB2777', '64748B']

/** `pin: z.string().regex(/^\d{4}$/)` — four digits, nothing else. */
export function isPin(text: string): boolean {
  return /^\d{4}$/.test(text)
}

export function roleLabel(role: string): string {
  const known = ASSIGNABLE_ROLES.find((candidate) => candidate === role)
  return known === undefined ? COPY.roles.unknown : COPY.roles[known]
}

export function auditActionLabel(action: string): string {
  const known = (Object.keys(COPY.auditActions) as AuditAction[]).find((candidate) => candidate === action)
  return known === undefined ? action : COPY.auditActions[known]
}

export interface UserDraft {
  name: string
  role: UserRole | ''
  pin: string
  color: string
  isActive: boolean
}

export type UserFieldError = 'name' | 'role' | 'pin' | 'color'

/**
 * `POST /users` requires all five fields, so the form refuses an empty one instead of
 * letting the server answer `VALIDATION_FAILED`. `names` is the list already on the
 * server: two people with the same name would make the lock screen ambiguous.
 */
export function userFieldErrors(draft: UserDraft, names: readonly string[]): Partial<Record<UserFieldError, string>> {
  const errors: Partial<Record<UserFieldError, string>> = {}
  const name = draft.name.trim()
  if (name === '') {
    errors.name = COPY.users.errName
  } else if (names.some((existing) => existing.trim() === name)) {
    errors.name = COPY.users.duplicateName
  }
  if (draft.role === '') {
    errors.role = COPY.users.errRole
  }
  if (!isPin(draft.pin)) {
    errors.pin = COPY.users.errPin
  }
  if (draft.color === '') {
    errors.color = COPY.users.colorChoice
  }
  return errors
}

export function newUserBody(
  draft: UserDraft,
  names: readonly string[] = [],
): { errors: Partial<Record<UserFieldError, string>>; body: Record<string, unknown> | null } {
  const errors = userFieldErrors(draft, names)
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  return {
    errors,
    body: {
      name: draft.name.trim(),
      role: draft.role,
      pin: draft.pin,
      is_active: draft.isActive,
      color: draft.color,
    },
  }
}

export interface UserPatchInput {
  name?: string
  role?: UserRole
  isActive?: boolean
  color?: string
}

/**
 * `updateUserSchema` takes the four writable fields, and `admin.ts:109` rejects a patch that
 * names none of them — so a no-op edit returns null and the screen sends nothing at all.
 */
export function userPatchBody(input: UserPatchInput): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {}
  if (input.name !== undefined && input.name.trim() !== '') {
    patch['name'] = input.name.trim()
  }
  if (input.role !== undefined) {
    patch['role'] = input.role
  }
  if (input.isActive !== undefined) {
    patch['is_active'] = input.isActive
  }
  if (input.color !== undefined && input.color !== '') {
    patch['color'] = input.color
  }
  return Object.keys(patch).length === 0 ? null : patch
}

/** `SETTING_KEYS` (`admin.ts:27`) — the only four keys `PATCH /settings/:key` accepts. */
export const SETTING_KEYS = ['app', 'approval_limits', 'thresholds', 'allocation'] as const
export type SettingKey = (typeof SETTING_KEYS)[number]

/** The server merges the patch and refuses `id`; an unchanged document is an empty patch. */
export function diffPatch(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(after)) {
    if (key === 'id' || key === 'rev') {
      continue
    }
    if (before[key] !== value) {
      patch[key] = value
    }
  }
  return Object.keys(patch).length === 0 ? null : patch
}

export interface AppSettingsDraft {
  creditEnforcement: boolean
  editWindowHours: string
}

export type AppSettingError = 'editWindowHours'

/**
 * Only two fields of `AppSettingsDoc` are the farmer's to choose. `currency`, `timezone`,
 * `write_mode` and `schema_version` are fixed by the server (`COPY.settings.serverFixed`),
 * so they are never sent back.
 */
export function appSettingsBody(
  before: AppSettingsDoc,
  draft: AppSettingsDraft,
): { errors: Partial<Record<AppSettingError, string>>; body: Record<string, unknown> | null } {
  const hours = parseNumberField('count', draft.editWindowHours)
  if (hours === null || hours < 0) {
    return { errors: { editWindowHours: COPY.fields.errCount }, body: null }
  }
  const body = diffPatch(
    {
      credit_enforcement: before.credit_enforcement,
      production_edit_window_hours: before.production_edit_window_hours,
    },
    {
      credit_enforcement: draft.creditEnforcement,
      production_edit_window_hours: hours,
    },
  )
  return { errors: {}, body }
}

export type LimitRoleKey = keyof ApprovalLimitsDoc

/** The roles `api/routes/finance.ts:38` reads a limit for. */
export const LIMIT_ROLES: readonly LimitRoleKey[] = ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant']

export interface LimitsDraft {
  owner: string
  supervisor: string
  harvesting_lead: string
  storekeeper: string
  accountant: string
  /** Only the owner may have no limit at all: `owner: null` is the server's own default. */
  ownerNoLimit: boolean
}

/**
 * A limit is piastres on the wire (`APPROVAL_LIMIT_EXCEEDED` compares `amount_piastres`), so the
 * field is a money field and the text is parsed by the one parser in the codebase. The current
 * figure is shown as text and the field starts empty: a blank field means "leave it alone", so a
 * save never re-sends a limit nobody typed, and no client rounding puts a wrong number in the box.
 */
export function approvalLimitsBody(
  before: ApprovalLimitsDoc,
  draft: LimitsDraft,
): { errors: Partial<Record<LimitRoleKey, string>>; body: Record<string, unknown> | null } {
  const errors: Partial<Record<LimitRoleKey, string>> = {}
  const patch: Record<string, unknown> = {}
  for (const role of LIMIT_ROLES) {
    const text = draft[role].trim()
    if (text === '') {
      continue
    }
    const parsed = parseNumberField('money', text)
    if (parsed === null || parsed < 0) {
      errors[role] = COPY.fields.errMoney
      continue
    }
    if (before[role] !== parsed) {
      patch[role] = parsed
    }
  }
  if (draft.ownerNoLimit && before.owner !== null) {
    patch.owner = null
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  return { errors, body: Object.keys(patch).length === 0 ? null : patch }
}

export interface ThresholdLine {
  phase: CyclePhase
  airMin: number | null
  airMax: number | null
  humidityMin: number | null
  humidityMax: number | null
  co2Max: number | null
}

/**
 * `settings/thresholds` is keyed by phase (`api/routes/telemetry.ts:592`). The order is the
 * schema's own phase order, not a sort of the values, and a phase the document omits is not
 * invented.
 */
export function thresholdLines(thresholds: ThresholdsDoc | undefined): ThresholdLine[] {
  if (thresholds === undefined) {
    return []
  }
  return CYCLE_PHASES.filter((phase) => thresholds[phase] !== undefined).map((phase) => {
    const entry = thresholds[phase] ?? {
      air_temp_min_milli: null,
      air_temp_max_milli: null,
      humidity_min_milli: null,
      humidity_max_milli: null,
      co2_max_milli: null,
    }
    return {
      phase,
      airMin: entry.air_temp_min_milli,
      airMax: entry.air_temp_max_milli,
      humidityMin: entry.humidity_min_milli,
      humidityMax: entry.humidity_max_milli,
      co2Max: entry.co2_max_milli,
    }
  })
}

export interface DeviceDraft {
  chamberId: string
  name: string
  /** The readable id the firmware sends as `deviceId` (`room_1`); optional. */
  deviceCode?: string
}

const DEVICE_CODE_PATTERN = /^[A-Za-z0-9_.:-]{2,40}$/

/** `deviceConfig.required` (`resources.ts:315`) — `is_active` is sent true, the server never guesses it. */
export function deviceBody(draft: DeviceDraft): {
  errors: Partial<Record<'chamberId' | 'name' | 'deviceCode', string>>
  body: Record<string, unknown> | null
} {
  const errors: Partial<Record<'chamberId' | 'name' | 'deviceCode', string>> = {}
  const name = draft.name.trim()
  const code = (draft.deviceCode ?? '').trim()
  if (draft.chamberId === '') {
    errors.chamberId = COPY.cycle.errChamber
  }
  if (name === '') {
    errors.name = COPY.settings.deviceName
  }
  if (code !== '' && !DEVICE_CODE_PATTERN.test(code)) {
    errors.deviceCode = COPY.settings.errDeviceCode
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  // The code is optional: leave it off the wire when the grower has not named the node yet.
  const body: Record<string, unknown> = { chamber_id: draft.chamberId, name, is_active: true }
  if (code !== '') {
    body.device_code = code
  }
  return { errors, body }
}
