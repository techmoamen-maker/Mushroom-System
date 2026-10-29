export * from './conventions'
export * from './group-identity'
export * from './group-farm'
export * from './group-cycles'
export * from './group-inventory'
export * from './group-finance'
export * from './group-telemetry'

export const COLLECTION_NAMES = [
  'users',
  'sessions',
  'auth_attempts',
  'audit_log',
  'settings',
  'meta',
  'idempotency_keys',
  'devices',
  'greenhouses',
  'varieties',
  'partners',
  'suppliers',
  'customers',
  'price_list_items',
  'employees',
  'cycles',
  'chamber_phase_history',
  'operational_logs',
  'production',
  'waste_logs',
  'inventory_items',
  'inventory_movements',
  'invoices',
  'transactions',
  'payments',
  'expenses',
  'petty_cash',
  'petty_cash_transfers',
  'labour_entries',
  'payroll_entries',
  'utility_readings',
  'assets',
  'maintenance_logs',
  'sensor_readings',
] as const

export type CollectionName = (typeof COLLECTION_NAMES)[number]
export type SettingsDocId = 'app' | 'approval_limits' | 'thresholds' | 'allocation'
export type MetaDocId = 'counters' | 'schema'

export const DERIVED_FIELDS: Partial<Record<CollectionName, readonly string[]>> = {
  greenhouses: ['status', 'annual_rent_piastres', 'utilization_rate_bp', 'current_phase'],
  cycles: [
    'elapsed_days',
    'schedule',
    'total_harvest_g',
    'be_bp',
    'net_profit_piastres',
    'cost_per_kg_piastres',
  ],
  petty_cash: ['current_balance_piastres'],
  inventory_items: ['qty_on_hand', 'below_safety'],
  invoices: ['total_piastres', 'paid_piastres', 'outstanding_piastres'],
  transactions: ['line_total_piastres'],
  customers: ['outstanding_piastres', 'credit_available_piastres'],
  partners: ['profit_share_piastres'],
  assets: ['monthly_depreciation_piastres', 'book_value_piastres', 'next_maintenance_date'],
}

export const APPEND_ONLY_COLLECTIONS: readonly CollectionName[] = [
  'sensor_readings',
  'inventory_movements',
  'payments',
  'labour_entries',
  'audit_log',
  'chamber_phase_history',
  'auth_attempts',
  'idempotency_keys',
]

export const SYNC_UNSUPPORTED: readonly CollectionName[] = ['auth_attempts', 'idempotency_keys', 'meta']
