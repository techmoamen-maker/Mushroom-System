import type { AppendOnlyFields, StoredFields } from './conventions'

export type InventoryCategory =
  | 'compost'
  | 'spawn'
  | 'casing'
  | 'packaging'
  | 'chemical'
  | 'fuel'
  | 'spare_part'
  | 'other'

export interface InventoryItemDoc extends StoredFields {
  name: string
  category: InventoryCategory
  base_unit: 'kg' | 'L' | 'piece'
  pack_size_milli: number | null
  safety_stock_qty: number
  default_unit_cost_piastres: number
  supplier_id: string | null
  is_active: boolean
}

export type MovementType = 'opening' | 'purchase' | 'issue' | 'return' | 'adjustment' | 'waste'

export const DIRECTIONAL_MOVEMENT_MULTIPLIER: Record<MovementType, 1 | -1> = {
  opening: 1,
  purchase: 1,
  return: 1,
  issue: -1,
  adjustment: -1,
  waste: -1,
}

export interface InventoryMovementDoc extends AppendOnlyFields {
  item_id: string
  type: MovementType
  qty_milli: number
  cycle_id: string | null
  chamber_id: string | null
  supplier_id: string | null
  unit_cost_piastres: number
  occurred_at: string
  reason: string | null
  waste_category: string | null
  ref_doc_id: string | null
}

export interface PettyCashDoc extends StoredFields {
  name: string
  opening_balance_piastres: number
  opened_at: string
  is_active: boolean
}

export interface PettyCashTransferDoc extends AppendOnlyFields {
  from_account: string
  to_account: string
  amount_piastres: number
  occurred_at: string
  reason: string
}
