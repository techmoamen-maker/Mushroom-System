import { CHAMBER_STATES, GRADES, type UserRole } from '../../src/lib/data/schema/conventions'
import { ApiError } from './errors'
import type { ResourceConfig } from './crud'
import {
  bool,
  dateField,
  dateOrNull,
  enumArray,
  enumOf,
  enumOrNull,
  idField,
  idOrNull,
  int,
  intOrNull,
  isoField,
  isoOrNull,
  phaseTemplate,
  text,
  textOrNull,
} from './crud'

const ASSET_TYPES = [
  'ac',
  'generator',
  'filter',
  'cooling_unit',
  'shelving',
  'chamber_structure',
  'other',
] as const
const CUSTOMER_TYPES = ['wholesale', 'supermarket', 'restaurant', 'factory'] as const
const SUPPLIER_TYPES = ['compost', 'spawn', 'casing', 'packaging', 'services', 'other'] as const
const INVENTORY_CATEGORIES = [
  'compost',
  'spawn',
  'casing',
  'packaging',
  'chemical',
  'fuel',
  'spare_part',
  'other',
] as const
const BASE_UNITS = ['kg', 'L', 'piece'] as const
const MOVEMENT_TYPES = ['opening', 'purchase', 'issue', 'return', 'adjustment', 'waste'] as const
const WASTE_CATEGORIES = ['disease', 'mold', 'environmental', 'transport', 'storage', 'other'] as const
const WASTE_SOURCES = ['harvest', 'storage', 'trial', 'return'] as const
const EXPENSE_TYPES = [
  'materials',
  'labour',
  'rent',
  'utilities',
  'maintenance',
  'general',
  'other',
] as const
const ALLOCATED_FROM = ['direct', 'farm_overhead', 'rent', 'depreciation', 'utilities'] as const
const EXPENSE_STATUS = ['draft', 'pending_approval', 'approved', 'rejected'] as const
const PAYMENT_METHODS = ['cash', 'bank', 'cheque'] as const
const TASK_TYPES = ['watering', 'spraying', 'fan_adjust', 'sanitation', 'inspection', 'other'] as const
const PHASES = ['incubation', 'casing', 'pinning', 'harvesting', 'rest', 'steam_out', 'closed'] as const
const UTILITIES = ['electricity', 'water', 'diesel'] as const
const INVOICE_STATUS = ['draft', 'issued', 'partially_paid', 'paid', 'void'] as const
const USER_ROLE_VALUES: readonly UserRole[] = [
  'owner',
  'supervisor',
  'harvesting_lead',
  'storekeeper',
  'accountant',
]

/** PLAN-backend.md §8.3: money ≤ 10^10 piastres, weight ≤ 100,000 kg per row. */
export const MONEY_CAP_PIASTRES = 10_000_000_000
export const WEIGHT_CAP_G = 100_000_000

/**
 * A piastre figure a route derives by multiplying a quantity by a unit cost is still money, so
 * §8.3 bounds the product too. Compared in BigInt because it crosses 2^53 well before either
 * factor is out of range, and `divRound` faults past that rather than refusing the write.
 */
export function derivedValueExceedsMoneyCap(qtyMilli: number, unitPiastres: number): boolean {
  return BigInt(qtyMilli) * BigInt(unitPiastres) > BigInt(MONEY_CAP_PIASTRES) * 1000n
}

export const greenhouseConfig: ResourceConfig = {
  segment: 'greenhouses',
  collection: 'greenhouses',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  ownerOnly: true,
  numericId: true,
  fields: {
    code: text(20),
    name: text(120),
    total_area_cm2: intOrNull(0),
    shelf_area_cm2: intOrNull(0),
    shelf_count: intOrNull(0),
    capacity_qty: intOrNull(0),
    capacity_unit: enumOrNull(['ton', 'bag', 'tray']),
    rent_amount_piastres: intOrNull(0, MONEY_CAP_PIASTRES),
    rent_period: enumOrNull(['monthly', 'annual']),
    is_owned: bool(),
    insulation_efficiency_bp: intOrNull(0, 10000),
    status_override: enumOrNull(CHAMBER_STATES),
  },
  required: ['code', 'name', 'is_owned'],
  filters: {
    is_owned: { field: 'is_owned', op: '==' },
    status_override: { field: 'status_override', op: '==' },
  },
  sortField: 'created_at',
}

export const varietyConfig: ResourceConfig = {
  segment: 'varieties',
  collection: 'varieties',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  numericId: true,
  fields: {
    name: text(120),
    code: textOrNull(40),
    phase_template: phaseTemplate(),
    casing_g_per_m2: intOrNull(0),
    expected_be_bp: intOrNull(0, 100000),
    notes: textOrNull(1000),
  },
  required: ['name', 'phase_template'],
  filters: {},
  sortField: 'created_at',
}

export const partnerConfig: ResourceConfig = {
  segment: 'partners',
  collection: 'partners',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  ownerOnly: true,
  numericId: true,
  fields: {
    name: text(120),
    share_bp: int(0, 10000),
    payout_terms_days: int(0, 365),
    is_active: bool(),
    notes: textOrNull(1000),
  },
  required: ['name', 'share_bp', 'payout_terms_days', 'is_active'],
  filters: { is_active: { field: 'is_active', op: '==' } },
  sortField: 'created_at',
}

export const supplierConfig: ResourceConfig = {
  segment: 'suppliers',
  collection: 'suppliers',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  numericId: true,
  fields: {
    name: text(120),
    type: enumOf(SUPPLIER_TYPES),
    phone: textOrNull(30),
    payment_terms_days: int(0, 365),
    is_active: bool(),
    notes: textOrNull(1000),
  },
  required: ['name', 'type', 'payment_terms_days', 'is_active'],
  filters: { type: { field: 'type', op: '==' }, is_active: { field: 'is_active', op: '==' } },
  sortField: 'created_at',
}

export const customerConfig: ResourceConfig = {
  segment: 'customers',
  collection: 'customers',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  numericId: true,
  fields: {
    name: text(120),
    type: enumOf(CUSTOMER_TYPES),
    phone: textOrNull(30),
    credit_limit_piastres: int(0, MONEY_CAP_PIASTRES),
    payment_terms_days: int(0, 365),
    is_active: bool(),
    notes: textOrNull(1000),
  },
  required: ['name', 'type', 'credit_limit_piastres', 'payment_terms_days', 'is_active'],
  filters: { type: { field: 'type', op: '==' }, is_active: { field: 'is_active', op: '==' } },
  sortField: 'created_at',
}

export const priceListItemConfig: ResourceConfig = {
  segment: 'price-list-items',
  collection: 'price_list_items',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  fields: {
    customer_id: idField(),
    grade: enumOf(GRADES),
    price_piastres: int(0, MONEY_CAP_PIASTRES),
    valid_from: dateField(),
    is_active: bool(),
  },
  required: ['customer_id', 'grade', 'price_piastres', 'valid_from', 'is_active'],
  filters: {
    customer_id: { field: 'customer_id', op: '==' },
    grade: { field: 'grade', op: '==' },
  },
  sortField: 'created_at',
}

export const employeeConfig: ResourceConfig = {
  segment: 'employees',
  collection: 'employees',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  numericId: true,
  fields: {
    name: text(120),
    role_type: enumOf(['fixed', 'harvest', 'supervisor']),
    wage_type: enumOf(['monthly', 'hourly', 'piece']),
    rate_piastres: int(0, MONEY_CAP_PIASTRES),
    chamber_id: idOrNull(),
    phone: textOrNull(30),
    is_active: bool(),
  },
  required: ['name', 'role_type', 'wage_type', 'rate_piastres', 'is_active'],
  filters: {
    role_type: { field: 'role_type', op: '==' },
    is_active: { field: 'is_active', op: '==' },
    chamber_id: { field: 'chamber_id', op: '==' },
  },
  sortField: 'created_at',
}

export const assetConfig: ResourceConfig = {
  segment: 'assets',
  collection: 'assets',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  ownerOnly: true,
  numericId: true,
  fields: {
    asset_type: enumOf(ASSET_TYPES),
    name: text(120),
    chamber_id: idOrNull(),
    purchase_value_piastres: int(0, MONEY_CAP_PIASTRES),
    salvage_value_piastres: int(0, MONEY_CAP_PIASTRES),
    purchase_date: dateField(),
    useful_life_months: int(1, 1200),
    depreciation_method: enumOf(['straight_line', 'none']),
    maintenance_interval_days: intOrNull(0, 3650),
    is_active: bool(),
  },
  required: [
    'asset_type',
    'name',
    'purchase_value_piastres',
    'salvage_value_piastres',
    'purchase_date',
    'useful_life_months',
    'depreciation_method',
    'is_active',
  ],
  filters: {
    asset_type: { field: 'asset_type', op: '==' },
    chamber_id: { field: 'chamber_id', op: '==' },
    is_active: { field: 'is_active', op: '==' },
  },
  sortField: 'created_at',
}

export const maintenanceLogConfig: ResourceConfig = {
  segment: 'maintenance-logs',
  collection: 'maintenance_logs',
  read: 'masterdata.read',
  create: 'masterdata.write',
  update: null,
  remove: 'masterdata.write',
  appendOnly: true,
  fields: {
    asset_id: idField(),
    performed_at: isoField(),
    cost_piastres: int(0, MONEY_CAP_PIASTRES),
    type: enumOf(['preventive', 'corrective']),
    cycle_id: idOrNull(),
    vendor: textOrNull(120),
    note: textOrNull(1000),
  },
  required: ['asset_id', 'performed_at', 'cost_piastres', 'type'],
  filters: {
    asset_id: { field: 'asset_id', op: '==' },
    from: { field: 'performed_at', op: '>=' },
    to: { field: 'performed_at', op: '<=' },
  },
  sortField: 'performed_at',
}

export const deviceConfig: ResourceConfig = {
  segment: 'devices',
  collection: 'devices',
  read: 'telemetry.read',
  // Writes are handled by the device routes so the key is returned exactly once.
  create: null,
  update: null,
  remove: null,
  ownerOnly: true,
  fields: {
    chamber_id: idField(),
    name: text(120),
    is_active: bool(),
    firmware: textOrNull(60),
  },
  required: ['chamber_id', 'name', 'is_active'],
  filters: { chamber_id: { field: 'chamber_id', op: '==' }, is_active: { field: 'is_active', op: '==' } },
  sortField: 'created_at',
  sanitize: (doc) => {
    const out = { ...doc }
    out['key_hash'] = out['key_hash'] === null ? null : '[server-only]'
    return out
  },
}

export const operationalLogConfig: ResourceConfig = {
  segment: 'operational-logs',
  collection: 'operational_logs',
  read: 'cycles.read',
  create: 'production.create',
  update: 'production.create',
  remove: 'cycles.update',
  fields: {
    cycle_id: idField(),
    chamber_id: idField(),
    log_date: dateField(),
    shift: enumOf(['morning', 'evening', 'night']),
    phase: enumOf(PHASES),
    tasks: enumArray(TASK_TYPES),
    notes: textOrNull(2000),
  },
  required: ['cycle_id', 'chamber_id', 'log_date', 'shift', 'phase', 'tasks'],
  filters: {
    cycle_id: { field: 'cycle_id', op: '==' },
    chamber_id: { field: 'chamber_id', op: '==' },
    log_date: { field: 'log_date', op: '==' },
  },
  cycleField: 'cycle_id',
  sortField: 'log_date',
}

export const wasteLogConfig: ResourceConfig = {
  segment: 'waste-logs',
  collection: 'waste_logs',
  read: 'production.read',
  create: 'production.create',
  update: null,
  remove: 'cycles.update',
  fields: {
    cycle_id: idOrNull(),
    chamber_id: idField(),
    category: enumOf(WASTE_CATEGORIES),
    qty_g: int(1, WEIGHT_CAP_G),
    occurred_at: isoField(),
    source: enumOf(WASTE_SOURCES),
    note: textOrNull(1000),
  },
  required: ['chamber_id', 'category', 'qty_g', 'occurred_at', 'source'],
  filters: {
    chamber_id: { field: 'chamber_id', op: '==' },
    cycle_id: { field: 'cycle_id', op: '==' },
    category: { field: 'category', op: '==' },
    from: { field: 'occurred_at', op: '>=' },
    to: { field: 'occurred_at', op: '<=' },
  },
  cycleField: 'cycle_id',
  sortField: 'occurred_at',
}

export const cycleReadConfig: ResourceConfig = {
  segment: 'cycles',
  collection: 'cycles',
  read: 'cycles.read',
  create: null,
  update: null,
  remove: null,
  fields: {},
  required: [],
  filters: {
    greenhouse_id: { field: 'greenhouse_id', op: '==' },
    status: { field: 'status', op: '==' },
    variety_id: { field: 'variety_id', op: '==' },
    from: { field: 'start_date', op: '>=' },
    to: { field: 'start_date', op: '<=' },
  },
  sortField: 'start_date',
}

export const productionConfig: ResourceConfig = {
  segment: 'production',
  collection: 'production',
  read: 'production.read',
  create: 'production.create',
  update: 'production.create',
  remove: 'cycles.update',
  fields: {
    cycle_id: idField(),
    grade: enumOf(GRADES),
    flush_no: int(1, 3),
    harvest_date: dateField(),
    gross_weight_g: int(1, WEIGHT_CAP_G),
    net_weight_g: int(0, WEIGHT_CAP_G),
    worker_id: idField(),
    qty_unit: enumOf(['kg']),
    note: textOrNull(1000),
  },
  required: ['cycle_id', 'grade', 'flush_no', 'harvest_date', 'gross_weight_g', 'net_weight_g', 'worker_id'],
  filters: {
    cycle_id: { field: 'cycle_id', op: '==' },
    grade: { field: 'grade', op: '==' },
    worker_id: { field: 'worker_id', op: '==' },
    harvest_date: { field: 'harvest_date', op: '==' },
  },
  cycleField: 'cycle_id',
  sortField: 'harvest_date',
  updateWindowHours: 24,
  validate: (data) => {
    const gross = data['gross_weight_g']
    const net = data['net_weight_g']
    if (typeof gross === 'number' && typeof net === 'number' && net > gross) {
      throw ApiError.make('VALIDATION_FAILED', {
        field: 'net_weight_g',
        reason: 'must not exceed gross_weight_g',
      })
    }
  },
}

export const chamberPhaseHistoryConfig: ResourceConfig = {
  segment: 'chamber-phase-history',
  collection: 'chamber_phase_history',
  read: 'cycles.read',
  create: null,
  update: null,
  remove: null,
  fields: {},
  required: [],
  filters: {
    chamber_id: { field: 'chamber_id', op: '==' },
    cycle_id: { field: 'cycle_id', op: '==' },
  },
  sortField: 'effective_at',
}

export const inventoryItemConfig: ResourceConfig = {
  segment: 'inventory-items',
  collection: 'inventory_items',
  read: 'inventory.read',
  create: 'masterdata.write',
  update: 'masterdata.write',
  remove: 'masterdata.write',
  numericId: true,
  fields: {
    name: text(120),
    category: enumOf(INVENTORY_CATEGORIES),
    base_unit: enumOf(BASE_UNITS),
    pack_size_milli: intOrNull(0),
    safety_stock_qty: int(0),
    default_unit_cost_piastres: int(0, MONEY_CAP_PIASTRES),
    supplier_id: idOrNull(),
    is_active: bool(),
  },
  required: [
    'name',
    'category',
    'base_unit',
    'safety_stock_qty',
    'default_unit_cost_piastres',
    'is_active',
  ],
  filters: {
    category: { field: 'category', op: '==' },
    is_active: { field: 'is_active', op: '==' },
  },
  sortField: 'created_at',
  derivedExtra: ['qty_on_hand', 'below_safety'],
}

export const inventoryMovementConfig: ResourceConfig = {
  segment: 'inventory-movements',
  collection: 'inventory_movements',
  read: 'inventory.read',
  create: null,
  update: null,
  remove: null,
  fields: {},
  required: [],
  filters: {
    item_id: { field: 'item_id', op: '==' },
    cycle_id: { field: 'cycle_id', op: '==' },
    type: { field: 'type', op: '==' },
    from: { field: 'occurred_at', op: '>=' },
    to: { field: 'occurred_at', op: '<=' },
  },
  sortField: 'occurred_at',
}

export const paymentConfig: ResourceConfig = {
  segment: 'payments',
  collection: 'payments',
  read: 'sales.read',
  create: 'payments.create',
  update: null,
  remove: null,
  appendOnly: true,
  fields: {
    direction: enumOf(['in', 'out']),
    party_type: enumOf(['customer', 'supplier']),
    party_id: idField(),
    invoice_id: idOrNull(),
    expense_id: idOrNull(),
    amount_piastres: int(1, MONEY_CAP_PIASTRES),
    method: enumOf(['cash', 'bank', 'cheque', 'wallet']),
    petty_cash_id: idOrNull(),
    occurred_at: isoField(),
    reference: textOrNull(120),
  },
  required: ['direction', 'party_type', 'party_id', 'amount_piastres', 'method', 'occurred_at'],
  filters: {
    party_id: { field: 'party_id', op: '==' },
    invoice_id: { field: 'invoice_id', op: '==' },
    // PLAN-backend.md §3.5 names this filter `direction`, which is exactly the name the list builder uses
    // for its sort control (`api/lib/pagination.ts:53`), so `?direction=in` was refused as a bad
    // pagination value before the filter was ever read. The stored field is still `direction`.
    payment_direction: { field: 'direction', op: '==' },
    from: { field: 'occurred_at', op: '>=' },
    to: { field: 'occurred_at', op: '<=' },
  },
  sortField: 'occurred_at',
}

export const expenseConfig: ResourceConfig = {
  segment: 'expenses',
  collection: 'expenses',
  read: 'expenses.read',
  create: 'expenses.create',
  update: 'expenses.create',
  remove: 'expenses.create',
  fields: {
    cycle_id: idField(),
    expense_type: enumOf(EXPENSE_TYPES),
    allocated_from: enumOf(ALLOCATED_FROM),
    amount_piastres: int(1, MONEY_CAP_PIASTRES),
    occurred_at: isoField(),
    payment_method: enumOf(PAYMENT_METHODS),
    petty_cash_id: idOrNull(),
    supplier_id: idOrNull(),
    status: enumOf(EXPENSE_STATUS),
    note: textOrNull(1000),
    receipt_url: textOrNull(500),
  },
  required: ['cycle_id', 'expense_type', 'amount_piastres', 'occurred_at', 'payment_method', 'status'],
  filters: {
    cycle_id: { field: 'cycle_id', op: '==' },
    status: { field: 'status', op: '==' },
    expense_type: { field: 'expense_type', op: '==' },
    from: { field: 'occurred_at', op: '>=' },
    to: { field: 'occurred_at', op: '<=' },
  },
  cycleField: 'cycle_id',
  sortField: 'occurred_at',
  // An approval is a server decision: only `POST /expenses/:id/approve` may set it.
  derivedExtra: ['approved_by', 'approved_at'],
  validate: (data) => {
    const status = data['status']
    if (status === 'approved' || status === 'rejected') {
      throw ApiError.make('FIELD_DERIVED', { field: 'status' })
    }
  },
  guardUpdate: (current, patch) => {
    const decided = current['status'] === 'approved' || current['status'] === 'rejected'
    if (!decided) {
      return
    }
    for (const field of ['status', 'amount_piastres', 'cycle_id', 'expense_type', 'allocated_from']) {
      if (patch[field] !== undefined && patch[field] !== current[field]) {
        throw ApiError.make('ALREADY_DECIDED', { field })
      }
    }
  },
}

export const pettyCashConfig: ResourceConfig = {
  segment: 'petty-cash',
  collection: 'petty_cash',
  read: 'expenses.read',
  create: 'expenses.create',
  update: 'expenses.create',
  remove: 'expenses.create',
  fields: {
    name: text(120),
    opening_balance_piastres: int(0, MONEY_CAP_PIASTRES),
    opened_at: dateField(),
    is_active: bool(),
  },
  required: ['name', 'opening_balance_piastres', 'opened_at', 'is_active'],
  filters: { is_active: { field: 'is_active', op: '==' } },
  sortField: 'created_at',
  derivedExtra: ['current_balance_piastres'],
}

export const pettyCashTransferConfig: ResourceConfig = {
  segment: 'petty-cash/transfers',
  collection: 'petty_cash_transfers',
  read: 'expenses.read',
  create: 'expenses.create',
  update: null,
  remove: null,
  appendOnly: true,
  fields: {
    from_account: idField(),
    to_account: idField(),
    amount_piastres: int(1, MONEY_CAP_PIASTRES),
    occurred_at: isoField(),
    reason: text(500),
  },
  required: ['from_account', 'to_account', 'amount_piastres', 'occurred_at', 'reason'],
  filters: {
    from: { field: 'occurred_at', op: '>=' },
    to: { field: 'occurred_at', op: '<=' },
  },
  sortField: 'occurred_at',
}

export const labourEntryConfig: ResourceConfig = {
  segment: 'labour-entries',
  collection: 'labour_entries',
  read: 'production.read',
  create: 'production.create',
  update: null,
  remove: null,
  appendOnly: true,
  fields: {
    employee_id: idField(),
    cycle_id: idOrNull(),
    chamber_id: idField(),
    kind: enumOf(['hourly', 'piece', 'daily']),
    hours_milli: intOrNull(0),
    qty_milli: intOrNull(0),
    amount_piastres: int(0, MONEY_CAP_PIASTRES),
    work_date: dateField(),
    note: textOrNull(1000),
  },
  required: ['employee_id', 'chamber_id', 'kind', 'amount_piastres', 'work_date'],
  filters: {
    cycle_id: { field: 'cycle_id', op: '==' },
    employee_id: { field: 'employee_id', op: '==' },
    work_date: { field: 'work_date', op: '==' },
  },
  cycleField: 'cycle_id',
  sortField: 'work_date',
}

export const payrollEntryConfig: ResourceConfig = {
  segment: 'payroll-entries',
  collection: 'payroll_entries',
  read: 'expenses.read',
  create: 'expenses.create',
  update: 'expenses.create',
  remove: 'expenses.create',
  fields: {
    employee_id: idField(),
    period: text(7),
    amount_piastres: int(1, MONEY_CAP_PIASTRES),
    status: enumOf(['due', 'paid']),
    paid_at: isoOrNull(),
    petty_cash_id: idOrNull(),
  },
  required: ['employee_id', 'period', 'amount_piastres', 'status'],
  filters: {
    period: { field: 'period', op: '==' },
    employee_id: { field: 'employee_id', op: '==' },
    status: { field: 'status', op: '==' },
  },
  sortField: 'period',
}

export const utilityReadingConfig: ResourceConfig = {
  segment: 'utility-readings',
  collection: 'utility_readings',
  read: 'expenses.read',
  create: 'expenses.create',
  update: 'expenses.create',
  remove: 'expenses.create',
  fields: {
    chamber_id: idField(),
    utility: enumOf(UTILITIES),
    period: text(7),
    qty_milli: int(0),
    unit: text(20),
    amount_piastres: int(0, MONEY_CAP_PIASTRES),
    meter_id: textOrNull(60),
  },
  required: ['chamber_id', 'utility', 'period', 'qty_milli', 'unit', 'amount_piastres'],
  filters: {
    chamber_id: { field: 'chamber_id', op: '==' },
    period: { field: 'period', op: '==' },
  },
  sortField: 'period',
}

export const invoiceReadConfig: ResourceConfig = {
  segment: 'invoices',
  collection: 'invoices',
  read: 'sales.read',
  create: null,
  update: null,
  remove: null,
  fields: {},
  required: [],
  filters: {
    customer_id: { field: 'customer_id', op: '==' },
    status: { field: 'status', op: '==' },
    from: { field: 'issued_at', op: '>=' },
    to: { field: 'issued_at', op: '<=' },
  },
  sortField: 'issued_at',
  derivedExtra: ['total_piastres', 'paid_piastres', 'outstanding_piastres'],
}

export const transactionReadConfig: ResourceConfig = {
  segment: 'transactions',
  collection: 'transactions',
  read: 'sales.read',
  create: null,
  update: null,
  remove: null,
  fields: {},
  required: [],
  filters: {
    invoice_id: { field: 'invoice_id', op: '==' },
    cycle_id: { field: 'cycle_id', op: '==' },
    grade: { field: 'grade', op: '==' },
    customer_id: { field: 'customer_id', op: '==' },
  },
  sortField: 'created_at',
}

export const auditLogConfig: ResourceConfig = {
  segment: 'audit-log',
  collection: 'audit_log',
  read: 'audit.read',
  create: null,
  update: null,
  remove: null,
  fields: {},
  required: [],
  filters: {
    collection: { field: 'collection', op: '==' },
    doc_id: { field: 'doc_id', op: '==' },
    actor_user_id: { field: 'actor_user_id', op: '==' },
    from: { field: 'at', op: '>=' },
    to: { field: 'at', op: '<=' },
  },
  sortField: 'at',
}

export const sensorReadingConfig: ResourceConfig = {
  segment: 'sensor-readings',
  collection: 'sensor_readings',
  read: 'telemetry.read',
  create: null,
  update: null,
  remove: null,
  fields: {},
  required: [],
  filters: {
    chamber_id: { field: 'chamber_id', op: '==' },
    metric: { field: 'metric', op: '==' },
    from: { field: 'recorded_at', op: '>=' },
    to: { field: 'recorded_at', op: '<=' },
  },
  sortField: 'recorded_at',
}

export const MASTER_DATA_RESOURCES: readonly ResourceConfig[] = [
  greenhouseConfig,
  varietyConfig,
  partnerConfig,
  supplierConfig,
  customerConfig,
  priceListItemConfig,
  employeeConfig,
  assetConfig,
  maintenanceLogConfig,
  deviceConfig,
]

export const OPERATIONS_RESOURCES: readonly ResourceConfig[] = [
  productionConfig,
  operationalLogConfig,
  wasteLogConfig,
  chamberPhaseHistoryConfig,
]

export const INVENTORY_RESOURCES: readonly ResourceConfig[] = [
  inventoryItemConfig,
  inventoryMovementConfig,
]

export const FINANCE_RESOURCES: readonly ResourceConfig[] = [
  paymentConfig,
  expenseConfig,
  pettyCashTransferConfig,
  pettyCashConfig,
  labourEntryConfig,
  payrollEntryConfig,
  utilityReadingConfig,
]

export const SALES_READ_RESOURCES: readonly ResourceConfig[] = [invoiceReadConfig, transactionReadConfig]

export const READ_ONLY_RESOURCES: readonly ResourceConfig[] = [auditLogConfig, sensorReadingConfig]

export { INVOICE_STATUS, MOVEMENT_TYPES, USER_ROLE_VALUES, BASE_UNITS, INVENTORY_CATEGORIES }
