import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import {
  buildFilters,
  listDocuments,
  parseDirection,
  parseLimit,
  syncPage,
  findByAppId,
  findRowByAppId,
  genericDb,
} from './lib/db'
import { createRecord, deleteRecord, sanitizeDoc, updateRecord } from './lib/crud'
import { hasPermission, type Permission, type UserRole } from './lib/constants'
import { ApiError } from './lib/errors'
import { configBySegment } from './lib/resources'
import { parseWriteBody } from './lib/fields'
import { assertCycleOpen } from './lib/guards'
import { guard, resultValidator } from './lib/result'
import { withIdempotency } from './lib/idempotency'
import { APPEND_ONLY_COLLECTIONS, SYNC_UNSUPPORTED } from '../src/lib/data/schema'

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const userArg = {
  userId: v.string(),
  role: roleValidator,
}

const docValidator = v.record(v.string(), v.any())

function requirePermission(role: UserRole, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw ApiError.make('FORBIDDEN', { permission })
  }
}

function requireOwner(role: UserRole): void {
  if (role !== 'owner') {
    throw ApiError.make('FORBIDDEN', { reason: 'owner only' })
  }
}

export const list = internalQuery({
  args: {
    ...userArg,
    segment: v.string(),
    params: v.record(v.string(), v.string()),
  },
  returns: resultValidator(
    v.object({
      data: v.array(docValidator),
      next_cursor: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const config = configBySegment(args.segment)
      if (config === null) {
        throw ApiError.make('NOT_FOUND')
      }
      requirePermission(args.role as UserRole, config.read as Permission)
      const params = args.params
      if (params['offset'] !== undefined) {
        throw ApiError.make('INVALID_CURSOR')
      }
      const sortParam = params['sort']
      const sortField =
        sortParam !== undefined && sortParam !== ''
          ? (config.sortable ?? [config.sortField ?? 'created_at']).includes(sortParam)
            ? sortParam
            : (() => {
                throw ApiError.make('VALIDATION_FAILED', { field: 'sort' })
              })()
          : (config.sortField ?? 'created_at')
      const page = await listDocuments(genericDb(ctx), config.collection, {
        limit: parseLimit(params['limit'] ?? null),
        cursor: params['cursor'] ?? null,
        sortField,
        direction: parseDirection(params['direction'] ?? null, config.direction ?? 'desc'),
        filters: buildFilters(config, params),
        includeDeleted: false,
      })
      return { data: page.data.map((doc) => sanitizeDoc(config, doc)), next_cursor: page.next_cursor }
    })
  },
})

export const get = internalQuery({
  args: {
    ...userArg,
    segment: v.string(),
    id: v.string(),
  },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const config = configBySegment(args.segment)
      if (config === null) {
        throw ApiError.make('NOT_FOUND')
      }
      requirePermission(args.role as UserRole, config.read as Permission)
      const row = await findRowByAppId(genericDb(ctx), config.collection, args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const doc = { ...row.doc }
      if (doc['deleted_at'] !== null && doc['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      return sanitizeDoc(config, doc)
    })
  },
})

export const health = internalQuery({
  args: {},
  returns: resultValidator(
    v.object({ ok: v.boolean(), version: v.string(), time: v.string(), write_mode: v.string() }),
  ),
  handler: async (ctx) => {
    return await guard(async () => {
      const settings = await findByAppId(genericDb(ctx), 'settings', 'app')
      return {
        ok: true,
        version: '0.1.0',
        time: new Date().toISOString(),
        write_mode: (settings?.['write_mode'] as string | undefined) ?? 'api',
      }
    })
  },
})

export const create = internalMutation({
  args: {
    ...userArg,
    segment: v.string(),
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(
    v.object({ status: v.number(), body: v.any(), replayed: v.boolean() }),
  ),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const config = configBySegment(args.segment)
      if (config === null || config.create === null) {
        throw ApiError.make('NOT_FOUND')
      }
      requirePermission(args.role as UserRole, config.create as Permission)
      if (config.ownerOnly === true) {
        requireOwner(args.role as UserRole)
      }
      const parsed = parseWriteBody(config, args.body, 'create')
      const nowIso = new Date().toISOString()
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const created = await createRecord(
            ctx,
            config,
            parsed,
            { auth: { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }, correlationId: args.correlationId, nowIso },
          )
          return { status: 201, body: { data: sanitizeDoc(config, created) } }
        },
        args.correlationId,
        { userId: args.userId, endpoint: `data:create:${args.segment}` },
      )
    })
  },
})

export const update = internalMutation({
  args: {
    ...userArg,
    segment: v.string(),
    id: v.string(),
    body: v.any(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(docValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const config = configBySegment(args.segment)
      if (config === null || config.update === null) {
        throw ApiError.make('NOT_FOUND')
      }
      requirePermission(args.role as UserRole, config.update as Permission)
      if (config.ownerOnly === true) {
        requireOwner(args.role as UserRole)
      }
      const parsed = parseWriteBody(config, args.body, 'update')
      const updated = await updateRecord(
        ctx,
        config,
        args.id,
        parsed,
        args.expectedRev,
        {
          auth: { id: args.userId, name: '', role: args.role as UserRole, permissions: [] },
          correlationId: args.correlationId,
          nowIso: new Date().toISOString(),
        },
      )
      return sanitizeDoc(config, updated)
    })
  },
})

export const remove = internalMutation({
  args: {
    ...userArg,
    segment: v.string(),
    id: v.string(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(v.null()),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const config = configBySegment(args.segment)
      if (config === null || config.remove === null) {
        throw ApiError.make('NOT_FOUND')
      }
      requirePermission(args.role as UserRole, config.remove as Permission)
      if (config.ownerOnly === true) {
        requireOwner(args.role as UserRole)
      }
      await deleteRecord(ctx, config, args.id, args.expectedRev, {
        auth: { id: args.userId, name: '', role: args.role as UserRole, permissions: [] },
        correlationId: args.correlationId,
        nowIso: new Date().toISOString(),
      })
      return null
    })
  },
})

const SYNC_PERMISSIONS: Record<string, string> = {
  users: 'users.manage',
  settings: 'masterdata.read',
  devices: 'telemetry.read',
  greenhouses: 'masterdata.read',
  varieties: 'masterdata.read',
  partners: 'masterdata.read',
  suppliers: 'masterdata.read',
  customers: 'masterdata.read',
  price_list_items: 'masterdata.read',
  employees: 'masterdata.read',
  assets: 'masterdata.read',
  maintenance_logs: 'masterdata.read',
  cycles: 'cycles.read',
  chamber_phase_history: 'cycles.read',
  operational_logs: 'cycles.read',
  production: 'production.read',
  waste_logs: 'production.read',
  inventory_items: 'inventory.read',
  inventory_movements: 'inventory.read',
  invoices: 'sales.read',
  transactions: 'sales.read',
  payments: 'sales.read',
  expenses: 'expenses.read',
  petty_cash: 'expenses.read',
  petty_cash_transfers: 'expenses.read',
  payroll_entries: 'expenses.read',
  utility_readings: 'expenses.read',
  labour_entries: 'production.read',
  sensor_readings: 'telemetry.read',
  audit_log: 'audit.read',
}

const APPEND_ONLY = new Set<string>(APPEND_ONLY_COLLECTIONS)

const SERVER_ONLY_FIELDS: Record<string, readonly string[]> = {
  users: ['pin_hash'],
  devices: ['key_hash'],
}

function sanitizeSyncRow(name: string, row: Record<string, unknown>): Record<string, unknown> {
  const hidden = SERVER_ONLY_FIELDS[name]
  if (hidden === undefined) {
    return row
  }
  const out = { ...row }
  for (const field of hidden) {
    delete out[field]
  }
  return out
}

export const sync = internalQuery({
  args: {
    ...userArg,
    collection: v.string(),
    since: v.string(),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
    nowIso: v.string(),
  },
  returns: resultValidator(
    v.object({
      data: v.array(docValidator),
      next_cursor: v.union(v.string(), v.null()),
      server_time: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const permission = SYNC_PERMISSIONS[args.collection]
      if (
        permission === undefined ||
        (SYNC_UNSUPPORTED as readonly string[]).includes(args.collection) ||
        args.collection === 'sessions'
      ) {
        throw ApiError.make('SYNC_NOT_SUPPORTED', { collection: args.collection })
      }
      requirePermission(args.role as UserRole, permission as Permission)
      if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 200) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'limit', max: 200 })
      }
      if (Number.isNaN(Date.parse(args.since))) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'since' })
      }
      const sinceField = APPEND_ONLY.has(args.collection) ? 'created_at' : 'updated_at'
      const page = await syncPage(genericDb(ctx), args.collection, {
        since: args.since,
        sinceField,
        cursor: args.cursor,
        limit: args.limit,
      })
      return {
        data: page.data.map((row) => sanitizeSyncRow(args.collection, row)),
        next_cursor: page.next_cursor,
        server_time: args.nowIso,
      }
    })
  },
})

export const allocateNext = internalMutation({
  args: { userId: v.string(), role: roleValidator, collection: v.string() },
  returns: resultValidator(v.string()),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requireOwner(args.role as UserRole)
      const db = genericDb(ctx)
      const current = await findByAppId(db, 'meta', 'counters')
      const counters =
        current === null
          ? {}
          : ((current['counters'] as Record<string, number> | undefined) ?? {})
      const next = (counters[args.collection] ?? 0) + 1
      const nextCounters = { ...counters, [args.collection]: next }
      const nowIso = new Date().toISOString()
      if (current === null) {
        await db.insert('meta', {
          id: 'counters',
          counters: nextCounters,
          updated_at: nowIso,
          rev: 1,
        })
      } else {
        await db.patch('meta', (current as any)._id, {
          counters: nextCounters,
          updated_at: nowIso,
          rev: Number(current['rev'] ?? 0) + 1,
        })
      }
      return String(next)
    })
  },
})

/** Used by the specialized routes to assert a cycle is still open before a child write. */
export const assertCycleOpenQuery = internalMutation({
  args: { cycleId: v.union(v.string(), v.null()) },
  returns: resultValidator(v.null()),
  handler: async (ctx, args) => {
    return await guard(async () => {
      await assertCycleOpen(genericDb(ctx), args.cycleId)
      return null
    })
  },
})
