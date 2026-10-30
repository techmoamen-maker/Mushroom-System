import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { listAll } from '../lib/aggregate'
import { writeAudit, diffChanges } from '../lib/audit'
import { type AuthContext } from '../lib/auth'
import type { ServerContext } from '../lib/context'
import { ApiError, sendData } from '../lib/errors'
import { assertCycleOpen, permissionMiddleware } from '../lib/guards'
import { asyncRoute } from '../lib/http'
import { withIdempotency } from '../lib/idempotency'
import { derivedValueExceedsMoneyCap } from '../lib/resources'
import { divRound } from '../lib/div-round'
import { isIsoUtc } from '../lib/validate'
import type { ListResult } from '../lib/repo/repo'
import {
  DIRECTIONAL_MOVEMENT_MULTIPLIER,
  type InventoryItemDoc,
  type InventoryMovementDoc,
} from '../../src/lib/data/schema/group-inventory'

const isoOrNow = z.string().refine(isIsoUtc)

const issueSchema = z.object({
  item_id: z.string().min(1),
  cycle_id: z.string().min(1),
  qty_milli: z.number().int().positive(),
  occurred_at: isoOrNow.optional(),
})

const receiveSchema = z
  .object({
    item_id: z.string().min(1),
    qty_milli: z.number().int().positive(),
    unit_cost_piastres: z.number().int().nonnegative(),
    supplier_id: z.string().min(1).optional(),
    occurred_at: isoOrNow.optional(),
    ref_doc_id: z.string().min(1).optional(),
  })
  // The route derives `value_piastres` from both factors below, so §8.3 bounds the product, not
  // just the inputs — and past 2^53 the derivation faults as a server error rather than a refusal.
  .refine((v) => !derivedValueExceedsMoneyCap(v.qty_milli, v.unit_cost_piastres), {
    message: 'qty_milli × unit_cost_piastres exceeds the money cap',
    path: ['unit_cost_piastres'],
  })

const adjustSchema = z.object({
  item_id: z.string().min(1),
  qty_milli: z.number().int().positive(),
  direction: z.enum(['in', 'out']),
  reason: z.string().min(1).max(500),
  occurred_at: isoOrNow.optional(),
})

const wasteSchema = z.object({
  item_id: z.string().min(1),
  qty_milli: z.number().int().positive(),
  waste_category: z.string().min(1).max(60),
  reason: z.string().min(1).max(500),
  cycle_id: z.string().min(1).optional(),
  occurred_at: isoOrNow.optional(),
})

async function loadMovements(
  ctx: ServerContext,
  itemId: string,
): Promise<Array<InventoryMovementDoc & { id: string }>> {
  const out: Array<InventoryMovementDoc & { id: string }> = []
  let cursor: string | null = null
  for (;;) {
    const page: ListResult<InventoryMovementDoc & { id: string }> = await ctx.repo.list<
      InventoryMovementDoc & { id: string }
    >('inventory_movements', {
      limit: 200,
      cursor,
      sortField: 'occurred_at',
      direction: 'asc',
      filters: [{ field: 'item_id', op: '==', value: itemId }],
      includeDeleted: false,
    })
    out.push(...page.data)
    cursor = page.next_cursor
    if (cursor === null) {
      return out
    }
  }
}

export async function qtyOnHand(ctx: ServerContext, itemId: string): Promise<number> {
  const movements = await loadMovements(ctx, itemId)
  let total = 0
  for (const movement of movements) {
    total += movement.qty_milli * DIRECTIONAL_MOVEMENT_MULTIPLIER[movement.type]
  }
  return total
}

async function weightedUnitCost(ctx: ServerContext, itemId: string): Promise<number> {
  const movements = await loadMovements(ctx, itemId)
  let qty = 0
  let value = 0
  for (const movement of movements) {
    if (movement.type === 'purchase' || movement.type === 'opening') {
      qty += movement.qty_milli
      value += movement.qty_milli * movement.unit_cost_piastres
    }
  }
  return qty === 0 ? 0 : divRound(value, qty)
}

async function requireItem(ctx: ServerContext, itemId: string): Promise<InventoryItemDoc> {
  const item = await ctx.repo.get('inventory_items', itemId)
  if (item === null) {
    throw ApiError.make('NOT_FOUND', { field: 'item_id' })
  }
  return item as unknown as InventoryItemDoc
}

interface MovementInput {
  item_id: string
  type: InventoryMovementDoc['type']
  qty_milli: number
  unit_cost_piastres: number
  occurred_at: string
  cycle_id?: string | null
  chamber_id?: string | null
  supplier_id?: string | null
  reason?: string | null
  waste_category?: string | null
  ref_doc_id?: string | null
}

async function createMovement(
  ctx: ServerContext,
  req: Parameters<typeof withIdempotency>[1],
  input: MovementInput,
  action: 'issue_stock' | 'create',
): Promise<Record<string, unknown>> {
  const auth = req.auth as AuthContext
  const result = await withIdempotency(ctx, req, req.body, async () => {
    const created = await ctx.repo.transaction(async (tx) => {
      if (input.cycle_id !== null && input.cycle_id !== undefined) {
        await assertCycleOpen(tx, input.cycle_id)
      }
      const id = randomUUID()
      const data: Record<string, unknown> = { ...input }
      const doc = await tx.create('inventory_movements', { id, data, actor: auth.user.id })
      await writeAudit(tx, {
        at: ctx.now().toISOString(),
        actor: auth.user.id,
        action,
        collection: 'inventory_movements',
        docId: id,
        changes: diffChanges(null, data),
        correlationId: req.correlationId,
        sessionId: auth.session.id,
      })
      return {
        ...doc,
        id,
        value_piastres: divRound(input.qty_milli * input.unit_cost_piastres, 1000),
      }
    })
    return { status: 201, body: { data: created } }
  })
  return { ...(result.body as { data: Record<string, unknown> }), replayed: result.replayed }
}

export function inventoryRoute(ctx: ServerContext): Router {
  const router = Router()

  router.post(
    '/inventory/issue',
    permissionMiddleware(ctx, 'inventory.issue'),
    asyncRoute(async (req, res) => {
      const parsed = issueSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const input = parsed.data
      const item = await requireItem(ctx, input.item_id)
      const onHand = await qtyOnHand(ctx, input.item_id)
      if (input.qty_milli > onHand) {
        throw ApiError.make('STOCK_INSUFFICIENT', { item_id: input.item_id, qty_on_hand: onHand })
      }
      if (item.safety_stock_qty > 0 && onHand - input.qty_milli < item.safety_stock_qty) {
        throw ApiError.make('SAFETY_STOCK_BLOCKED', {
          item_id: input.item_id,
          safety_stock_qty: item.safety_stock_qty,
        })
      }
      const unitCost = await weightedUnitCost(ctx, input.item_id)
      const result = await createMovement(
        ctx,
        req,
        {
          item_id: input.item_id,
          type: 'issue',
          qty_milli: input.qty_milli,
          unit_cost_piastres: unitCost,
          occurred_at: input.occurred_at ?? ctx.now().toISOString(),
          cycle_id: input.cycle_id,
        },
        'issue_stock',
      )
      if (result['replayed'] === true) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result['replayed'] === true ? 200 : 201).json({ data: result['data'] })
    }),
  )

  router.post(
    '/inventory/receive',
    permissionMiddleware(ctx, 'inventory.receive'),
    asyncRoute(async (req, res) => {
      const parsed = receiveSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const input = parsed.data
      await requireItem(ctx, input.item_id)
      const result = await createMovement(
        ctx,
        req,
        {
          item_id: input.item_id,
          type: 'purchase',
          qty_milli: input.qty_milli,
          unit_cost_piastres: input.unit_cost_piastres,
          occurred_at: input.occurred_at ?? ctx.now().toISOString(),
          supplier_id: input.supplier_id ?? null,
          ref_doc_id: input.ref_doc_id ?? null,
        },
        'create',
      )
      if (result['replayed'] === true) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result['replayed'] === true ? 200 : 201).json({ data: result['data'] })
    }),
  )

  router.post(
    '/inventory/adjust',
    permissionMiddleware(ctx, 'inventory.adjust'),
    asyncRoute(async (req, res) => {
      const parsed = adjustSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const input = parsed.data
      if (input.reason.trim() === '') {
        throw ApiError.make('REASON_REQUIRED')
      }
      await requireItem(ctx, input.item_id)
      if (input.direction === 'out') {
        const onHand = await qtyOnHand(ctx, input.item_id)
        if (input.qty_milli > onHand) {
          throw ApiError.make('STOCK_INSUFFICIENT', { qty_on_hand: onHand })
        }
      }
      const unitCost = await weightedUnitCost(ctx, input.item_id)
      const result = await createMovement(
        ctx,
        req,
        {
          item_id: input.item_id,
          // `adjustment` is a negative movement; an upward correction is a `return`.
          type: input.direction === 'in' ? 'return' : 'adjustment',
          qty_milli: input.qty_milli,
          unit_cost_piastres: unitCost,
          occurred_at: input.occurred_at ?? ctx.now().toISOString(),
          reason: input.reason,
        },
        'create',
      )
      if (result['replayed'] === true) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result['replayed'] === true ? 200 : 201).json({ data: result['data'] })
    }),
  )

  router.post(
    '/inventory/waste',
    permissionMiddleware(ctx, 'inventory.adjust'),
    asyncRoute(async (req, res) => {
      const parsed = wasteSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const input = parsed.data
      await requireItem(ctx, input.item_id)
      const onHand = await qtyOnHand(ctx, input.item_id)
      if (input.qty_milli > onHand) {
        throw ApiError.make('STOCK_INSUFFICIENT', { qty_on_hand: onHand })
      }
      const unitCost = await weightedUnitCost(ctx, input.item_id)
      const result = await createMovement(
        ctx,
        req,
        {
          item_id: input.item_id,
          type: 'waste',
          qty_milli: input.qty_milli,
          unit_cost_piastres: unitCost,
          occurred_at: input.occurred_at ?? ctx.now().toISOString(),
          cycle_id: input.cycle_id ?? null,
          waste_category: input.waste_category,
          reason: input.reason,
        },
        'create',
      )
      if (result['replayed'] === true) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result['replayed'] === true ? 200 : 201).json({ data: result['data'] })
    }),
  )

  router.get(
    '/inventory/alerts',
    permissionMiddleware(ctx, 'inventory.read'),
    asyncRoute(async (_req, res) => {
      const items = await listAll<InventoryItemDoc>(ctx, 'inventory_items', [
        { field: 'is_active', op: '==', value: true },
      ])
      const alerts = []
      for (const item of items) {
        const onHand = await qtyOnHand(ctx, item.id)
        if (onHand < item.safety_stock_qty) {
          alerts.push({
            item_id: item.id,
            name: item.name,
            qty_on_hand: onHand,
            safety_stock_qty: item.safety_stock_qty,
            reorder_qty: item.safety_stock_qty - onHand,
          })
        }
      }
      sendData(res, alerts)
    }),
  )

  return router
}
