import { Router } from 'express'
import { z } from 'zod'
import { writeAudit, diffChanges } from '../lib/audit'
import { type AuthContext } from '../lib/auth'
import type { ServerContext } from '../lib/context'
import { ApiError, sendData } from '../lib/errors'
import { asyncRoute } from '../lib/http'
import { permissionMiddleware } from '../lib/guards'

const decisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(1000).optional(),
})

interface ApprovalLimits {
  owner: number | null
  supervisor: number
  harvesting_lead: number
  storekeeper: number
  accountant: number
}

export function financeRoute(ctx: ServerContext): Router {
  const router = Router()

  router.post(
    '/expenses/:id/approve',
    permissionMiddleware(ctx, 'expenses.approve'),
    asyncRoute(async (req, res) => {
      const parsed = decisionSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const id = req.params['id'] as string
      const auth = req.auth as AuthContext

      const limitsDoc = await ctx.repo.get('settings', 'approval_limits')
      const limits = (limitsDoc ?? {
        owner: null,
        supervisor: 200000,
        harvesting_lead: 50000,
        storekeeper: 200000,
        accountant: 1000000,
      }) as unknown as Partial<ApprovalLimits>
      // A missing or null non-owner ceiling means "not allowed", never "unlimited": only the
      // owner role is uncapped (PLAN-backend.md:196).
      const role = auth.user.role
      const rawLimit = limits[role]
      const limit = role === 'owner' ? null : typeof rawLimit === 'number' ? rawLimit : 0
      const expense = await ctx.repo.get('expenses', id)
      if (expense === null) {
        throw ApiError.make('NOT_FOUND')
      }
      if (expense['status'] === 'approved' || expense['status'] === 'rejected') {
        throw ApiError.make('ALREADY_DECIDED')
      }
      const amount = expense['amount_piastres'] as number
      if (limit !== null && amount > limit) {
        throw ApiError.make('APPROVAL_LIMIT_EXCEEDED', {
          limit_piastres: limit,
          amount_piastres: amount,
        })
      }

      const updated = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('expenses', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        const now = ctx.now().toISOString()
        const patch: Record<string, unknown> = {
          status: parsed.data.decision === 'approve' ? 'approved' : 'rejected',
          approved_by: auth.user.id,
          approved_at: now,
        }
        if (parsed.data.note !== undefined) {
          patch['note'] = parsed.data.note
        }
        const next = await tx.update('expenses', id, patch, current['rev'] as number, auth.user.id)
        await writeAudit(tx, {
          at: now,
          actor: auth.user.id,
          action: 'approve',
          collection: 'expenses',
          docId: id,
          changes: diffChanges(current, next, Object.keys(patch)),
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return { ...next, id }
      })
      sendData(res, updated)
    }),
  )

  router.get(
    '/petty-cash/:id/balance',
    permissionMiddleware(ctx, 'expenses.read'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const account = await ctx.repo.get('petty_cash', id)
      if (account === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const opening = (account['opening_balance_piastres'] as number | undefined) ?? 0
      const transfersIn = await ctx.repo.sum('petty_cash_transfers', 'amount_piastres', [
        { field: 'to_account', op: '==', value: id },
      ])
      const transfersOut = await ctx.repo.sum('petty_cash_transfers', 'amount_piastres', [
        { field: 'from_account', op: '==', value: id },
      ])
      const cashPayments = await ctx.repo.sum('payments', 'amount_piastres', [
        { field: 'petty_cash_id', op: '==', value: id },
        { field: 'direction', op: '==', value: 'in' },
      ])
      const cashExpenses = await ctx.repo.sum('expenses', 'amount_piastres', [
        { field: 'petty_cash_id', op: '==', value: id },
        { field: 'status', op: '==', value: 'approved' },
      ])
      sendData(res, {
        opening_balance_piastres: opening,
        transfers_in_piastres: transfersIn,
        transfers_out_piastres: transfersOut,
        cash_payments_piastres: cashPayments,
        cash_expenses_piastres: cashExpenses,
        current_balance_piastres:
          opening + transfersIn - transfersOut + cashPayments - cashExpenses,
      })
    }),
  )

  return router
}
