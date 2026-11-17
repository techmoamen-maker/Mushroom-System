import type { AppendOnlyFields, StoredFields, UserRole } from './conventions'

export interface UserDoc extends StoredFields {
  name: string
  role: UserRole
  pin_hash: string | null
  /** Optional: rows seeded before the first-login prompt have no stamp yet. */
  pin_changed_at?: string | null
  is_active: boolean
  last_login_at: string | null
  failed_attempts: number
  locked_until: string | null
  color: string
}

export interface SessionDoc extends StoredFields {
  user_id: string
  issued_at: string
  expires_at: string
  revoked_at: string | null
  ip_hash: string
  ua_hash: string
  last_seen_at: string
}

export type AuthAttemptResult = 'success' | 'invalid_pin' | 'locked' | 'inactive' | 'rate_limited'

export interface AuthAttemptDoc extends AppendOnlyFields {
  user_id: string
  at: string
  result: AuthAttemptResult
  ip_hash: string
  ua_hash: string
  correlation_id: string
}

export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'issue_stock'
  | 'close_cycle'
  | 'amend_closed'
  | 'phase_change'
  | 'move'
  | 'approve'
  | 'void_invoice'
  | 'device_ingest'

export interface AuditLogDoc extends AppendOnlyFields {
  at: string
  actor_user_id: string
  action: AuditAction
  collection: string
  doc_id: string
  changes: Record<string, { from: unknown; to: unknown }>
  result: 'ok' | 'denied' | 'failed'
  correlation_id: string
  ip_hash: string | null
  session_id: string | null
}

export interface AppSettingsDoc {
  currency: 'EGP'
  timezone: 'Africa/Cairo'
  credit_enforcement: boolean
  production_edit_window_hours: number
  write_mode: 'api' | 'frozen'
  schema_version: number
}

export interface ApprovalLimitsDoc {
  owner: number | null
  supervisor: number
  harvesting_lead: number
  storekeeper: number
  accountant: number
}

export interface PhaseThresholds {
  air_temp_min_milli: number | null
  air_temp_max_milli: number | null
  humidity_min_milli: number | null
  humidity_max_milli: number | null
  co2_max_milli: number | null
}

export type ThresholdsDoc = Record<string, PhaseThresholds>

export interface AllocationSettingsDoc {
  overhead_basis: 'area_days'
  labour_basis: 'chamber_days'
  depreciation_basis: 'chamber_days'
}

export type IdempotencyStatus = 'pending' | 'done'

export interface IdempotencyKeyDoc {
  key: string
  request_hash: string
  status: IdempotencyStatus
  response_status: number | null
  response_body: unknown
  correlation_id: string
  created_at: string
  expires_at: string
}

export interface DeviceDoc extends StoredFields {
  chamber_id: string
  name: string
  /** The readable id the firmware sends as `deviceId` (`room_1`); optional on older rows. */
  device_code?: string | null
  key_hash: string | null
  is_active: boolean
  last_seen_at: string | null
  firmware: string | null
}

export interface MetaCountersDoc {
  counters: Record<string, number>
}

export interface MetaSchemaDoc {
  version: number
  applied_at: string
}
