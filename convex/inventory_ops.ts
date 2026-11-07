import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { listAll } from './lib/aggregate'
import { diffChanges, writeAudit } from './lib/audit'
import { completeDoc, genericDb, type GenericDb } from './lib/db'
import { newId } from './lib/crypto'
import { ApiError } from './lib/errors'
import { requirePermission, type AuthUser } from './lib/guards'
import { withIdempotency } from './lib/idempotency'
import { divRound } from './lib/money'
import { derivedValueExceedsMoneyCap } from './lib/resources'
import { guard, resultValidator } from './lib/result'
import { isIsoUtc } from './lib/validate'
import type { UserRole } from './lib/constants'

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const DIRECTIONAL_MOVEMENT_MULTIPLIER: Record<string, number> = {
  opening: 1,
  purchase: 1,
  return: 1,
  issue: -1,
  adjustment: -1,
  waste: -1,
}

type MovementType = 'opening' | 'purchase' | 'issue' | 'return' | 'adjustment' | 'waste'

function authFrom(args: { userId: string; role: string }): AuthUser {
  return { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }
}

function asRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return body as Record<string, unknown>
}

function str(value: unknown, max = 120): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function optionalStr(value: unknown, max = 120): string | undefined {
  if (value === undefined) {
    return undefined
  }
  return str(value, max)
}

function positiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function nonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function optionalIso(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || !isIsoUtc(value)) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

async function loadMovements(
  db: GenericDb,
  itemId: string,
): Promise<Array<Record<string, unknown>>> {
  return await listAll(db, 'inventory_movements', [
    { field: 'item_id', op: '==', value: itemId },
  ])
}

async function qtyOnHand(db: GenericDb, itemId: string): Promise<number> {
  const movements = await loadMovements(db, itemId)
  let total = 0
  for (const movement of movements) {
    const qty = typeof movement['qty_milli'] === 'number' ? movement['qty_milli'] : 0
    total += qty * (DIRECTIONAL_MOVEMENT_MULTIPLIER[String(movement['type'])] ?? 0)
  }
  return total
}

async function weightedUnitCost(db: GenericDb, itemId: string): Promise<number> {
  const movements = await loadMovements(db, itemId)
  let qty = 0
  let value = 0
  for (const movement of movements) {
    if (movement['type'] === 'purchase' || movement['type'] === 'opening') {
      const qtyMilli = typeof movement['qty_milli'] === 'number' ? movement['qty_milli'] : 0
      const cost =
        typeof movement['unit_cost_piastres'] === 'number'
          ? movement['unit_cost_piastres']
          : 0
      qty += qtyMilli
      value += qtyMilli * cost
    }
  }
  return qty === 0 ? 0 : divRound(value, qty)
}

async function requireItem(db: GenericDb, itemId: string): Promise<Record<string, unknown>> {
  const item = await listAll(db, 'inventory_items', [{ field: 'id', op: '==', value: itemId }])
  if (item.length === 0 || item[0] === undefined) {
    throw ApiError.make('NOT_FOUND', { field: 'item_id' })
  }
  return item[0]
}

interface MovementInput {
  item_id: string
  type: MovementType
  qty_milli: number
  unit_cost_piastres: number
  occurred_at: string
  cycle_id?: string | null
  supplier_id?: string | null
  reason?: string | null
  waste_category?: string | null
  ref_doc_id?: string | null
}

async function insertMovement(
  ctx: MutationCtx,
  auth: AuthUser,
  correlationId: string,
  input: MovementInput,
  action: 'issue_stock' | 'create',
): Promise<Record<string, unknown>> {
  const db = genericDb(ctx)
  const nowIso = new Date().toISOString()
  if (input.cycle_id !== null && input.cycle_id !== undefined) {
    const cycle = await listAll(db, 'cycles', [
      { field: 'id', op: '==', value: input.cycle_id },
    ])
    if (cycle.length === 0 || cycle[0] === undefined) {
      throw ApiError.make('NOT_FOUND', { field: 'cycle_id' })
    }
    if (cycle[0]['status'] === 'closed' || cycle[0]['status'] === 'abandoned') {
      throw ApiError.make('CYCLE_CLOSED', { cycle_id: input.cycle_id })
    }
  }
  const base: Record<string, unknown> = {
    item_id: input.item_id,
    type: input.type,
    qty_milli: input.qty_milli,
    unit_cost_piastres: input.unit_cost_piastres,
    occurred_at: input.occurred_at,
  }
  if (input.cycle_id !== undefined) {
    base['cycle_id'] = input.cycle_id
  }
  if (input.supplier_id !== undefined) {
    base['supplier_id'] = input.supplier_id
  }
  if (input.reason !== undefined) {
    base['reason'] = input.reason
  }
  if (input.waste_category !== undefined) {
    base['waste_category'] = input.waste_category
  }
  if (input.ref_doc_id !== undefined) {
    base['ref_doc_id'] = input.ref_doc_id
  }
  const data = completeDoc('inventory_movements', base)
  const id = newId()
  const doc = {
    ...data,
    id,
    created_at: nowIso,
    created_by: auth.id,
  }
  await db.insert('inventory_movements', doc)
  await writeAudit(ctx, {
    at: nowIso,
    actor: auth.id,
    action,
    collection: 'inventory_movements',
    docId: id,
    changes: diffChanges(null, data),
    correlationId,
  })
  return {
    ...doc,
    value_piastres: divRound(input.qty_milli * input.unit_cost_piastres, 1000),
  }
}

export const issue = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(v.object({ status: v.number(), body: v.any(), replayed: v.boolean() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'inventory.issue')
      const body = asRecord(args.body)
      const itemId = str(body['item_id'])
      const cycleId = str(body['cycle_id'])
      const qtyMilli = positiveInt(body['qty_milli'])
      const occurredAt = optionalIso(body['occurred_at'])
      const db = genericDb(ctx)
      const item = await requireItem(db, itemId)
      const onHand = await qtyOnHand(db, itemId)
      if (qtyMilli > onHand) {
        throw ApiError.make('STOCK_INSUFFICIENT', { item_id: itemId, qty_on_hand: onHand })
      }
      const safety = typeof item['safety_stock_qty'] === 'number' ? item['safety_stock_qty'] : 0
      if (safety > 0 && onHand - qtyMilli < safety) {
        throw ApiError.make('SAFETY_STOCK_BLOCKED', { item_id: itemId, safety_stock_qty: safety })
      }
      const unitCost = await weightedUnitCost(db, itemId)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const created = await insertMovement(
            ctx,
            auth,
            args.correlationId,
            {
              item_id: itemId,
              type: 'issue',
              qty_milli: qtyMilli,
              unit_cost_piastres: unitCost,
              occurred_at: occurredAt ?? new Date().toISOString(),
              cycle_id: cycleId,
            },
            'issue_stock',
          )
          return { status: 201, body: { data: created } }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'inventory:issue' },
      )
    })
  },
})

export const receive = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(v.object({ status: v.number(), body: v.any(), replayed: v.boolean() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'inventory.receive')
      const body = asRecord(args.body)
      const itemId = str(body['item_id'])
      const qtyMilli = positiveInt(body['qty_milli'])
      const unitCost = nonNegativeInt(body['unit_cost_piastres'])
      const supplierId = optionalStr(body['supplier_id'])
      const occurredAt = optionalIso(body['occurred_at'])
      const refDocId = optionalStr(body['ref_doc_id'])
      if (derivedValueExceedsMoneyCap(qtyMilli, unitCost)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'unit_cost_piastres' })
      }
      const db = genericDb(ctx)
      await requireItem(db, itemId)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const created = await insertMovement(
            ctx,
            auth,
            args.correlationId,
            {
              item_id: itemId,
              type: 'purchase',
              qty_milli: qtyMilli,
              unit_cost_piastres: unitCost,
              occurred_at: occurredAt ?? new Date().toISOString(),
              supplier_id: supplierId ?? null,
              ref_doc_id: refDocId ?? null,
            },
            'create',
          )
          return { status: 201, body: { data: created } }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'inventory:receive' },
      )
    })
  },
})

export const adjust = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(v.object({ status: v.number(), body: v.any(), replayed: v.boolean() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'inventory.adjust')
      const body = asRecord(args.body)
      const itemId = str(body['item_id'])
      const qtyMilli = positiveInt(body['qty_milli'])
      const direction = body['direction']
      if (direction !== 'in' && direction !== 'out') {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const reason = body['reason']
      if (typeof reason !== 'string' || reason.length === 0 || reason.length > 500) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const occurredAt = optionalIso(body['occurred_at'])
      if (reason.trim() === '') {
        throw ApiError.make('REASON_REQUIRED')
      }
      const db = genericDb(ctx)
      await requireItem(db, itemId)
      if (direction === 'out') {
        const onHand = await qtyOnHand(db, itemId)
        if (qtyMilli > onHand) {
          throw ApiError.make('STOCK_INSUFFICIENT', { qty_on_hand: onHand })
        }
      }
      const unitCost = await weightedUnitCost(db, itemId)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const created = await insertMovement(
            ctx,
            auth,
            args.correlationId,
            {
              item_id: itemId,
              // `adjustment` is a negative movement; an upward correction is a `return`.
              type: direction === 'in' ? 'return' : 'adjustment',
              qty_milli: qtyMilli,
              unit_cost_piastres: unitCost,
              occurred_at: occurredAt ?? new Date().toISOString(),
              reason,
            },
            'create',
          )
          return { status: 201, body: { data: created } }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'inventory:adjust' },
      )
    })
  },
})

export const waste = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(v.object({ status: v.number(), body: v.any(), replayed: v.boolean() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'inventory.adjust')
      const body = asRecord(args.body)
      const itemId = str(body['item_id'])
      const qtyMilli = positiveInt(body['qty_milli'])
      const wasteCategory = str(body['waste_category'], 60)
      const reason = body['reason']
      if (typeof reason !== 'string' || reason.length === 0 || reason.length > 500) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const cycleId = optionalStr(body['cycle_id'])
      const occurredAt = optionalIso(body['occurred_at'])
      const db = genericDb(ctx)
      await requireItem(db, itemId)
      const onHand = await qtyOnHand(db, itemId)
      if (qtyMilli > onHand) {
        throw ApiError.make('STOCK_INSUFFICIENT', { qty_on_hand: onHand })
      }
      const unitCost = await weightedUnitCost(db, itemId)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const created = await insertMovement(
            ctx,
            auth,
            args.correlationId,
            {
              item_id: itemId,
              type: 'waste',
              qty_milli: qtyMilli,
              unit_cost_piastres: unitCost,
              occurred_at: occurredAt ?? new Date().toISOString(),
              cycle_id: cycleId ?? null,
              waste_category: wasteCategory,
              reason,
            },
            'create',
          )
          return { status: 201, body: { data: created } }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'inventory:waste' },
      )
    })
  },
})

export const alerts = internalQuery({
  args: { userId: v.string(), role: roleValidator },
  returns: resultValidator(v.object({ status: v.number(), body: v.any() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'inventory.read')
      const db = genericDb(ctx)
      const items = await listAll(db, 'inventory_items', [
        { field: 'is_active', op: '==', value: true },
      ])
      const out: Array<Record<string, unknown>> = []
      for (const item of items) {
        const onHand = await qtyOnHand(db, String(item['id']))
        const safety =
          typeof item['safety_stock_qty'] === 'number' ? item['safety_stock_qty'] : 0
        if (onHand < safety) {
          out.push({
            item_id: item['id'],
            name: item['name'],
            qty_on_hand: onHand,
            safety_stock_qty: safety,
            reorder_qty: safety - onHand,
          })
        }
      }
      return { status: 200, body: { data: out } }
    })
  },
})
