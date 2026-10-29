import type { AppendOnlyFields, CapacityUnit, Grade, StoredFields } from './conventions'

export interface GreenhouseDoc extends StoredFields {
  code: string
  name: string
  total_area_cm2: number | null
  shelf_area_cm2: number | null
  shelf_count: number | null
  capacity_qty: number | null
  capacity_unit: CapacityUnit | null
  rent_amount_piastres: number | null
  rent_period: 'monthly' | 'annual' | null
  is_owned: boolean
  insulation_efficiency_bp: number | null
  status_override: string | null
}

export interface VarietyDoc extends StoredFields {
  name: string
  code: string | null
  phase_template: Array<{ phase: string; min_days: number; max_days: number; default_days: number }>
  casing_g_per_m2: number | null
  expected_be_bp: number | null
  notes: string | null
}

export interface PartnerDoc extends StoredFields {
  name: string
  share_bp: number
  payout_terms_days: number
  is_active: boolean
  notes: string | null
}

export interface SupplierDoc extends StoredFields {
  name: string
  type: 'compost' | 'spawn' | 'casing' | 'packaging' | 'services' | 'other'
  phone: string | null
  payment_terms_days: number
  is_active: boolean
  notes: string | null
}

export type CustomerType = 'wholesale' | 'supermarket' | 'restaurant' | 'factory'

export interface CustomerDoc extends StoredFields {
  name: string
  type: CustomerType
  phone: string | null
  credit_limit_piastres: number
  payment_terms_days: number
  is_active: boolean
  notes: string | null
}

export interface PriceListItemDoc extends StoredFields {
  customer_id: string
  grade: Grade
  price_piastres: number
  valid_from: string
  is_active: boolean
}

export interface EmployeeDoc extends StoredFields {
  name: string
  role_type: 'fixed' | 'harvest' | 'supervisor'
  wage_type: 'monthly' | 'hourly' | 'piece'
  rate_piastres: number
  chamber_id: string | null
  phone: string | null
  is_active: boolean
}

export interface AssetDoc extends StoredFields {
  asset_type: 'ac' | 'generator' | 'filter' | 'cooling_unit' | 'shelving' | 'chamber_structure' | 'other'
  name: string
  chamber_id: string | null
  purchase_value_piastres: number
  salvage_value_piastres: number
  purchase_date: string
  useful_life_months: number
  depreciation_method: 'straight_line' | 'none'
  maintenance_interval_days: number | null
  is_active: boolean
}

export interface MaintenanceLogDoc extends AppendOnlyFields {
  asset_id: string
  performed_at: string
  cost_piastres: number
  type: 'preventive' | 'corrective'
  cycle_id: string | null
  vendor: string | null
  note: string | null
}
