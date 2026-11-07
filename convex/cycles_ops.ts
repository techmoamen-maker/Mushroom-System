import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { diffChanges, writeAudit } from './lib/audit'
import {
  completeDoc,
  findByAppId,
  findRowByAppId,
  genericDb,
  listDocuments,
  withoutSystemFields,
  type GenericDb,
} from './lib/db'
import { createRecord, storedFieldsFor, type WriteContext } from './lib/crud'
import { newId } from './lib/crypto'
import { ApiError } from './lib/errors'
import { parseFieldValue, parseWriteBody, type FieldSpec, type ResourceConfig } from './lib/fields'
import { allocateNumericId, assertNoActiveCycle, releaseActiveCycle } from './lib/guards'
import { hasPermission, type Permission, type UserRole } from './lib/constants'
import { MONEY_CAP_PIASTRES, WEIGHT_CAP_G, cycleReadConfig } from './lib/resources'
import { guard, resultValidator } from './lib/result'
import { withIdempotency } from './lib/idempotency'

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const docValidator = v.record(v.string(), v.any())

const CYCLE_PHASES = [
  'incubation',
  'casing',
  'pinning',
  'harvesting',
  'rest',
  'steam_out',
  'closed',
] as const

type CyclePhase = (typeof CYCLE_PHASES)[number]

const ALLOWED_TRANSITIONS: Record<CyclePhase, readonly CyclePhase[]> = {
  incubation: ['casing'],
  casing: ['pinning'],
  pinning: ['harvesting'],
  harvesting: ['rest', 'harvesting'],
  rest: ['harvesting'],
  steam_out: ['closed'],
  closed: [],
}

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

const PATCH_FIELDS: Record<string, FieldSpec> = { ...SETUP_FIELDS }
delete PATCH_FIELDS['greenhouse_id']

/* A cycle created as `new` advances only through /phase; migrated batches may backfill. */
const BACKFILL_FIELDS = ['start_date', 'current_phase', 'phase_start_date'] as const

const cycleCreateConfig: ResourceConfig = {
  segment: 'cycles',
  collection: 'cycles',
  read: 'cycles.read',
  create: 'cycles.create',
  update: null,
  remove: null,
  fields: SETUP_FIELDS,
  required: CREATE_REQUIRED,
  filters: {},
}

const cyclePatchConfig: ResourceConfig = {
  ...cycleReadConfig,
  fields: PATCH_FIELDS,
  required: [],
  update: 'cycles.update',
}

function requirePermission(role: UserRole, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw ApiError.make('FORBIDDEN', { permission })
  }
}

function writeContext(args: { userId: string; role: string; correlationId: string }): WriteContext {
  return {
    auth: { id: args.userId, name: '', role: args.role as UserRole, permissions: [] },
    correlationId: args.correlationId,
    nowIso: new Date().toISOString(),
  }
}

async function appendPhaseHistory(
  ctx: MutationCtx,
  input: {
    chamberId: string
    cycleId: string
    fromPhase: string | null
    toPhase: string
    effectiveAt: string
    isManualOverride: boolean
    reason: string | null
    actor: string
  },
): Promise<void> {
  const db = genericDb(ctx)
  const doc = {
    ...completeDoc('chamber_phase_history', {
      chamber_id: input.chamberId,
      cycle_id: input.cycleId,
      from_phase: input.fromPhase,
      to_phase: input.toPhase,
      effective_at: input.effectiveAt,
      is_manual_override: input.isManualOverride,
      reason: input.reason,
    }),
    id: newId(),
    created_at: input.effectiveAt,
    created_by: input.actor,
  }
  await db.insert('chamber_phase_history', doc)
}

async function requireCycle(
  db: GenericDb,
  id: string,
): Promise<{ docId: unknown; doc: Record<string, unknown> }> {
  const row = await findRowByAppId(db, 'cycles', id)
  if (row === null) {
    throw ApiError.make('NOT_FOUND')
  }
  return row
}

export const create = internalMutation({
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
      requirePermission(args.role as UserRole, 'cycles.create')
      const parsed = parseWriteBody(cycleCreateConfig, args.body, 'create')
      const wc = writeContext(args)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const db = genericDb(ctx)
          const greenhouse = await findRowByAppId(db, 'greenhouses', String(parsed['greenhouse_id']))
          if (greenhouse === null) {
            throw ApiError.make('NOT_FOUND', { field: 'greenhouse_id' })
          }
          const variety = await findRowByAppId(db, 'varieties', String(parsed['variety_id']))
          if (variety === null) {
            throw ApiError.make('NOT_FOUND', { field: 'variety_id' })
          }
          const id = await allocateNumericId(ctx, 'cycles')

          const year = String(parsed['start_date']).slice(0, 4)
          const counterKey = `cycle_seq_${String(parsed['greenhouse_id'])}_${year}`
          const meta = await findRowByAppId(db, 'meta', 'counters')
          const counters =
            meta === null
              ? {}
              : ((meta.doc['counters'] as Record<string, number> | undefined) ?? {})
          const seq = (counters[counterKey] ?? 0) + 1
          const nextCounters = { ...counters, [counterKey]: seq }
          if (meta === null) {
            await db.insert('meta', {
              id: 'counters',
              counters: nextCounters,
              updated_at: wc.nowIso,
              rev: 1,
            })
          } else {
            await db.patch('meta', meta.docId, {
              counters: nextCounters,
              updated_at: wc.nowIso,
              rev: Number(meta.doc['rev'] ?? 0) + 1,
            })
          }
          const batchId = `${String(greenhouse.doc['code'])}-B${year}-${String(seq).padStart(2, '0')}`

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
          const created = await createRecord(ctx, cycleCreateConfig, data, wc, { id })
          await appendPhaseHistory(ctx, {
            chamberId: String(parsed['greenhouse_id']),
            cycleId: id,
            fromPhase: null,
            toPhase: String(data['current_phase']),
            effectiveAt: wc.nowIso,
            isManualOverride: false,
            reason: null,
            actor: args.userId,
          })
          return { status: 201, body: { data: created } }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'cycles:create' },
      )
    })
  },
})

export const patch = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    body: v.any(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(args.role as UserRole, 'cycles.update')
      const parsed = parseWriteBody(cyclePatchConfig, args.body, 'update')
      const wc = writeContext(args)
      const db = genericDb(ctx)
      const row = await requireCycle(db, args.id)
      const current = row.doc
      if (current['status'] === 'closed' || current['status'] === 'abandoned') {
        throw ApiError.make('CYCLE_CLOSED')
      }
      if (current['setup_mode'] !== 'migrated') {
        for (const field of BACKFILL_FIELDS) {
          if (parsed[field] !== undefined) {
            throw ApiError.make('FIELD_DERIVED', { field })
          }
        }
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      const merged: Record<string, unknown> = {
        ...current,
        ...parsed,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: args.expectedRev + 1,
      }
      const { _id, _creationTime, ...patchFields } = merged as Record<string, unknown> & {
        _id?: unknown
        _creationTime?: unknown
      }
      void _id
      void _creationTime
      await db.patch('cycles', row.docId, {
        ...parsed,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: args.expectedRev + 1,
      })
      if (
        parsed['current_phase'] !== undefined &&
        parsed['current_phase'] !== current['current_phase']
      ) {
        await appendPhaseHistory(ctx, {
          chamberId: String(merged['greenhouse_id']),
          cycleId: args.id,
          fromPhase: (current['current_phase'] as string | undefined) ?? null,
          toPhase: String(parsed['current_phase']),
          effectiveAt: wc.nowIso,
          isManualOverride: false,
          reason: 'migration',
          actor: args.userId,
        })
      }
      await writeAudit(ctx, {
        at: wc.nowIso,
        actor: args.userId,
        action: 'update',
        collection: 'cycles',
        docId: args.id,
        changes: diffChanges(current, merged, Object.keys(parsed)),
        correlationId: args.correlationId,
      })
      return withoutSystemFields(patchFields)
    })
  },
})

export const move = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    greenhouseId: v.string(),
    reason: v.union(v.string(), v.null()),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(args.role as UserRole, 'cycles.update')
      if (args.greenhouseId.length === 0 || args.greenhouseId.length > 120) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'greenhouse_id' })
      }
      if (args.reason !== null && args.reason.length > 1000) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'reason' })
      }
      const wc = writeContext(args)
      const db = genericDb(ctx)
      const row = await requireCycle(db, args.id)
      const current = row.doc
      if (current['status'] !== 'active') {
        throw ApiError.make('CYCLE_CLOSED')
      }
      const target = args.greenhouseId
      if (target === current['greenhouse_id']) {
        return withoutSystemFields(current)
      }
      const greenhouse = await findRowByAppId(db, 'greenhouses', target)
      if (greenhouse === null) {
        throw ApiError.make('NOT_FOUND', { field: 'greenhouse_id' })
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      await assertNoActiveCycle(ctx, target, args.id)
      await releaseActiveCycle(ctx, String(current['greenhouse_id']), args.id)
      const merged = {
        ...current,
        greenhouse_id: target,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: args.expectedRev + 1,
      }
      await db.patch('cycles', row.docId, {
        greenhouse_id: target,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: args.expectedRev + 1,
      })
      await writeAudit(ctx, {
        at: wc.nowIso,
        actor: args.userId,
        action: 'move',
        collection: 'cycles',
        docId: args.id,
        changes: {
          greenhouse_id: { from: current['greenhouse_id'], to: target },
          ...(args.reason === null ? {} : { reason: { from: null, to: args.reason } }),
        },
        correlationId: args.correlationId,
      })
      return withoutSystemFields(merged)
    })
  },
})

export const phase = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    toPhase: v.string(),
    effectiveAt: v.union(v.string(), v.null()),
    isManualOverride: v.boolean(),
    reason: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(args.role as UserRole, 'cycles.phase')
      if (!(CYCLE_PHASES as readonly string[]).includes(args.toPhase)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'to_phase' })
      }
      if (args.isManualOverride && (args.reason === null || args.reason.trim() === '')) {
        throw ApiError.make('REASON_REQUIRED')
      }
      if (args.reason !== null && args.reason.length > 1000) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'reason' })
      }
      const wc = writeContext(args)
      const db = genericDb(ctx)
      const row = await requireCycle(db, args.id)
      const cycle = row.doc
      if (cycle['status'] === 'closed' || cycle['status'] === 'abandoned') {
        throw ApiError.make('CYCLE_CLOSED')
      }
      const currentPhase = cycle['current_phase'] as CyclePhase
      if (!args.isManualOverride) {
        const allowed = ALLOWED_TRANSITIONS[currentPhase] ?? []
        if (!allowed.includes(args.toPhase as CyclePhase)) {
          throw ApiError.make('INVALID_PHASE_TRANSITION', {
            from: currentPhase,
            to: args.toPhase,
          })
        }
        if (args.toPhase === 'closed') {
          throw ApiError.make('INVALID_PHASE_TRANSITION', {
            reason: 'close via /cycles/:id/close',
          })
        }
      }
      const effectiveAt = args.effectiveAt ?? wc.nowIso
      const patchFields: Record<string, unknown> = {
        current_phase: args.toPhase,
        phase_start_date: effectiveAt.slice(0, 10),
      }
      if (args.toPhase === 'harvesting' && currentPhase === 'harvesting') {
        patchFields['active_flush'] = Math.min(3, Number(cycle['active_flush'] ?? 1) + 1)
      }
      const rev = Number(cycle['rev'] ?? 0)
      const merged = {
        ...cycle,
        ...patchFields,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: rev + 1,
      }
      await db.patch('cycles', row.docId, {
        ...patchFields,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: rev + 1,
      })
      await appendPhaseHistory(ctx, {
        chamberId: String(cycle['greenhouse_id']),
        cycleId: args.id,
        fromPhase: currentPhase,
        toPhase: args.toPhase,
        effectiveAt,
        isManualOverride: args.isManualOverride,
        reason: args.reason,
        actor: args.userId,
      })
      await writeAudit(ctx, {
        at: wc.nowIso,
        actor: args.userId,
        action: 'phase_change',
        collection: 'cycles',
        docId: args.id,
        changes: { current_phase: { from: currentPhase, to: args.toPhase } },
        correlationId: args.correlationId,
      })
      return withoutSystemFields(merged)
    })
  },
})

export const close = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    closeNote: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(args.role as UserRole, 'cycles.close')
      if (args.closeNote !== null && args.closeNote.length > 2000) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'close_note' })
      }
      const wc = writeContext(args)
      const db = genericDb(ctx)
      const row = await requireCycle(db, args.id)
      const cycle = row.doc
      if (cycle['status'] === 'closed') {
        throw ApiError.make('CYCLE_ALREADY_CLOSED')
      }
      const draftExpenses = await listDocuments(db, 'expenses', {
        limit: 1,
        cursor: null,
        sortField: 'created_at',
        direction: 'asc',
        filters: [
          { field: 'cycle_id', op: '==', value: args.id },
          { field: 'status', op: 'in', value: ['draft', 'pending_approval'] },
        ],
        includeDeleted: false,
      })
      if (draftExpenses.data.length > 0) {
        throw ApiError.make('CYCLE_HAS_DRAFT_DOCS', { reason: 'expenses' })
      }
      const rev = Number(cycle['rev'] ?? 0)
      const patchFields: Record<string, unknown> = {
        status: 'closed',
        current_phase: 'closed',
        closed_at: wc.nowIso,
        closed_by: args.userId,
        close_note: args.closeNote,
      }
      const merged = {
        ...cycle,
        ...patchFields,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: rev + 1,
      }
      await db.patch('cycles', row.docId, {
        ...patchFields,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: rev + 1,
      })
      await appendPhaseHistory(ctx, {
        chamberId: String(cycle['greenhouse_id']),
        cycleId: args.id,
        fromPhase: (cycle['current_phase'] as string | undefined) ?? null,
        toPhase: 'closed',
        effectiveAt: wc.nowIso,
        isManualOverride: false,
        reason: null,
        actor: args.userId,
      })
      await releaseActiveCycle(ctx, String(cycle['greenhouse_id']), args.id)
      await writeAudit(ctx, {
        at: wc.nowIso,
        actor: args.userId,
        action: 'close_cycle',
        collection: 'cycles',
        docId: args.id,
        changes: { status: { from: cycle['status'], to: 'closed' } },
        correlationId: args.correlationId,
      })
      return withoutSystemFields(merged)
    })
  },
})

export const amend = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    reason: v.string(),
    changes: v.array(v.object({ field: v.string(), value: v.any() })),
    correlationId: v.string(),
  },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(args.role as UserRole, 'cycles.amend_closed')
      if (args.reason.trim() === '' || args.reason.length > 1000) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'reason' })
      }
      if (args.changes.length < 1 || args.changes.length > 20) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'changes' })
      }
      const wc = writeContext(args)
      const db = genericDb(ctx)
      const row = await requireCycle(db, args.id)
      const current = row.doc
      if (current['status'] !== 'closed') {
        throw ApiError.make('VALIDATION_FAILED', { reason: 'cycle is not closed' })
      }
      const patchFields: Record<string, unknown> = {}
      const changes: Record<string, { from: unknown; to: unknown }> = {}
      for (const change of args.changes) {
        const spec = SETUP_FIELDS[change.field]
        if (spec === undefined) {
          throw ApiError.make('VALIDATION_FAILED', { field: change.field })
        }
        const value = parseFieldValue(spec, change.value, change.field)
        patchFields[change.field] = value
        changes[change.field] = { from: current[change.field], to: value }
      }
      patchFields['amended_after_close'] = true
      const rev = Number(current['rev'] ?? 0)
      const merged = {
        ...current,
        ...patchFields,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: rev + 1,
      }
      await db.patch('cycles', row.docId, {
        ...patchFields,
        updated_at: wc.nowIso,
        updated_by: args.userId,
        rev: rev + 1,
      })
      await writeAudit(ctx, {
        at: wc.nowIso,
        actor: args.userId,
        action: 'amend_closed',
        collection: 'cycles',
        docId: args.id,
        changes,
        correlationId: args.correlationId,
      })
      return withoutSystemFields(merged)
    })
  },
})

export const byBatch = internalQuery({
  args: { userId: v.string(), role: roleValidator, batchId: v.string() },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(args.role as UserRole, 'cycles.read')
      const page = await listDocuments(genericDb(ctx), 'cycles', {
        limit: 1,
        cursor: null,
        sortField: 'created_at',
        direction: 'desc',
        filters: [{ field: 'batch_id', op: '==', value: args.batchId }],
        includeDeleted: false,
      })
      const cycle = page.data[0]
      if (cycle === undefined) {
        throw ApiError.make('NOT_FOUND', { field: 'batch_id' })
      }
      return cycle
    })
  },
})

export const schedule = internalQuery({
  args: { userId: v.string(), role: roleValidator, id: v.string() },
  returns: resultValidator(v.any()),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(args.role as UserRole, 'cycles.read')
      const db = genericDb(ctx)
      const cycle = await findByAppId(db, 'cycles', args.id)
      if (cycle === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const variety = await findByAppId(db, 'varieties', String(cycle['variety_id']))
      if (variety === null) {
        throw ApiError.make('NOT_FOUND', { field: 'variety_id' })
      }
      const template = (variety['phase_template'] as Array<{
        phase: string
        default_days: number
      }>) ?? []
      const base = new Date(
        `${String(cycle['phase_start_date'] ?? cycle['start_date'])}T00:00:00.000Z`,
      )
      const phases = template.map((item) => {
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
      return { phases, next_alert_at: last?.end_date ?? null }
    })
  },
})
