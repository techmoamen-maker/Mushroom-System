import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { GenericDb } from './lib/db'
import { listAll } from './lib/aggregate'
import { diffChanges, writeAudit } from './lib/audit'
import { findRowByAppId, genericDb, withoutSystemFields } from './lib/db'
import { ApiError } from './lib/errors'
import { requirePermission, type AuthUser } from './lib/guards'
import { guard, resultValidator } from './lib/result'
import type { UserRole } from './lib/constants'

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const DEFAULT_APPROVAL_LIMITS: Record<string, number | null> = {
  owner: null,
  supervisor: 200000,
  harvesting_lead: 50000,
  storekeeper: 200000,
  accountant: 1000000,
}

function authFrom(args: { userId: string; role: string }): AuthUser {
  return { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }
}

async function findLive(
  db: GenericDb,
  collection: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const found = await db
    .query(collection)
    .withIndex('by_app_id', (q: any) => q.eq('id', id))
    .first()
  const doc = (found as Record<string, unknown> | null) ?? null
  if (doc === null) {
    return null
  }
  if (doc['deleted_at'] !== null && doc['deleted_at'] !== undefined) {
    return null
  }
  return doc
}

async function sumAmount(
  db: GenericDb,
  collection: string,
  filters: Parameters<typeof listAll>[2],
): Promise<number> {
  const rows = await listAll(db, collection, filters)
  return rows.reduce(
    (sum, row) => sum + (typeof row['amount_piastres'] === 'number' ? row['amount_piastres'] : 0),
    0,
  )
}

export const approveExpense = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    body: v.any(),
    correlationId: v.string(),
  },
  returns: resultValidator(
    v.object({ status: v.number(), body: v.any(), replayed: v.boolean() }),
  ),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'expenses.approve')
      const body = args.body as Record<string, unknown>
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const decision = body['decision']
      if (decision !== 'approve' && decision !== 'reject') {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const note = body['note']
      if (note !== undefined && (typeof note !== 'string' || note.length > 1000)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const db = genericDb(ctx)
      const limitsDoc = await findLive(db, 'settings', 'approval_limits')
      const limits: Record<string, unknown> = limitsDoc ?? DEFAULT_APPROVAL_LIMITS
      // A missing or null non-owner ceiling means "not allowed", never "unlimited".
      const rawLimit = limits[auth.role]
      const limit = auth.role === 'owner' ? null : typeof rawLimit === 'number' ? rawLimit : 0
      const row = await findRowByAppId(db, 'expenses', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const expense = row.doc
      if (expense['deleted_at'] !== null && expense['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      if (expense['status'] === 'approved' || expense['status'] === 'rejected') {
        throw ApiError.make('ALREADY_DECIDED')
      }
      const amount = typeof expense['amount_piastres'] === 'number' ? expense['amount_piastres'] : 0
      if (limit !== null && amount > limit) {
        throw ApiError.make('APPROVAL_LIMIT_EXCEEDED', {
          limit_piastres: limit,
          amount_piastres: amount,
        })
      }
      const nowIso = new Date().toISOString()
      const patch: Record<string, unknown> = {
        status: decision === 'approve' ? 'approved' : 'rejected',
        approved_by: auth.id,
        approved_at: nowIso,
      }
      if (note !== undefined) {
        patch['note'] = note
      }
      const currentRev = typeof expense['rev'] === 'number' ? expense['rev'] : 1
      await db.patch('expenses', row.docId, {
        ...patch,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: currentRev + 1,
      })
      const merged = { ...expense, ...patch, updated_at: nowIso, updated_by: auth.id, rev: currentRev + 1 }
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'approve',
        collection: 'expenses',
        docId: args.id,
        changes: diffChanges(expense, merged, Object.keys(patch)),
        correlationId: args.correlationId,
      })
      return {
        status: 200,
        body: { data: withoutSystemFields(merged) },
        replayed: false,
      }
    })
  },
})

export const pettyCashBalance = internalQuery({
  args: { userId: v.string(), role: roleValidator, id: v.string() },
  returns: resultValidator(v.object({ status: v.number(), body: v.any(), replayed: v.boolean() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'expenses.read')
      const db = genericDb(ctx)
      const account = await findLive(db, 'petty_cash', args.id)
      if (account === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const opening =
        typeof account['opening_balance_piastres'] === 'number'
          ? account['opening_balance_piastres']
          : 0
      const transfersIn = await sumAmount(db, 'petty_cash_transfers', [
        { field: 'to_account', op: '==', value: args.id },
      ])
      const transfersOut = await sumAmount(db, 'petty_cash_transfers', [
        { field: 'from_account', op: '==', value: args.id },
      ])
      const cashPayments = await sumAmount(db, 'payments', [
        { field: 'petty_cash_id', op: '==', value: args.id },
        { field: 'direction', op: '==', value: 'in' },
      ])
      const cashExpenses = await sumAmount(db, 'expenses', [
        { field: 'petty_cash_id', op: '==', value: args.id },
        { field: 'status', op: '==', value: 'approved' },
      ])
      return {
        status: 200,
        body: {
          data: {
            opening_balance_piastres: opening,
            transfers_in_piastres: transfersIn,
            transfers_out_piastres: transfersOut,
            cash_payments_piastres: cashPayments,
            cash_expenses_piastres: cashExpenses,
            current_balance_piastres:
              opening + transfersIn - transfersOut + cashPayments - cashExpenses,
          },
        },
        replayed: false,
      }
    })
  },
})
