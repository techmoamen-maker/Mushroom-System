import type { ApiClient } from '@/src/lib/data/api-client'
import type {
  AppSettingsDoc,
  ApprovalLimitsDoc,
  AuditLogDoc,
  DeviceDoc,
  PhaseThresholds,
  UserDoc,
} from '@/src/lib/data/schema/group-identity'
import type { GreenhouseDoc } from '@/src/lib/data/schema/group-farm'
import type { CycleDoc, ProductionDoc } from '@/src/lib/data/schema/group-cycles'
import type { InventoryMovementDoc } from '@/src/lib/data/schema/group-inventory'
import { USER_ROLES, type CyclePhase, type Grade, type SensorMetric, type UserRole } from '@/src/lib/data/schema/conventions'
import type { InvoiceDoc, PaymentDoc } from '@/src/lib/data/schema/group-finance'
import type { ExpenseDoc } from '@/src/lib/data/schema/group-finance'
import type {
  GrowthStage,
  RoomThresholdDoc,
  SensorReadingDoc,
} from '@/src/lib/data/schema/group-telemetry'

/**
 * Typed reads of the documented contract (`PLAN-backend.md` §3.3/§3.4, verified
 * against `api/routes/*`). Derived numbers (KPIs, P&L, BE, cost/kg, alerts,
 * telemetry buckets) are read-only from the server — never summed in the UI (FE-5).
 */

interface Envelope<T> {
  data: T
}

export interface LockUser {
  id: string
  name: string
  color: string
  /** The functional role drives the FE-3 card grid; `unknown` hides the tag. */
  role: string
}

/**
 * `ApiClient.login` is backend-owned and types the role as `string`, so the role
 * is checked against the enum rather than assumed. An unrecognised role renders as
 * «غير محدد» and keeps the server's `permissions[]` — which is what actually gates
 * the UI.
 */
export type SessionRole = UserRole | 'unknown'

export interface SessionUser {
  id: string
  name: string
  role: SessionRole
  permissions: string[]
  /** Server-derived: false until this user has chosen a PIN at least once. */
  pinChanged: boolean
  /** Server-derived: true if the user must choose a new PIN before any other action. */
  mustChangePin: boolean
}

export function toSessionUser(raw: {
  id: string
  name: string
  role: string
  permissions: string[]
  pin_changed?: boolean
  must_change_pin?: boolean
}): SessionUser {
  const known = USER_ROLES.find((role) => role === raw.role)
  return {
    id: raw.id,
    name: raw.name,
    role: known ?? 'unknown',
    permissions: raw.permissions,
    // Absent only on older fixtures/servers: assume changed so a missing flag never nags.
    pinChanged: raw.pin_changed !== false,
    mustChangePin: raw.must_change_pin === true,
  }
}

export interface DashboardKpis {
  from: string
  to: string
  revenue_piastres: number
  expenses_piastres: number
  margin_piastres: number
  net_weight_g: number
  be_bp: number | null
  cycles: Array<{ cycle_id: string; revenue_piastres: number; expenses_piastres: number; margin_piastres: number }>
}

export type EnvAlert =
  | { type: 'env_deviation'; chamber_id: string; metric: 'air_temp' | 'humidity' | 'co2'; values: [number, number]; limits: { min: number | null; max: number | null } }
  | { type: 'manual_override_present'; chamber_id: string; metric: 'air_temp' | 'humidity' | 'co2'; value_milli: number; recorded_at: string }
  | { type: 'stock_low'; item_id: string; name: string; qty_on_hand: number; safety_stock_qty: number }

export type EnvDeviation = Extract<EnvAlert, { type: 'env_deviation' }>

export interface HarvestForecast {
  kg_24h: number | null
  kg_48h: number | null
  basis_days: number
  confidence: 'low' | 'medium'
  reason?: 'INSUFFICIENT_HISTORY'
}

export interface TelemetryBucket {
  t: string
  min: number
  max: number
  avg: number
  count: number
  manual_count: number
}

export interface TelemetryWindow {
  buckets: TelemetryBucket[]
  limits: PhaseThresholds | null
}

export type LiveMetricKey = 'air_temp' | 'humidity' | 'co2'
export type LiveMetricStatus = 'ok' | 'low' | 'high'
export type LiveRoomStatus = 'ok' | 'warning' | 'no_data'

export interface LiveMetricRange {
  min: number | null
  max: number | null
}

export interface LiveThresholds {
  temperature: LiveMetricRange
  humidity: LiveMetricRange
  co2: LiveMetricRange
}

export interface LiveReading {
  value_milli: number
  recorded_at: string
  quality: string
  source: string
  status: LiveMetricStatus
}

/** `GET /environment/live` — one room's newest reading per metric, already judged by the server. */
export interface LiveRoom {
  chamber_id: string
  code: string | null
  name: string
  cycle_id: string | null
  phase: string | null
  stage: GrowthStage | null
  thresholds: LiveThresholds
  readings: Record<LiveMetricKey, LiveReading | null>
  status: LiveRoomStatus
  last_seen_at: string | null
  online: boolean
  device_count: number
}

export type RoomThresholdRow = RoomThresholdDoc & { id: string }

/** `POST /telemetry/manual` echoes the stored reading, including the server's own quality tag. */
export type ManualReading = SensorReadingDoc & { id: string }

/**
 * The four `/inventory/*` action routes echo the movement they created plus the
 * `value_piastres` the server costed it at (`api/routes/inventory.ts:151`).
 */
export type StockMovement = InventoryMovementDoc & { id: string; value_piastres: number }

export interface CycleSchedule {
  phases: Array<{ phase: string; start_date: string; end_date: string; source: 'template' }>
  next_alert_at: string | null
}

export interface CyclePl {
  cycle_id: string
  amended: boolean
  operating_days: number
  initial_investment_piastres: number | null
  sales_piastres: number
  pools: {
    materials: number
    labour: number
    rent: number
    utilities: number
    depreciation: number
    maintenance: number
    other: number
  }
  fixed_labour_piastres: number
  total_cost_piastres: number
  net_profit_piastres: number
  by_grade: Array<{ grade: Grade; net_weight_g: number; revenue_piastres: number; cost_per_kg_piastres: number }>
}

export interface CyclePerformance {
  cycle_id: string
  amended: boolean
  operating_days: number
  net_weight_g: number
  be_bp: number | null
  be_reason?: 'BE_INPUT_MISSING'
  yield_g_per_m2: number | null
  total_cost_piastres: number
  cost_per_kg_piastres: number
  flushes: number[]
  net_profit_piastres: number
}

export interface ChamberReportRow {
  chamber_id: string
  name: string
  cycles: number
  yield_g: number
  waste_g: number
}

export interface WasteReportRow {
  category: string
  qty_g: number
}

export interface OverheadAllocation {
  period: string
  basis: 'area_days'
  pool_piastres: number
  total_weight: number
  unallocated_piastres: number
  chambers: Array<{
    chamber_id: string
    shelf_area_cm2: number | null
    operating_days: number
    weight: number
    share_piastres: number
  }>
}

export interface StockAlert {
  item_id: string
  name: string
  qty_on_hand: number
  safety_stock_qty: number
  reorder_qty: number
}

export interface ChamberByCode {
  chamber: GreenhouseDoc & { id: string }
  active_cycle: CycleDoc & { id: string } | null
}

/**
 * `GET /settings` returns `{ ...doc, id: key }` (`api/routes/admin.ts:182`), so each document
 * carries its own `rev` — and `PATCH /settings/:key` needs it back as `If-Match`.
 */
export interface SettingsBundle {
  app?: AppSettingsDoc & { id: string; rev: number }
  approval_limits?: ApprovalLimitsDoc & { id: string; rev: number }
  thresholds?: Record<string, PhaseThresholds> & { id: string; rev: number }
  allocation?: { overhead_basis: 'area_days'; labour_basis: 'chamber_days'; depreciation_basis: 'chamber_days' } & { id: string; rev: number }
}

export interface InvoiceWithTotals extends InvoiceDoc {
  id: string
  total_piastres: number
  paid_piastres: number
  outstanding_piastres: number
  lines: Array<{ id: string; line_no: number; cycle_id: string; grade: Grade; qty_milli: number; unit_price_piastres: number; line_total_piastres: number; is_return: boolean }>
}

export interface PaymentOnInvoice {
  id: string
  invoice_id: string
  amount_piastres: number
  invoice: InvoiceWithTotals
}

export interface PettyCashBalance {
  opening_balance_piastres: number
  transfers_in_piastres: number
  transfers_out_piastres: number
  cash_payments_piastres: number
  cash_expenses_piastres: number
  current_balance_piastres: number
}

export interface HealthOk {
  ok: true
  version: string
  time: string
  write_mode: 'api' | 'frozen'
}

export type TelemetryBucketKind = '5m' | '15m' | '1h'

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, String(value))
    }
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

/** `/auth/users` is `{data, refresh_hint_ms}` — lock-screen tiles only. */
export function fetchLockUsers(api: ApiClient): Promise<LockUser[]> {
  return api.get<{ data: LockUser[]; refresh_hint_ms: number }>('/auth/users').then((body) => body.data)
}

export function fetchSession(api: ApiClient): Promise<{ user: SessionUser; expires_at: string }> {
  return api
    .get<Envelope<{ user: { id: string; name: string; role: string; permissions: string[] }; expires_at: string }>>(
      '/auth/session',
    )
    .then((body) => ({ user: toSessionUser(body.data.user), expires_at: body.data.expires_at }))
}

export function fetchHealth(api: ApiClient): Promise<HealthOk> {
  return api.get<Envelope<HealthOk>>('/health').then((body) => body.data)
}

export function fetchKpis(api: ApiClient, from: string, to: string): Promise<DashboardKpis> {
  return api.get<Envelope<DashboardKpis>>(`/dashboard/kpis${query({ from, to })}`).then((body) => body.data)
}

export function fetchForecast(api: ApiClient, chamberId: string): Promise<HarvestForecast> {
  return api.get<Envelope<HarvestForecast>>(`/ai/forecast/harvest${query({ chamber_id: chamberId })}`).then((body) => body.data)
}

/**
 * The dashboard feed: server deviations plus the server's low-stock rows. Two reads,
 * and the stock one is best-effort — a refused section must not blank the whole feed,
 * because the environmental rows are the ones that cost a crop.
 */
export async function fetchAlerts(api: ApiClient): Promise<EnvAlert[]> {
  const env = await fetchEnvAlerts(api)
  const stock = await fetchStockAlerts(api).catch(() => [] as StockAlert[])
  const stockAlerts: EnvAlert[] = stock.map((item) => ({
    type: 'stock_low',
    item_id: item.item_id,
    name: item.name,
    qty_on_hand: item.qty_on_hand,
    safety_stock_qty: item.safety_stock_qty,
  }))
  return [...env, ...stockAlerts]
}

/** `GET /alerts` on its own: the nav dot only needs the chamber deviations (§6.4). */
export function fetchEnvAlerts(api: ApiClient): Promise<EnvDeviation[]> {
  return api.get<Envelope<EnvDeviation[]>>('/alerts').then((body) => body.data)
}

export function fetchStockAlerts(api: ApiClient): Promise<StockAlert[]> {
  return api.get<Envelope<StockAlert[]>>('/inventory/alerts').then((body) => body.data)
}

export function fetchChamberByCode(api: ApiClient, code: string): Promise<ChamberByCode> {
  return api.get<Envelope<ChamberByCode>>(`/chambers/by-code/${encodeURIComponent(code)}`).then((body) => body.data)
}

/** The telemetry route is not enveloped: `{buckets, limits}`. */
export function fetchTelemetry(
  api: ApiClient,
  input: { chamberId: string; metric: SensorMetric; from: string; to: string; bucket: TelemetryBucketKind },
): Promise<TelemetryWindow> {
  return api.get<TelemetryWindow>(
    `/chambers/${encodeURIComponent(input.chamberId)}/telemetry${query({
      metric: input.metric,
      from: input.from,
      to: input.to,
      bucket: input.bucket,
    })}`,
  )
}

/** `GET /environment/live` — the polling feed behind the Live Environment screen. */
export function fetchLiveEnvironment(api: ApiClient): Promise<LiveRoom[]> {
  return api.get<Envelope<LiveRoom[]>>('/environment/live').then((body) => body.data)
}

export function fetchRoomThresholds(api: ApiClient): Promise<RoomThresholdRow[]> {
  return api
    .get<Envelope<RoomThresholdRow[]>>('/room-thresholds')
    .then((body) => body.data)
}

/** `POST /room-thresholds` upserts one (room, stage) row; the server owns the rev. */
export function postRoomThreshold(api: ApiClient, body: Record<string, unknown>): Promise<RoomThresholdRow> {
  return api
    .post<Envelope<RoomThresholdRow>>('/room-thresholds', body)
    .then((response) => response.data)
}

export function fetchSchedule(api: ApiClient, cycleId: string): Promise<CycleSchedule> {
  return api.get<Envelope<CycleSchedule>>(`/cycles/${encodeURIComponent(cycleId)}/schedule`).then((body) => body.data)
}

export function fetchCycle(api: ApiClient, id: string): Promise<CycleDoc & { id: string }> {
  return api.get<Envelope<CycleDoc & { id: string }>>(`/cycles/${encodeURIComponent(id)}`).then((body) => body.data)
}

export function fetchCycleByBatch(api: ApiClient, batchId: string): Promise<CycleDoc & { id: string }> {
  return api.get<Envelope<CycleDoc & { id: string }>>(`/cycles/by-batch/${encodeURIComponent(batchId)}`).then((body) => body.data)
}

export function fetchCyclePl(api: ApiClient, cycleId: string): Promise<CyclePl> {
  return api.get<Envelope<CyclePl>>(`/cycles/${encodeURIComponent(cycleId)}/report/pl`).then((body) => body.data)
}

export function fetchCyclePerformance(api: ApiClient, cycleId: string): Promise<CyclePerformance> {
  return api.get<Envelope<CyclePerformance>>(`/cycles/${encodeURIComponent(cycleId)}/report/performance`).then((body) => body.data)
}

export function fetchChamberReport(api: ApiClient, from?: string, to?: string): Promise<ChamberReportRow[]> {
  return api.get<Envelope<ChamberReportRow[]>>(`/reports/chambers${query({ from, to })}`).then((body) => body.data)
}

export function fetchWasteReport(api: ApiClient, from?: string, to?: string, category?: string): Promise<WasteReportRow[]> {
  return api.get<Envelope<WasteReportRow[]>>(`/reports/waste${query({ from, to, category })}`).then((body) => body.data)
}

export function fetchOverheadAllocation(api: ApiClient, period: string): Promise<OverheadAllocation> {
  return api.get<Envelope<OverheadAllocation>>(`/reports/overhead-allocation${query({ period })}`).then((body) => body.data)
}

export function fetchSettings(api: ApiClient): Promise<SettingsBundle> {
  return api.get<Envelope<SettingsBundle>>('/settings').then((body) => body.data)
}

export function fetchPettyCashBalance(api: ApiClient, id: string): Promise<PettyCashBalance> {
  return api
    .get<Envelope<PettyCashBalance>>(`/petty-cash/${encodeURIComponent(id)}/balance`)
    .then((body) => body.data)
}

export function fetchInvoice(api: ApiClient, id: string): Promise<InvoiceWithTotals> {
  return api.get<Envelope<InvoiceWithTotals>>(`/invoices/${encodeURIComponent(id)}`).then((body) => body.data)
}

export function fetchAuditLog(
  api: ApiClient,
  params: { from?: string; to?: string; cursor?: string },
): Promise<{ rows: Array<AuditLogDoc & { id: string }>; nextCursor: string | null }> {
  return api
    .get<{ data: Array<AuditLogDoc & { id: string }>; next_cursor: string | null }>(
      `/audit-log${query({ ...params, limit: 50 })}`,
    )
    .then((body) => ({ rows: body.data, nextCursor: body.next_cursor }))
}

/** `repo.list` puts `id` on every row (`api/lib/repo/memory.ts:197`), so the device rows are keyed. */
export function fetchDevices(api: ApiClient): Promise<Array<DeviceDoc & { id: string }>> {
  return api.get<{ data: Array<DeviceDoc & { id: string }> }>('/devices').then((body) => body.data)
}

/**
 * `GET /users` (`api/routes/admin.ts:38`) is the admin list: `users.manage`, `pin_hash`
 * stripped, `created_at` ascending, one page of 200. It is *not* a sync collection
 * (`src/lib/data/sync.ts:20`), so this is a direct read — the admin screens show the
 * server's answer or say they cannot get it, and never paint a cached user list.
 */
export function fetchUsers(api: ApiClient): Promise<Array<UserDoc & { id: string }>> {
  return api.get<{ data: Array<UserDoc & { id: string }> }>('/users').then((body) => body.data)
}

/**
 * `POST /users` (`api/routes/admin.ts:63`) is the one write that has to carry a PIN: the
 * server hashes it at rest and never stores what it was given. It is therefore an online
 * action and never an outbox row — `enqueueWrite` would keep the plaintext PIN in the Dexie
 * payload and the cached doc (deviation + Backend ask: a first-login PIN set).
 */
export function postUser(api: ApiClient, body: unknown): Promise<UserDoc & { id: string }> {
  return api.post<Envelope<UserDoc & { id: string }>>('/users', body).then((response) => response.data)
}

export function patchUser(
  api: ApiClient,
  id: string,
  body: Record<string, unknown>,
  rev: number,
): Promise<UserDoc & { id: string }> {
  return api
    .patch<Envelope<UserDoc & { id: string }>>(`/users/${encodeURIComponent(id)}`, body, { ifMatch: rev })
    .then((response) => response.data)
}

export function deleteUser(api: ApiClient, id: string, rev: number): Promise<void> {
  return api.delete<void>(`/users/${encodeURIComponent(id)}`, { ifMatch: rev })
}

export type SettingDoc = Record<string, unknown> & { id: string; rev: number }

/** `PATCH /settings/:key` merges the patch and requires `If-Match` (`admin.ts:189-224`). */
export function patchSetting(api: ApiClient, key: string, body: Record<string, unknown>, rev: number): Promise<SettingDoc> {
  return api
    .patch<Envelope<SettingDoc>>(`/settings/${encodeURIComponent(key)}`, body, { ifMatch: rev })
    .then((response) => response.data)
}

/** `POST /devices` and `/devices/:id/rotate-key` answer with the plaintext key exactly once. */
export interface DeviceWithKey extends DeviceDoc {
  id: string
  device_key: string
}

export function postDevice(api: ApiClient, body: Record<string, unknown>): Promise<DeviceWithKey> {
  return api.post<Envelope<DeviceWithKey>>('/devices', body).then((response) => response.data)
}

export function postDeviceRotateKey(api: ApiClient, id: string): Promise<DeviceWithKey> {
  return api
    .post<Envelope<DeviceWithKey>>(`/devices/${encodeURIComponent(id)}/rotate-key`, {})
    .then((response) => response.data)
}

/**
 * Action endpoints (`POST /cycles/:id/phase`, `/close`, `/amend`,
 * `/inventory/*`, `/invoices`, `/telemetry/manual`, `/expenses/:id/approve`) are
 * not CRUD documents, so the durable outbox cannot carry them — they need
 * connectivity. See PLAN-frontend.md §3.1 and the Backend asks in the phase report.
 */
export function postPhase(
  api: ApiClient,
  cycleId: string,
  body: { to_phase: CyclePhase; is_manual_override: boolean; effective_at?: string; reason?: string },
): Promise<CycleDoc & { id: string }> {
  return api
    .post<Envelope<CycleDoc & { id: string }>>(`/cycles/${encodeURIComponent(cycleId)}/phase`, body)
    .then((response) => response.data)
}

export function postCloseCycle(
  api: ApiClient,
  cycleId: string,
  body: { close_note?: string },
): Promise<CycleDoc & { id: string }> {
  return api
    .post<Envelope<CycleDoc & { id: string }>>(`/cycles/${encodeURIComponent(cycleId)}/close`, body)
    .then((response) => response.data)
}

export function postAmendCycle(
  api: ApiClient,
  cycleId: string,
  body: { reason: string; changes: Array<{ field: string; value: unknown }> },
): Promise<CycleDoc & { id: string }> {
  return api
    .post<Envelope<CycleDoc & { id: string }>>(`/cycles/${encodeURIComponent(cycleId)}/amend`, body)
    .then((response) => response.data)
}

/**
 * `POST /production/bulk` is atomic on the server (`api/routes/production.ts:38`) and
 * takes at most 50 rows. It needs connectivity, so offline harvests go through the
 * outbox as per-row `POST /production` creates instead.
 */
export function postProductionBulk(
  api: ApiClient,
  rows: Array<Record<string, unknown>>,
): Promise<Array<ProductionDoc & { id: string }>> {
  return api
    .post<Envelope<Array<ProductionDoc & { id: string }>>>('/production/bulk', { rows })
    .then((response) => response.data)
}

export function postManualReading(
  api: ApiClient,
  body: {
    chamber_id: string
    metric: SensorMetric
    value_milli: number
    recorded_at: string
    cycle_id?: string
    depth_cm?: number
  },
): Promise<ManualReading> {
  return api
    .post<Envelope<ManualReading>>('/telemetry/manual', body)
    .then((response) => response.data)
}

export function postInvoice(api: ApiClient, body: unknown): Promise<InvoiceWithTotals> {
  return api.post<Envelope<InvoiceWithTotals>>('/invoices', body).then((response) => response.data)
}

export function postInvoicePayment(api: ApiClient, invoiceId: string, body: unknown): Promise<PaymentOnInvoice> {
  return api
    .post<Envelope<PaymentOnInvoice>>(`/invoices/${encodeURIComponent(invoiceId)}/payments`, body)
    .then((response) => response.data)
}

export function postTransactionReturn(api: ApiClient, lineId: string, body: unknown): Promise<PaymentDoc> {
  return api
    .post<Envelope<PaymentDoc>>(`/transactions/${encodeURIComponent(lineId)}/return`, body)
    .then((response) => response.data)
}

/**
 * `DELETE /invoices/:id` (`api/routes/sales.ts:345`) is the void path: it answers 204 and
 * refuses without `If-Match`, so the rev the screen read is the one it must send back.
 */
export function voidInvoice(api: ApiClient, id: string, rev: number): Promise<void> {
  return api.delete<void>(`/invoices/${encodeURIComponent(id)}`, { ifMatch: rev })
}

export function postInventory(
  api: ApiClient,
  kind: 'issue' | 'receive' | 'adjust' | 'waste',
  body: unknown,
): Promise<StockMovement> {
  return api
    .post<Envelope<StockMovement>>(`/inventory/${kind}`, body)
    .then((response) => response.data)
}

export function postExpenseDecision(
  api: ApiClient,
  expenseId: string,
  body: { decision: 'approve' | 'reject'; note?: string },
): Promise<ExpenseDoc & { id: string }> {
  return api
    .post<Envelope<ExpenseDoc & { id: string }>>(`/expenses/${encodeURIComponent(expenseId)}/approve`, body)
    .then((response) => response.data)
}

export function postPinChange(api: ApiClient, body: { current_pin: string; new_pin: string }): Promise<void> {
  return api.post<void>('/auth/pin', body)
}

export function postDiagnose(api: ApiClient, body: unknown): Promise<unknown> {
  return api.post<Envelope<unknown>>('/ai/diagnose', body).then((response) => response.data)
}
