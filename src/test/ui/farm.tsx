import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { COPY } from '@/src/lib/i18n'
import { useSession } from '@/src/hooks/useSession'
import { jsonResponse, MockServer } from './mock-server'
import { loginResponse, OWNER_USER } from './render'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import type { EmployeeDoc, SupplierDoc, VarietyDoc } from '@/src/lib/data/schema/group-farm'
import type {
  AllocationSettingsDoc,
  AppSettingsDoc,
  ApprovalLimitsDoc,
  PhaseThresholds,
  ThresholdsDoc,
} from '@/src/lib/data/schema/group-identity'
import type { AuditRow, DeviceRow, UserRow } from '@/src/lib/adminModel'
import type {
  ChamberReportRow,
  CyclePerformance,
  CyclePl,
  SettingsBundle,
  WasteReportRow,
} from '@/src/hooks/api'
import type { PhaseHistoryRow } from '@/src/lib/cycleRules'
import type { ProductionRow, WasteRow } from '@/src/lib/harvestRules'
import type { MovementRow, StockItemRow } from '@/src/lib/inventoryModel'
import type { ExpenseRow, PettyCashRow } from '@/src/lib/expenseModel'
import type { CustomerRow, InvoiceLineRow, InvoiceRow, PaymentRow, PriceRow } from '@/src/lib/salesModel'
import type { FixtureUser } from './render'

/**
 * Shared fixtures for the screen tests. Every number here is a server value the
 * client only displays — nothing in these files computes a total (§FE-5, FE-8).
 */
export const FARM_COLLECTIONS = ['greenhouses', 'varieties', 'cycles', 'chamber_phase_history']
/** The weigh-in sheet reads the two log collections plus the worker list (§4.9). */
export const HARVEST_COLLECTIONS = [...FARM_COLLECTIONS, 'production', 'waste_logs', 'employees']
/** The stock screens read the cached items and movements; `users` names the movement actor (§4.14). */
export const INVENTORY_COLLECTIONS = [...FARM_COLLECTIONS, 'inventory_items', 'inventory_movements', 'suppliers', 'users']
/** The invoice screens: the counterparty, its price list, the document, its lines and its payments (§4.15–4.18). */
export const SALES_COLLECTIONS = [
  ...FARM_COLLECTIONS,
  'customers',
  'price_list_items',
  'invoices',
  'transactions',
  'payments',
]
/** `/expenses` reads the cached entries and the cash boxes that can fund them (§4.19). */
export const EXPENSE_COLLECTIONS = [...FARM_COLLECTIONS, 'expenses', 'petty_cash']

/**
 * The admin screens add no collection: `users`, `settings` and `devices` are not in
 * `SYNC_COLLECTIONS` (`src/lib/data/sync.ts:20`), so they are direct reads and only the
 * chamber picker pulls cached data. A screen that asked `GET /sync/users` would hit the
 * mock's 404 default and fail — which is the point (§4.26–4.27, FE-3).
 */
export const ADMIN_COLLECTIONS = FARM_COLLECTIONS

export function greenhouseRow(overrides: Partial<ChamberRow> = {}): ChamberRow {
  return {
    id: '12',
    code: 'GH01',
    name: 'الصوبة الأولى',
    total_area_cm2: null,
    shelf_area_cm2: 420000,
    shelf_count: null,
    capacity_qty: null,
    capacity_unit: null,
    rent_amount_piastres: null,
    rent_period: null,
    is_owned: true,
    insulation_efficiency_bp: null,
    status_override: null,
    created_at: '2026-09-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-09-01T08:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function varietyRow(): VarietyDoc & { id: string } {
  return {
    id: '7',
    name: 'سينجوين',
    code: 'SG',
    phase_template: [],
    casing_g_per_m2: null,
    expected_be_bp: null,
    notes: null,
    created_at: '2026-09-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-09-01T08:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
  }
}

export function cycleRow(overrides: Partial<CycleRow> = {}): CycleRow {
  return {
    id: '41',
    batch_id: 'GH01-B2026-05',
    cycle_number: '2026-05',
    variety_id: '7',
    greenhouse_id: '12',
    start_date: '2026-10-01',
    setup_mode: 'new',
    current_phase: 'incubation',
    phase_start_date: '2026-10-01',
    active_flush: 1,
    compost_supplier_id: null,
    compost_qty_g: 25000,
    compost_dry_weight_g: null,
    compost_type: null,
    lot_number: null,
    spawn_qty_g: null,
    casing_qty_g: null,
    initial_investment_piastres: null,
    status: 'active',
    closed_at: null,
    closed_by: null,
    close_note: null,
    amended_after_close: false,
    created_at: '2026-10-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-01T08:00:00.000Z',
    updated_by: '1',
    rev: 3,
    deleted_at: null,
    ...overrides,
  }
}

export function historyRow(overrides: Partial<PhaseHistoryRow> = {}): PhaseHistoryRow {
  return {
    id: '9001',
    chamber_id: '12',
    cycle_id: '41',
    from_phase: null,
    to_phase: 'incubation',
    effective_at: '2026-10-02T06:00:00.000Z',
    is_manual_override: false,
    reason: null,
    created_at: '2026-10-02T06:00:00.000Z',
    created_by: '1',
    ...overrides,
  }
}

/** `upsertRecords` speaks the wire shape; a typed fixture is widened here once. */
export function asDoc<T extends object>(row: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row))
}

export function asDocs<T extends object>(...rows: T[]): Array<Record<string, unknown>> {
  return rows.map(asDoc)
}

export function employeeRow(overrides: Partial<EmployeeDoc & { id: string }> = {}): EmployeeDoc & { id: string } {
  return {
    id: '7',
    name: 'عامل الحصاد',
    role_type: 'harvest',
    wage_type: 'piece',
    rate_piastres: 1_500,
    chamber_id: '12',
    phone: null,
    is_active: true,
    created_at: '2026-09-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-09-01T08:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function supplierRow(overrides: Partial<SupplierDoc & { id: string }> = {}): SupplierDoc & { id: string } {
  return {
    id: '4',
    name: 'مورد الكمبوست',
    type: 'compost',
    phone: null,
    payment_terms_days: 15,
    is_active: true,
    notes: null,
    created_at: '2026-09-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-09-01T08:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function stockItemRow(overrides: Partial<StockItemRow> = {}): StockItemRow {
  return {
    id: '31',
    name: 'كومبوست نجيل',
    category: 'compost',
    base_unit: 'kg',
    pack_size_milli: null,
    safety_stock_qty: 5_000,
    default_unit_cost_piastres: 12_000,
    supplier_id: '4',
    is_active: true,
    created_at: '2026-10-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-01T08:00:00.000Z',
    updated_by: '1',
    rev: 2,
    deleted_at: null,
    ...overrides,
  }
}

export function movementRow(overrides: Partial<MovementRow> = {}): MovementRow {
  return {
    id: '77',
    item_id: '31',
    type: 'issue',
    qty_milli: 2_000,
    cycle_id: '41',
    chamber_id: null,
    supplier_id: null,
    unit_cost_piastres: 12_000,
    occurred_at: '2026-10-20T08:00:00.000Z',
    reason: null,
    waste_category: null,
    ref_doc_id: null,
    created_at: '2026-10-20T08:00:00.000Z',
    created_by: '1',
    ...overrides,
  }
}

export function productionRow(overrides: Partial<ProductionRow> = {}): ProductionRow {
  return {
    id: '500',
    cycle_id: '41',
    grade: 'A',
    flush_no: 1,
    harvest_date: '2026-10-27',
    gross_weight_g: 12_500,
    net_weight_g: 11_250,
    worker_id: '7',
    qty_unit: 'kg',
    note: null,
    created_at: '2026-10-27T09:31:00.000Z',
    created_by: '1',
    updated_at: '2026-10-27T09:31:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function wasteLogRow(overrides: Partial<WasteRow> = {}): WasteRow {
  return {
    id: '600',
    cycle_id: '41',
    chamber_id: '12',
    category: 'disease',
    qty_g: 400,
    occurred_at: '2026-10-27T09:30:00.000Z',
    source: 'harvest',
    note: null,
    created_at: '2026-10-27T09:31:00.000Z',
    created_by: '1',
    updated_at: '2026-10-27T09:31:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

/**
 * The F5 fixtures. An invoice row carries no totals: `GET /sync/invoices` stores the raw
 * document (the server gives derived totals to `GET /invoices/:id` only), so a cached row
 * shows «—» until the detail fetches it — these tests prove the screen invents nothing (FE-5).
 */
export function customerRow(overrides: Partial<CustomerRow> = {}): CustomerRow {
  return {
    id: '60',
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: '01000000001',
    credit_limit_piastres: 500_000,
    payment_terms_days: 15,
    is_active: true,
    notes: null,
    created_at: '2026-09-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-09-01T08:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function priceRow(overrides: Partial<PriceRow> = {}): PriceRow {
  return {
    id: '61',
    customer_id: '60',
    grade: 'A',
    price_piastres: 55_000,
    valid_from: '2026-10-01',
    is_active: true,
    created_at: '2026-10-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-01T08:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function invoiceRow(overrides: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    id: '70',
    invoice_no: 'INV-2026-0142',
    customer_id: '60',
    issued_at: '2026-10-24T12:00:00.001Z',
    due_date: '2026-11-08',
    payment_terms_days: 15,
    status: 'issued',
    dispatch_note_no: null,
    notes: null,
    created_at: '2026-10-24T12:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-24T12:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function transactionRow(overrides: Partial<InvoiceLineRow> = {}): InvoiceLineRow {
  return {
    id: '71',
    invoice_id: '70',
    customer_id: '60',
    cycle_id: '41',
    grade: 'A',
    qty_milli: 10_000,
    unit_price_piastres: 55_000,
    is_return: false,
    return_reason: null,
    waste_category: null,
    created_at: '2026-10-24T12:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-24T12:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function paymentRow(overrides: Partial<PaymentRow> = {}): PaymentRow {
  return {
    id: '72',
    direction: 'in',
    party_type: 'customer',
    party_id: '60',
    invoice_id: '70',
    expense_id: null,
    amount_piastres: 30_000,
    method: 'cash',
    petty_cash_id: null,
    occurred_at: '2026-10-25T12:00:00.001Z',
    reference: null,
    created_at: '2026-10-25T12:00:00.000Z',
    created_by: '1',
    ...overrides,
  }
}

export function expenseRow(overrides: Partial<ExpenseRow> = {}): ExpenseRow {
  return {
    id: '80',
    cycle_id: '41',
    expense_type: 'materials',
    allocated_from: 'direct',
    amount_piastres: 42_000,
    occurred_at: '2026-10-23T12:00:00.001Z',
    payment_method: 'cash',
    petty_cash_id: null,
    supplier_id: null,
    status: 'pending_approval',
    approved_by: null,
    approved_at: null,
    note: null,
    receipt_url: null,
    created_at: '2026-10-23T12:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-23T12:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

export function pettyCashRow(overrides: Partial<PettyCashRow> = {}): PettyCashRow {
  return {
    id: '81',
    name: 'خزنة المزرعة',
    opening_balance_piastres: 200_000,
    opened_at: '2026-09-01T08:00:00.000Z',
    is_active: true,
    created_at: '2026-09-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-09-01T08:00:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

/**
 * The F6 fixtures. A report payload is the server's answer, so the numbers below are
 * *deliberately* not internally consistent: `pools` + `fixed_labour_piastres` add to 940 000
 * while `total_cost_piastres` is 870 000 and `net_profit_piastres` is 30 000 off what a phone
 * would work out. Any screen that sums the lines shows a figure that is not on the wire, and
 * the tests read that difference (§FE-5).
 */
export function cyclePlPayload(overrides: Partial<CyclePl> = {}): CyclePl {
  return {
    cycle_id: '41',
    amended: false,
    operating_days: 23,
    initial_investment_piastres: 30_000,
    sales_piastres: 1_200_000,
    pools: {
      materials: 300_000,
      labour: 150_000,
      rent: 200_000,
      utilities: 80_000,
      depreciation: 50_000,
      maintenance: 20_000,
      other: 40_000,
    },
    fixed_labour_piastres: 100_000,
    total_cost_piastres: 870_000,
    net_profit_piastres: 330_000,
    by_grade: [
      { grade: 'A', net_weight_g: 8_000, revenue_piastres: 780_000, cost_per_kg_piastres: 100_000 },
      { grade: 'B', net_weight_g: 3_000, revenue_piastres: 420_000, cost_per_kg_piastres: 120_000 },
    ],
    ...overrides,
  }
}

export function cyclePerformancePayload(overrides: Partial<CyclePerformance> = {}): CyclePerformance {
  return {
    cycle_id: '41',
    amended: false,
    operating_days: 23,
    net_weight_g: 11_000,
    be_bp: 4_200,
    yield_g_per_m2: 2_619,
    total_cost_piastres: 870_000,
    cost_per_kg_piastres: 79_091,
    flushes: [1, 2],
    net_profit_piastres: 330_000,
    ...overrides,
  }
}

export function chamberReportRow(overrides: Partial<ChamberReportRow> = {}): ChamberReportRow {
  return { chamber_id: '12', name: 'الصوبة الأولى', cycles: 3, yield_g: 31_500, waste_g: 1_200, ...overrides }
}

export function wasteReportRow(overrides: Partial<WasteReportRow> = {}): WasteReportRow {
  return { category: 'disease', qty_g: 4_000, ...overrides }
}

/** §4.26 `GET /users` rows: the server strips `pin_hash`, so a fixture carries a hash never sent. */
export function userRow(overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: '1',
    name: 'المالك',
    role: 'owner',
    pin_hash: 'never-on-the-wire',
    is_active: true,
    last_login_at: '2026-10-24T08:00:00.000Z',
    failed_attempts: 0,
    locked_until: null,
    color: '8B5CF6',
    created_at: '2026-09-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-24T08:00:00.000Z',
    updated_by: '1',
    rev: 4,
    deleted_at: null,
    ...overrides,
  }
}

/** `deviceConfig` sanitizes `key_hash` to `'[server-only]'` (`resources.ts:300`), so that is what arrives. */
export function deviceRow(overrides: Partial<DeviceRow> = {}): DeviceRow {
  return {
    id: '70',
    chamber_id: '12',
    name: 'حساس الصوبة الأولى',
    key_hash: '[server-only]',
    is_active: true,
    last_seen_at: '2026-10-24T09:50:00.000Z',
    firmware: '1.4.2',
    created_at: '2026-10-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-24T09:50:00.000Z',
    updated_by: '1',
    rev: 2,
    deleted_at: null,
    ...overrides,
  }
}

export function auditRow(overrides: Partial<AuditRow> = {}): AuditRow {
  return {
    id: '900',
    at: '2026-10-24T09:00:00.000Z',
    actor_user_id: '1',
    action: 'update',
    collection: 'cycles',
    doc_id: '41',
    changes: { current_phase: { from: 'incubation', to: 'casing' } },
    result: 'ok',
    correlation_id: 'corr-test',
    ip_hash: null,
    session_id: null,
    created_at: '2026-10-24T09:00:00.000Z',
    created_by: '1',
    ...overrides,
  }
}

export function appSettingsDoc(overrides: Partial<AppSettingsDoc & { id: string; rev: number }> = {}): AppSettingsDoc & {
  id: string
  rev: number
} {
  return {
    id: 'app',
    rev: 4,
    currency: 'EGP',
    timezone: 'Africa/Cairo',
    credit_enforcement: true,
    production_edit_window_hours: 24,
    write_mode: 'api',
    schema_version: 3,
    ...overrides,
  }
}

export function approvalLimitsDoc(
  overrides: Partial<ApprovalLimitsDoc & { id: string; rev: number }> = {},
): ApprovalLimitsDoc & { id: string; rev: number } {
  return {
    id: 'approval_limits',
    rev: 2,
    owner: null,
    supervisor: 200_000,
    harvesting_lead: 50_000,
    storekeeper: 100_000,
    accountant: 500_000,
    ...overrides,
  }
}

export function phaseThresholds(overrides: Partial<PhaseThresholds> = {}): PhaseThresholds {
  return {
    air_temp_min_milli: 18_000,
    air_temp_max_milli: 24_000,
    humidity_min_milli: 750_000,
    humidity_max_milli: 900_000,
    co2_max_milli: 1_200_000,
    ...overrides,
  }
}

/**
 * `SettingsBundle` types the thresholds document as a phase-keyed map that also carries `id`
 * and `rev`, which no object literal can satisfy (`admin.ts:182` merges them at the top level).
 * `Object.fromEntries` is the same widening `asDoc` uses, so the fixture states the wire shape
 * without asserting a type away.
 */
export function thresholdsDoc(phases: readonly string[] = ['incubation', 'casing', 'harvesting']): ThresholdsDoc {
  return Object.fromEntries(
    phases.map((phase) => [phase, phaseThresholds({ air_temp_min_milli: 18_000, air_temp_max_milli: 24_000 })]),
  )
}

export function allocationDoc(): AllocationSettingsDoc & { id: string; rev: number } {
  return { id: 'allocation', rev: 1, overhead_basis: 'area_days', labour_basis: 'chamber_days', depreciation_basis: 'chamber_days' }
}

export function settingsBundle(overrides: Partial<SettingsBundle> = {}): SettingsBundle {
  return {
    app: appSettingsDoc(),
    approval_limits: approvalLimitsDoc(),
    thresholds: Object.assign(thresholdsDoc(), { id: 'thresholds', rev: 1 }),
    allocation: allocationDoc(),
    ...overrides,
  }
}

/** A mock that answers every read the screens make, so a stray request is a test failure. */
export function farmServer(
  collections: readonly string[] = FARM_COLLECTIONS,
  user: FixtureUser = OWNER_USER,
): MockServer {
  const server = new MockServer()
  for (const collection of collections) {
    server.on('GET', `/api/sync/${collection}`, () =>
      jsonResponse({ data: [], next_cursor: null, server_time: '2026-10-24T10:00:00.000Z' }),
    )
  }
  return server
    .onJson('POST', '/api/auth/login', loginResponse(user))
    .onJson('GET', '/api/alerts', { data: [] })
    .onJson('GET', '/api/inventory/alerts', { data: [] })
}

/** Production mounts these screens only behind `Protected`, so the tests sign in first too. */
export function Authenticated({
  children,
  user = OWNER_USER,
}: {
  children: ReactNode
  user?: FixtureUser
}): React.JSX.Element | null {
  const session = useSession()
  useEffect(() => {
    if (session.user === null) {
      void session.login(user.id, '1234').catch(() => undefined)
    }
  }, [session, user])
  if (session.user === null) {
    return null
  }
  return <>{children}</>
}

/** The required marker is glued to the label text, so a bare label lookup misses. */
export function requiredLabel(text: string): RegExp {
  return new RegExp(`^${text}\\(${COPY.common.required}\\)$`)
}
