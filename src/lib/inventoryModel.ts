import { parseNumberField } from '@/src/components/primitives/NumberField'
import { COPY } from '@/src/lib/i18n'
import { signedQty } from '@/src/lib/money'
import {
  DIRECTIONAL_MOVEMENT_MULTIPLIER,
  type InventoryItemDoc,
  type InventoryMovementDoc,
  type InventoryCategory,
  type MovementType,
} from '@/src/lib/data/schema/group-inventory'
import type { WasteCategory } from '@/src/lib/data/schema/group-cycles'
import type { StockAlert } from '@/src/hooks/api'

/**
 * The stock view and the four movement bodies (PLAN §4.11–4.14), typed against
 * `api/routes/inventory.ts:22-52` — which fields exist, which are required, and what
 * the server refuses. Two rules shape everything here:
 *
 * - The balance is the server's. `qty_on_hand` is computed in
 *   `api/routes/inventory.ts:326` and published *only* by `GET /inventory/alerts`, and
 *   only for items already below their safety stock (Backend ask: publish it for all
 *   items). An item the alerts do not mention shows «—», never a client-side sum of the
 *   cached movements (FE-5).
 * - A movement is not a document. `inventoryMovementConfig` sets `create: null`
 *   (`api/lib/resources.ts:488-506`), so the outbox cannot carry a stock move: the
 *   screens post the action endpoint and refuse offline with the real reason.
 */

export type StockItemRow = InventoryItemDoc & { id: string }
export type MovementRow = InventoryMovementDoc & { id: string }

export type StockStatus = 'ok' | 'low' | 'out'

export interface StockRow {
  item: StockItemRow
  /** `qty_on_hand` from the alerts payload; null when the server never reported it. */
  onHandMilli: number | null
  status: StockStatus | null
  reorderMilli: number | null
}

/** `null` alerts means the read did not land, which is a third state from "no alerts". */
export function stockRows(items: readonly StockItemRow[], alerts: readonly StockAlert[] | null): StockRow[] {
  const byItem = new Map<string, StockAlert>()
  if (alerts !== null) {
    for (const alert of alerts) {
      byItem.set(alert.item_id, alert)
    }
  }
  return items
    .filter((item) => item.is_active)
    .map((item) => {
      const alert = byItem.get(item.id) ?? null
      return {
        item,
        onHandMilli: alert?.qty_on_hand ?? null,
        status: alerts === null ? null : statusOf(alert),
        reorderMilli: alert?.reorder_qty ?? null,
      }
    })
}

function statusOf(alert: StockAlert | null): StockStatus {
  if (alert === null) {
    return 'ok'
  }
  return alert.qty_on_hand === 0 ? 'out' : 'low'
}

export const STOCK_LABELS: Record<StockStatus, string> = {
  ok: COPY.inventory.statusOk,
  low: COPY.inventory.statusLow,
  out: COPY.inventory.statusOut,
}

export const MOVEMENT_LABELS: Record<MovementType, string> = COPY.movementTypes

export const CATEGORY_LABELS: Record<InventoryCategory, string> = COPY.inventoryCategories

/** The unit word next to a quantity — one map, so no screen spells it out again. */
export const UNIT_LABEL: Record<InventoryItemDoc['base_unit'], string> = {
  kg: COPY.common.kg,
  L: COPY.common.litre,
  piece: COPY.common.piece,
}

/** A piece-counted item gets the integer field; kilos and litres take the 3-decimal one. */
export function qtyMode(unit: InventoryItemDoc['base_unit']): 'count' | 'weight' {
  return unit === 'piece' ? 'count' : 'weight'
}

/**
 * `qty_milli` is stored unsigned; the type carries the direction, and the type→sign
 * table is the backend's own (`group-inventory.ts:26`), so the display agrees with the
 * server's balance maths instead of re-inventing it.
 */
export function signedMovement(movement: MovementRow): number {
  const multiplier = DIRECTIONAL_MOVEMENT_MULTIPLIER[movement.type]
  return signedQty(movement.qty_milli, multiplier === -1)
}

export function sortedMovements(
  movements: readonly MovementRow[],
  itemId: string,
): MovementRow[] {
  return movements
    .filter((movement) => movement.item_id === itemId)
    .slice()
    .sort((left, right) => (left.occurred_at < right.occurred_at ? 1 : left.occurred_at > right.occurred_at ? -1 : 0))
}

export interface IssueDraft {
  itemId: string
  qty: string
  cycleId: string
}

/**
 * `POST /inventory/issue` takes `cycle_id` as a required field and nothing else that
 * could hold a destination: no note, no cost centre, no expense link. So the plan's
 * «صوبة / مصاريف» toggle cannot be honoured on this route — the destination *is* the
 * cycle (Backend ask: a destination or note field on the issue movement).
 */
export function issueBody(draft: IssueDraft): BodyResult<IssueField> {
  const errors: Partial<Record<IssueField, string>> = {}
  if (draft.itemId === '') {
    errors.itemId = COPY.inventory.pickItem
  }
  if (draft.cycleId === '') {
    errors.cycleId = COPY.inventory.pickCycle
  }
  const qty = parseNumberField('weight', draft.qty)
  if (qty === null || qty <= 0) {
    errors.qty = COPY.inventory.errQty
  }
  return build(errors, () => ({ item_id: draft.itemId, cycle_id: draft.cycleId, qty_milli: qty ?? 0 }))
}

type IssueField = 'itemId' | 'cycleId' | 'qty'

export interface ReceiveDraft {
  itemId: string
  qty: string
  unitCostEgp: string
  supplierId: string
}

export function receiveBody(draft: ReceiveDraft): BodyResult<'itemId' | 'qty' | 'unitCost'> {
  const errors: Partial<Record<'itemId' | 'qty' | 'unitCost', string>> = {}
  if (draft.itemId === '') {
    errors.itemId = COPY.inventory.pickItem
  }
  const qty = parseNumberField('weight', draft.qty)
  if (qty === null || qty <= 0) {
    errors.qty = COPY.inventory.errQty
  }
  const cost = parseNumberField('money', draft.unitCostEgp)
  if (cost === null || cost < 0) {
    errors.unitCost = COPY.fields.errMoney
  }
  return build(errors, () => ({
    item_id: draft.itemId,
    qty_milli: qty ?? 0,
    unit_cost_piastres: cost ?? 0,
    ...(draft.supplierId === '' ? {} : { supplier_id: draft.supplierId }),
  }))
}

export interface ItemDraft {
  name: string
  category: InventoryCategory | ''
  baseUnit: InventoryItemDoc['base_unit'] | ''
  safetyQty: string
  unitCostEgp: string
  packSize: string
  isActive: boolean
}

type ItemField = 'name' | 'category' | 'baseUnit' | 'safetyQty' | 'unitCost' | 'packSize'

export function itemBody(draft: ItemDraft): BodyResult<ItemField> {
  const errors: Partial<Record<ItemField, string>> = {}
  if (draft.name.trim() === '') {
    errors.name = COPY.inventory.errItemName
  }
  if (draft.category === '') {
    errors.category = COPY.inventory.errItemCategory
  }
  if (draft.baseUnit === '') {
    errors.baseUnit = COPY.inventory.errItemCategory
  }
  const safety = parseNumberField('weight', draft.safetyQty)
  if (safety === null || safety < 0) {
    errors.safetyQty = COPY.inventory.errSafety
  }
  const cost = parseNumberField('money', draft.unitCostEgp)
  if (cost === null || cost < 0) {
    errors.unitCost = COPY.fields.errMoney
  }
  let packSize: number | null = null
  if (draft.packSize.trim() !== '') {
    const parsed = parseNumberField('weight', draft.packSize)
    if (parsed === null || parsed <= 0) {
      errors.packSize = COPY.inventory.errSafety
    } else {
      packSize = parsed
    }
  }
  return build(errors, () => ({
    name: draft.name.trim(),
    category: draft.category,
    base_unit: draft.baseUnit,
    safety_stock_qty: safety ?? 0,
    default_unit_cost_piastres: cost ?? 0,
    pack_size_milli: packSize,
    is_active: draft.isActive,
  }))
}

export type AdjustDirection = 'in' | 'out' | ''

export interface AdjustDraft {
  itemId: string
  qty: string
  direction: AdjustDirection
  reason: string
}

/** The route's `reason` is `min(1)` *and* re-checked for blanks server-side (`REASON_REQUIRED`). */
export function adjustBody(draft: AdjustDraft): BodyResult<'qty' | 'direction' | 'reason'> {
  const errors: Partial<Record<'qty' | 'direction' | 'reason', string>> = {}
  const qty = parseNumberField('weight', draft.qty)
  if (qty === null || qty <= 0) {
    errors.qty = COPY.inventory.errQty
  }
  if (draft.direction !== 'in' && draft.direction !== 'out') {
    errors.direction = COPY.inventory.errDirection
  }
  const reason = draft.reason.trim()
  if (reason === '') {
    errors.reason = COPY.inventory.reasonRequired
  }
  return build(errors, () => ({
    item_id: draft.itemId,
    qty_milli: qty ?? 0,
    direction: draft.direction,
    reason,
  }))
}

export interface StockWasteDraft {
  itemId: string
  qty: string
  category: WasteCategory | ''
  reason: string
  cycleId?: string
}

/** `waste_category` is free text (≤60) on this route; the HACCP categories keep it reportable. */
export function wasteBody(draft: StockWasteDraft): BodyResult<'qty' | 'category' | 'reason'> {
  const errors: Partial<Record<'qty' | 'category' | 'reason', string>> = {}
  const qty = parseNumberField('weight', draft.qty)
  if (qty === null || qty <= 0) {
    errors.qty = COPY.inventory.errQty
  }
  if (draft.category === '') {
    errors.category = COPY.harvest.errWasteReason
  }
  const reason = draft.reason.trim()
  if (reason === '') {
    errors.reason = COPY.inventory.reasonRequired
  }
  return build(errors, () => ({
    item_id: draft.itemId,
    qty_milli: qty ?? 0,
    waste_category: draft.category,
    reason,
    ...(draft.cycleId === undefined || draft.cycleId === '' ? {} : { cycle_id: draft.cycleId }),
  }))
}

type Body<K extends string> = Partial<Record<K, string>>

interface BodyResult<K extends string> {
  errors: Body<K>
  body: Record<string, unknown> | null
}

function build<K extends string>(errors: Body<K>, make: () => Record<string, unknown>): BodyResult<K> {
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  return { errors, body: make() }
}
