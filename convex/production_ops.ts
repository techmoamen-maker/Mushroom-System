import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import { genericDb } from './lib/db'
import { ApiError } from './lib/errors'
import { parseWriteBody } from './lib/fields'
import { assertCycleOpen, requirePermission } from './lib/guards'
import { withIdempotency } from './lib/idempotency'
import { productionConfig } from './lib/resources'
import { guard, resultValidator } from './lib/result'
import { createRecord, type WriteContext } from './lib/crud'
import type { UserRole } from './lib/constants'

const MAX_BULK_ROWS = 50

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

export const bulkCreate = internalMutation({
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
      requirePermission(
        { id: args.userId, name: '', role: args.role as UserRole, permissions: [] },
        'production.create',
      )
      const body = args.body as { rows?: unknown }
      if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > MAX_BULK_ROWS) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'rows', max: MAX_BULK_ROWS })
      }
      const rows = body.rows.map((row, index) => {
        try {
          return parseWriteBody(productionConfig, row, 'create')
        } catch (err) {
          if (err instanceof ApiError) {
            throw ApiError.make(err.code, { ...err.details, index })
          }
          throw err
        }
      })
      const wc: WriteContext = {
        auth: { id: args.userId, name: '', role: args.role as UserRole, permissions: [] },
        correlationId: args.correlationId,
        nowIso: new Date().toISOString(),
      }
      const db = genericDb(ctx)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          for (const row of rows) {
            await assertCycleOpen(db, row['cycle_id'])
          }
          const created: Array<Record<string, unknown>> = []
          for (const row of rows) {
            created.push(await createRecord(ctx, productionConfig, row, wc))
          }
          return { status: 201, body: { data: created } }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'production:bulkCreate' },
      )
    })
  },
})
