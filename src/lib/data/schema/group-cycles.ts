import type { AppendOnlyFields, CyclePhase, Grade, StoredFields } from './conventions'

export interface CycleDoc extends StoredFields {
  batch_id: string | null
  cycle_number: string
  variety_id: string
  greenhouse_id: string
  start_date: string
  setup_mode: 'new' | 'migrated'
  current_phase: CyclePhase
  phase_start_date: string | null
  active_flush: number | null
  compost_supplier_id: string | null
  compost_qty_g: number | null
  compost_dry_weight_g: number | null
  compost_type: 'phase2' | 'phase3' | null
  lot_number: string | null
  spawn_qty_g: number | null
  casing_qty_g: number | null
  initial_investment_piastres: number | null
  status: 'draft' | 'active' | 'closed' | 'abandoned'
  closed_at: string | null
  closed_by: string | null
  close_note: string | null
  amended_after_close: boolean
}

export interface ChamberPhaseHistoryDoc extends AppendOnlyFields {
  chamber_id: string
  cycle_id: string
  from_phase: CyclePhase | null
  to_phase: CyclePhase
  effective_at: string
  is_manual_override: boolean
  reason: string | null
}

export type OperationalTask =
  | 'watering'
  | 'spraying'
  | 'fan_adjust'
  | 'sanitation'
  | 'inspection'
  | 'other'

export interface OperationalLogDoc extends StoredFields {
  cycle_id: string
  chamber_id: string
  log_date: string
  shift: 'morning' | 'evening' | 'night'
  phase: CyclePhase
  tasks: OperationalTask[]
  notes: string | null
}

export interface ProductionDoc extends StoredFields {
  cycle_id: string
  grade: Grade
  flush_no: number
  harvest_date: string
  gross_weight_g: number
  net_weight_g: number
  worker_id: string
  qty_unit: 'kg'
  note: string | null
}

export type WasteCategory = 'disease' | 'mold' | 'environmental' | 'transport' | 'storage' | 'other'

export interface WasteLogDoc extends StoredFields {
  cycle_id: string | null
  chamber_id: string
  category: WasteCategory
  qty_g: number
  occurred_at: string
  source: 'harvest' | 'storage' | 'trial' | 'return'
  note: string | null
}
