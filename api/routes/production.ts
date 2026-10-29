import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { writeAudit, diffChanges } from '../lib/audit'
import { type AuthContext } from '../lib/auth'
import type { ServerContext } from '../lib/context'
import { parseWriteBody } from '../lib/crud'
import { ApiError, sendData } from '../lib/errors'
import { assertCycleOpen, permissionMiddleware } from '../lib/guards'
import { asyncRoute } from '../lib/http'
import { withIdempotency } from '../lib/idempotency'
import { productionConfig } from '../lib/resources'

const MAX_BULK_ROWS = 50

export function productionRoute(ctx: ServerContext): Router {
  const router = Router()

  router.post(
    '/production/bulk',
    permissionMiddleware(ctx, 'production.create'),
    asyncRoute(async (req, res) => {
      const body = req.body as { rows?: unknown }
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
      const auth = req.auth as AuthContext

      const result = await withIdempotency(ctx, req, req.body, async () => {
        const created = await ctx.repo.transaction(async (tx) => {
          const out: Array<Record<string, unknown>> = []
          for (const row of rows) {
            await assertCycleOpen(tx, row['cycle_id'] as string)
            const id = randomUUID()
            const doc = await tx.create('production', { id, data: row, actor: auth.user.id })
            await writeAudit(tx, {
              at: ctx.now().toISOString(),
              actor: auth.user.id,
              action: 'create',
              collection: 'production',
              docId: id,
              changes: diffChanges(null, row),
              correlationId: req.correlationId,
              sessionId: auth.session.id,
            })
            out.push({ ...doc, id })
          }
          return out
        })
        return { status: 201, body: { data: created } }
      })

      if (result.replayed) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result.replayed ? 200 : result.status).json(result.body)
    }),
  )

  return router
}
