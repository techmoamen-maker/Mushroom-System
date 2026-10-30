import { Router } from 'express'
import { z } from 'zod'
import { writeAudit, diffChanges } from '../lib/audit'
import { type AuthContext } from '../lib/auth'
import type { ServerContext } from '../lib/context'
import { parseFieldValue, parseWriteBody, type FieldSpec } from '../lib/crud'
import { ApiError, sendData } from '../lib/errors'
import {
  allocateNumericId,
  assertNoActiveCycle,
  parseIfMatch,
  permissionMiddleware,
  releaseActiveCycle,
} from '../lib/guards'
import { asyncRoute } from '../lib/http'
import { withIdempotency } from '../lib/idempotency'
import { cycleReadConfig, MONEY_CAP_PIASTRES, WEIGHT_CAP_G } from '../lib/resources'
import { crudRouter } from '../lib/crud'
import {
  CYCLE_PHASES,
  type CyclePhase,
} from '../../src/lib/data/schema/conventions'
import type { CycleDoc, VarietyDoc } from '../../src/lib/data/schema'

const SETUP_FIELDS: Record<string, FieldSpec> = {
  cycle_number: { t: 'text', max: 120 },
  variety_id: { t: 'id' },
  greenhouse_id: { t: 'id' },
  start_date: { t: 'date' },
  setup_mode: { t: 'enum', values: ['new', 'migrated'] },
  current_phase: { t: 'enum', values: CYCLE_PHASES },
  phase_start_date: { t: 'date', nullable: true },
  active_flush: { t: 'int', min: 1, max: 3, nullable: true },
  compost_supplier_id: { t: 'id', nullable: true },
  compost_qty_g: { t: 'int', min: 0, max: WEIGHT_CAP_G, nullable: true },
  compost_dry_weight_g: { t: 'int', min: 1, max: WEIGHT_CAP_G, nullable: true },
  compost_type: { t: 'enum', values: ['phase2', 'phase3'], nullable: true },
  lot_number: { t: 'text', max: 120, nullable: true },
  spawn_qty_g: { t: 'int', min: 0, max: WEIGHT_CAP_G, nullable: true },
  casing_qty_g: { t: 'int', min: 0, max: WEIGHT_CAP_G, nullable: true },
  initial_investment_piastres: { t: 'int', min: 0, max: MONEY_CAP_PIASTRES, nullable: true },
}

const CREATE_REQUIRED = ['cycle_number', 'variety_id', 'greenhouse_id', 'start_date', 'setup_mode']

/**
 * `PATCH /cycles/:id` may not move the batch to another chamber: that needs the
 * active-cycle map and the old chamber's guard, so it has its own endpoint.
 */
const PATCH_FIELDS: Record<string, FieldSpec> = { ...SETUP_FIELDS }
delete PATCH_FIELDS['greenhouse_id']

/**
 * A cycle created as `new` advances its phase through `POST /cycles/:id/phase`, which
 * enforces `ALLOWED_TRANSITIONS` and writes history. Only a `migrated` batch may
 * backfill its start date and phase directly.
 */
const BACKFILL_FIELDS = ['start_date', 'current_phase', 'phase_start_date'] as const

const moveSchema = z.object({
  greenhouse_id: z.string().min(1).max(120),
  reason: z.string().max(1000).optional(),
})

const phaseSchema = z.object({
  to_phase: z.enum(CYCLE_PHASES as [CyclePhase, ...CyclePhase[]]),
  effective_at: z.string().optional(),
  is_manual_override: z.boolean(),
  reason: z.string().max(1000).optional(),
})

const closeSchema = z.object({
  close_note: z.string().max(2000).optional(),
  flush3_decision: z.enum(['continue', 'stop']).optional(),
})

const amendSchema = z.object({
  reason: z.string().min(1).max(1000),
  changes: z
    .array(z.object({ field: z.string().min(1), value: z.unknown() }))
    .min(1)
    .max(20),
})

const ALLOWED_TRANSITIONS: Record<CyclePhase, readonly CyclePhase[]> = {
  incubation: ['casing'],
  casing: ['pinning'],
  pinning: ['harvesting'],
  harvesting: ['rest', 'harvesting'],
  rest: ['harvesting'],
  steam_out: ['closed'],
  closed: [],
}

function cycleOf(doc: Record<string, unknown>): CycleDoc & { id: string } {
  return doc as unknown as CycleDoc & { id: string }
}

export function cyclesRoute(ctx: ServerContext): Router {
  const router = Router()
  router.use(crudRouter(ctx, cycleReadConfig))

  router.post(
    '/cycles',
    permissionMiddleware(ctx, 'cycles.create'),
    asyncRoute(async (req, res) => {
      const parsed = parseWriteBody(
        {
          segment: 'cycles',
          collection: 'cycles',
          read: 'cycles.read',
          create: 'cycles.create',
          update: null,
          remove: null,
          fields: SETUP_FIELDS,
          required: CREATE_REQUIRED,
          filters: {},
        },
        req.body,
        'create',
      )
      const auth = req.auth as AuthContext
      const result = await withIdempotency(ctx, req, req.body, async () => {
        const created = await ctx.repo.transaction(async (tx) => {
          const greenhouse = await tx.get('greenhouses', String(parsed['greenhouse_id']))
          if (greenhouse === null) {
            throw ApiError.make('NOT_FOUND', { field: 'greenhouse_id' })
          }
          const variety = await tx.get('varieties', String(parsed['variety_id']))
          if (variety === null) {
            throw ApiError.make('NOT_FOUND', { field: 'variety_id' })
          }
          const id = await allocateNumericId(tx, 'cycles')
          await assertNoActiveCycle(ctx, tx, String(parsed['greenhouse_id']), id)

          const year = String(parsed['start_date']).slice(0, 4)
          const counterKey = `cycle_seq_${String(parsed['greenhouse_id'])}_${year}`
          const meta = await tx.get('meta', 'counters')
          const counters =
            meta === null ? {} : ((meta['counters'] as Record<string, number> | undefined) ?? {})
          const seq = (counters[counterKey] ?? 0) + 1
          const nextCounters = { ...counters, [counterKey]: seq }
          if (meta === null) {
            await tx.create('meta', { id: 'counters', data: { counters: nextCounters }, actor: 'system' })
          } else {
            await tx.update('meta', 'counters', { counters: nextCounters }, meta['rev'] as number, 'system')
          }
          const batchId = `${String(greenhouse['code'])}-B${year}-${String(seq).padStart(2, '0')}`

          const now = ctx.now().toISOString()
          const data: Record<string, unknown> = {
            ...parsed,
            batch_id: batchId,
            status: 'active',
            current_phase: parsed['current_phase'] ?? 'incubation',
            phase_start_date: parsed['phase_start_date'] ?? parsed['start_date'],
            active_flush: parsed['active_flush'] ?? 1,
            closed_at: null,
            closed_by: null,
            close_note: null,
            amended_after_close: false,
          }
          const doc = await tx.create('cycles', { id, data, actor: auth.user.id })
          await tx.append('chamber_phase_history', {
            actor: auth.user.id,
            data: {
              chamber_id: String(parsed['greenhouse_id']),
              cycle_id: id,
              from_phase: null,
              to_phase: data['current_phase'],
              effective_at: now,
              is_manual_override: false,
              reason: null,
            },
          })
          await writeAudit(tx, {
            at: now,
            actor: auth.user.id,
            action: 'create',
            collection: 'cycles',
            docId: id,
            changes: diffChanges(null, data),
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
          return { ...doc, id }
        })
        return { status: 201, body: { data: created } }
      })
      if (result.replayed) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result.replayed ? 200 : result.status).json(result.body)
    }),
  )

  router.patch(
    '/cycles/:id',
    permissionMiddleware(ctx, 'cycles.update'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const patch = parseWriteBody(
        {
          segment: 'cycles',
          collection: 'cycles',
          read: 'cycles.read',
          create: null,
          update: 'cycles.update',
          remove: null,
          fields: PATCH_FIELDS,
          required: [],
          filters: {},
        },
        req.body,
        'update',
      )
      const auth = req.auth as AuthContext
      const updated = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('cycles', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        if (current['status'] === 'closed' || current['status'] === 'abandoned') {
          throw ApiError.make('CYCLE_CLOSED')
        }
        if (current['setup_mode'] !== 'migrated') {
          for (const field of BACKFILL_FIELDS) {
            if (patch[field] !== undefined) {
              throw ApiError.make('FIELD_DERIVED', { field })
            }
          }
        }
        const next = await tx.update('cycles', id, patch, rev, auth.user.id)
        if (
          patch['current_phase'] !== undefined &&
          patch['current_phase'] !== current['current_phase']
        ) {
          await tx.append('chamber_phase_history', {
            actor: auth.user.id,
            data: {
              chamber_id: String(next['greenhouse_id']),
              cycle_id: id,
              from_phase: current['current_phase'] ?? null,
              to_phase: patch['current_phase'],
              effective_at: ctx.now().toISOString(),
              is_manual_override: false,
              reason: 'migration',
            },
          })
        }
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'update',
          collection: 'cycles',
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

  /**
   * Moving an active batch to another chamber touches the one-active-cycle map for
   * both chambers, so it cannot go through the generic PATCH (R9/§8).
   */
  router.post(
    '/cycles/:id/move',
    permissionMiddleware(ctx, 'cycles.update'),
    asyncRoute(async (req, res) => {
      const parsed = moveSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const auth = req.auth as AuthContext
      const result = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('cycles', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        if (current['status'] !== 'active') {
          throw ApiError.make('CYCLE_CLOSED')
        }
        const target = parsed.data.greenhouse_id
        if (target === current['greenhouse_id']) {
          return { ...current, id }
        }
        const greenhouse = await tx.get('greenhouses', target)
        if (greenhouse === null) {
          throw ApiError.make('NOT_FOUND', { field: 'greenhouse_id' })
        }
        await assertNoActiveCycle(ctx, tx, target, id)
        await releaseActiveCycle(tx, String(current['greenhouse_id']), id)
        const next = await tx.update('cycles', id, { greenhouse_id: target }, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'move',
          collection: 'cycles',
          docId: id,
          changes: {
            greenhouse_id: { from: current['greenhouse_id'], to: target },
            ...(parsed.data.reason === undefined
              ? {}
              : { reason: { from: null, to: parsed.data.reason } }),
          },
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return { ...next, id }
      })
      sendData(res, result)
    }),
  )

  router.post(
    '/cycles/:id/phase',
    permissionMiddleware(ctx, 'cycles.phase'),
    asyncRoute(async (req, res) => {
      const parsed = phaseSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const id = req.params['id'] as string
      const body = parsed.data
      if (body.is_manual_override && (body.reason === undefined || body.reason.trim() === '')) {
        throw ApiError.make('REASON_REQUIRED')
      }
      const auth = req.auth as AuthContext
      const result = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('cycles', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        const cycle = cycleOf(current)
        if (cycle.status === 'closed' || cycle.status === 'abandoned') {
          throw ApiError.make('CYCLE_CLOSED')
        }
        if (!body.is_manual_override) {
          const allowed = ALLOWED_TRANSITIONS[cycle.current_phase] ?? []
          if (!allowed.includes(body.to_phase)) {
            throw ApiError.make('INVALID_PHASE_TRANSITION', {
              from: cycle.current_phase,
              to: body.to_phase,
            })
          }
          if (body.to_phase === 'closed') {
            throw ApiError.make('INVALID_PHASE_TRANSITION', { reason: 'close via /cycles/:id/close' })
          }
        }
        const now = body.effective_at ?? ctx.now().toISOString()
        const patch: Record<string, unknown> = {
          current_phase: body.to_phase,
          phase_start_date: now.slice(0, 10),
        }
        if (body.to_phase === 'harvesting' && cycle.current_phase === 'harvesting') {
          patch['active_flush'] = Math.min(3, (cycle.active_flush ?? 1) + 1)
        }
        const next = await tx.update('cycles', id, patch, cycle.rev, auth.user.id)
        await tx.append('chamber_phase_history', {
          actor: auth.user.id,
          data: {
            chamber_id: cycle.greenhouse_id,
            cycle_id: id,
            from_phase: cycle.current_phase,
            to_phase: body.to_phase,
            effective_at: now,
            is_manual_override: body.is_manual_override,
            reason: body.reason ?? null,
          },
        })
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'phase_change',
          collection: 'cycles',
          docId: id,
          changes: {
            current_phase: { from: cycle.current_phase, to: body.to_phase },
          },
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return { ...next, id }
      })
      sendData(res, result)
    }),
  )

  router.post(
    '/cycles/:id/close',
    permissionMiddleware(ctx, 'cycles.close'),
    asyncRoute(async (req, res) => {
      const parsed = closeSchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const id = req.params['id'] as string
      const auth = req.auth as AuthContext
      const result = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('cycles', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        const cycle = cycleOf(current)
        if (cycle.status === 'closed') {
          throw ApiError.make('CYCLE_ALREADY_CLOSED')
        }
        const draftExpenses = await ctx.repo.list('expenses', {
          limit: 1,
          cursor: null,
          sortField: 'created_at',
          direction: 'asc',
          filters: [
            { field: 'cycle_id', op: '==', value: id },
            { field: 'status', op: 'in', value: ['draft', 'pending_approval'] },
          ],
          includeDeleted: false,
        })
        if (draftExpenses.data.length > 0) {
          throw ApiError.make('CYCLE_HAS_DRAFT_DOCS', { reason: 'expenses' })
        }
        const now = ctx.now().toISOString()
        const next = await tx.update(
          'cycles',
          id,
          {
            status: 'closed',
            current_phase: 'closed',
            closed_at: now,
            closed_by: auth.user.id,
            close_note: parsed.data.close_note ?? null,
          },
          cycle.rev,
          auth.user.id,
        )
        await tx.append('chamber_phase_history', {
          actor: auth.user.id,
          data: {
            chamber_id: cycle.greenhouse_id,
            cycle_id: id,
            from_phase: cycle.current_phase,
            to_phase: 'closed',
            effective_at: now,
            is_manual_override: false,
            reason: null,
          },
        })
        await releaseActiveCycle(tx, cycle.greenhouse_id, id)
        await writeAudit(tx, {
          at: now,
          actor: auth.user.id,
          action: 'close_cycle',
          collection: 'cycles',
          docId: id,
          changes: { status: { from: cycle.status, to: 'closed' } },
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return { ...next, id }
      })
      sendData(res, result)
    }),
  )

  router.get(
    '/cycles/by-batch/:batchId',
    permissionMiddleware(ctx, 'cycles.read'),
    asyncRoute(async (req, res) => {
      const batchId = req.params['batchId'] as string
      const page = await ctx.repo.list('cycles', {
        limit: 1,
        cursor: null,
        sortField: 'created_at',
        direction: 'desc',
        filters: [{ field: 'batch_id', op: '==', value: batchId }],
        includeDeleted: false,
      })
      const cycle = page.data[0]
      if (cycle === undefined) {
        throw ApiError.make('NOT_FOUND', { field: 'batch_id' })
      }
      sendData(res, cycle)
    }),
  )

  router.get(
    '/cycles/:id/schedule',
    permissionMiddleware(ctx, 'cycles.read'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const cycleDoc = await ctx.repo.get('cycles', id)
      if (cycleDoc === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const cycle = cycleOf(cycleDoc)
      const varietyDoc = await ctx.repo.get('varieties', cycle.variety_id)
      if (varietyDoc === null) {
        throw ApiError.make('NOT_FOUND', { field: 'variety_id' })
      }
      const variety = varietyDoc as unknown as VarietyDoc
      const base = new Date(`${cycle.phase_start_date ?? cycle.start_date}T00:00:00.000Z`)
      const phases = variety.phase_template.map((item) => {
        const start = new Date(base)
        const end = new Date(base)
        end.setUTCDate(end.getUTCDate() + item.default_days - 1)
        base.setUTCDate(base.getUTCDate() + item.default_days)
        return {
          phase: item.phase,
          start_date: start.toISOString().slice(0, 10),
          end_date: end.toISOString().slice(0, 10),
          source: 'template' as const,
        }
      })
      const last = phases.at(phases.length - 1)
      sendData(res, { phases, next_alert_at: last?.end_date ?? null })
    }),
  )

  router.post(
    '/cycles/:id/amend',
    permissionMiddleware(ctx, 'cycles.amend_closed'),
    asyncRoute(async (req, res) => {
      const parsed = amendSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const id = req.params['id'] as string
      const auth = req.auth as AuthContext
      const result = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('cycles', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        if (current['status'] !== 'closed') {
          throw ApiError.make('VALIDATION_FAILED', { reason: 'cycle is not closed' })
        }
        const patch: Record<string, unknown> = {}
        const changes: Record<string, { from: unknown; to: unknown }> = {}
        for (const change of parsed.data.changes) {
          const spec = SETUP_FIELDS[change.field]
          if (spec === undefined) {
            throw ApiError.make('VALIDATION_FAILED', { field: change.field })
          }
          const value = parseFieldValue(spec, change.value, change.field)
          patch[change.field] = value
          changes[change.field] = { from: current[change.field], to: value }
        }
        patch['amended_after_close'] = true
        const next = await tx.update('cycles', id, patch, current['rev'] as number, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'amend_closed',
          collection: 'cycles',
          docId: id,
          changes,
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return { ...next, id }
      })
      sendData(res, result)
    }),
  )

  return router
}
