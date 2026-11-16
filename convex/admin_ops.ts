import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import { diffChanges, writeAudit } from './lib/audit'
import { completeDoc, findRowByAppId, genericDb, withoutSystemFields } from './lib/db'
import { listAll } from './lib/aggregate'
import { ApiError } from './lib/errors'
import { storedFieldsFor } from './lib/crud'
import { allocateNumericId, requirePermission, type AuthUser } from './lib/guards'
import { MONEY_CAP_PIASTRES } from './lib/resources'
import { guard, resultValidator } from './lib/result'
import type { UserRole } from './lib/constants'

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const USER_ROLES = ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'] as const

const SETTING_KEYS = ['app', 'approval_limits', 'thresholds', 'allocation'] as const

const outcomeValidator = v.object({
  status: v.number(),
  body: v.any(),
  replayed: v.boolean(),
})

function authFrom(args: { userId: string; role: string }): AuthUser {
  return { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }
}

function withoutPinHash(doc: Record<string, unknown>): Record<string, unknown> {
  const out = { ...doc }
  delete out['pin_hash']
  return out
}

/** The five role ceilings `settings/approval_limits` may carry (twin of api/routes/admin.ts:30). */
const APPROVAL_ROLES = ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'] as const

/**
 * The approval ceiling is the money answer `POST /expenses/:id/approve` reads
 * (`finance_ops.ts`), so a ceiling above the §8.3 money cap is not a bad row — it is an
 * authorization answer no plan fixed. Express refuses it (`api/routes/admin.ts:54-64`);
 * this is that check, unchanged: every role key must be an integer ≥ 0 within
 * MONEY_CAP_PIASTRES, and only `owner` may be null.
 */
function validateApprovalLimits(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): void {
  for (const field of Object.keys(patch)) {
    if (!(APPROVAL_ROLES as readonly string[]).includes(field)) {
      throw ApiError.make('VALIDATION_FAILED', { field, reason: 'not a role ceiling' })
    }
  }
  const merged = { ...current, ...patch }
  for (const role of APPROVAL_ROLES) {
    const value = merged[role]
    if (role === 'owner' && value === null) {
      continue
    }
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > MONEY_CAP_PIASTRES
    ) {
      throw ApiError.make('VALIDATION_FAILED', {
        field: role,
        reason: 'integer piastres within the money cap; only owner may be null',
      })
    }
  }
}

async function findLiveSettings(
  db: ReturnType<typeof genericDb>,
  key: string,
): Promise<Record<string, unknown> | null> {
  const found = await db
    .query('settings')
    .withIndex('by_app_id', (q: any) => q.eq('id', key))
    .first()
  return (found as Record<string, unknown> | null) ?? null
}

export const listUsers = internalQuery({
  args: {
    userId: v.string(),
    role: roleValidator,
    roleFilter: v.union(v.string(), v.null()),
    isActive: v.union(v.boolean(), v.null()),
  },
  returns: resultValidator(v.object({ data: v.array(v.any()), next_cursor: v.null() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'users.manage')
      const db = genericDb(ctx)
      const filters: Array<{ field: string; op: '=='; value: unknown }> = []
      if (args.roleFilter !== null) {
        filters.push({ field: 'role', op: '==', value: args.roleFilter })
      }
      if (args.isActive !== null) {
        filters.push({ field: 'is_active', op: '==', value: args.isActive })
      }
      const rows = await listAll(db, 'users', filters)
      rows.sort((a, b) => String(a['created_at']).localeCompare(String(b['created_at'])))
      const data = rows.slice(0, 200).map((row) => withoutSystemFields(withoutPinHash(row)))
      return { data, next_cursor: null }
    })
  },
})

export const insertUser = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    data: v.object({
      name: v.string(),
      role: v.string(),
      pin_hash: v.string(),
      is_active: v.boolean(),
      last_login_at: v.null(),
      failed_attempts: v.number(),
      locked_until: v.null(),
      color: v.string(),
    }),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'users.manage')
      const db = genericDb(ctx)
      const id = await allocateNumericId(ctx, 'users')
      const nowIso = new Date().toISOString()
      const doc = {
        ...completeDoc('users', { ...args.data }),
        id,
        ...storedFieldsFor('users', auth.id, nowIso),
      }
      await db.insert('users', doc)
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'create',
        collection: 'users',
        docId: id,
        changes: diffChanges(null, args.data as unknown as Record<string, unknown>),
        correlationId: args.correlationId,
      })
      return {
        status: 201,
        body: { data: withoutSystemFields(withoutPinHash(doc)) },
        replayed: false,
      }
    })
  },
})

export const patchUser = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    body: v.any(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'users.manage')
      if (typeof args.body !== 'object' || args.body === null || Array.isArray(args.body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const body = args.body as Record<string, unknown>
      const patch: Record<string, unknown> = {}
      if (body['name'] !== undefined) {
        if (typeof body['name'] !== 'string' || body['name'].length < 1 || body['name'].length > 120) {
          throw ApiError.make('VALIDATION_FAILED')
        }
        patch['name'] = body['name']
      }
      if (body['role'] !== undefined) {
        if (typeof body['role'] !== 'string' || !USER_ROLES.includes(body['role'] as UserRole)) {
          throw ApiError.make('VALIDATION_FAILED')
        }
        patch['role'] = body['role']
      }
      if (body['is_active'] !== undefined) {
        if (typeof body['is_active'] !== 'boolean') {
          throw ApiError.make('VALIDATION_FAILED')
        }
        patch['is_active'] = body['is_active']
      }
      if (body['color'] !== undefined) {
        if (typeof body['color'] !== 'string' || !/^[0-9A-Fa-f]{6}$/.test(body['color'])) {
          throw ApiError.make('VALIDATION_FAILED')
        }
        patch['color'] = body['color'].toUpperCase()
      }
      if (Object.keys(patch).length === 0) {
        throw ApiError.make('VALIDATION_FAILED', { reason: 'empty patch' })
      }
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'users', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      if (current['deleted_at'] !== null && current['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      if (args.id === auth.id && patch['is_active'] === false) {
        throw ApiError.make('FORBIDDEN', { reason: 'cannot deactivate yourself' })
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      const nowIso = new Date().toISOString()
      const next = {
        ...patch,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      }
      await db.patch('users', row.docId, next)
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'update',
        collection: 'users',
        docId: args.id,
        changes: diffChanges(current, { ...current, ...patch }, Object.keys(patch)),
        correlationId: args.correlationId,
      })
      return {
        status: 200,
        body: {
          data: withoutSystemFields(withoutPinHash({ ...current, ...patch, ...next })),
        },
        replayed: false,
      }
    })
  },
})

export const deleteUser = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'users.manage')
      if (args.id === auth.id) {
        throw ApiError.make('FORBIDDEN', { reason: 'cannot delete yourself' })
      }
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'users', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      if (current['deleted_at'] !== null && current['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      const nowIso = new Date().toISOString()
      await db.patch('users', row.docId, {
        deleted_at: nowIso,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      })
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'delete',
        collection: 'users',
        docId: args.id,
        correlationId: args.correlationId,
      })
      return { status: 204, body: null, replayed: false }
    })
  },
})

export const getSettings = internalQuery({
  args: { userId: v.string(), role: roleValidator },
  returns: resultValidator(v.object({ status: v.number(), body: v.any(), replayed: v.boolean() })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'users.manage')
      const db = genericDb(ctx)
      const out: Record<string, unknown> = {}
      for (const key of SETTING_KEYS) {
        const doc = await findLiveSettings(db, key)
        if (doc !== null) {
          if (key === 'thresholds') {
            const flat = (doc['thresholds'] as Record<string, unknown> | undefined) ?? {}
            out[key] = { ...flat, id: key, rev: doc['rev'] ?? 0 }
          } else {
            out[key] = withoutSystemFields({ ...doc, id: key })
          }
        }
      }
      return { status: 200, body: { data: out }, replayed: false }
    })
  },
})

export const patchSettings = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    key: v.string(),
    body: v.any(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'users.manage')
      if (!(SETTING_KEYS as readonly string[]).includes(args.key)) {
        throw ApiError.make('NOT_FOUND')
      }
      if (typeof args.body !== 'object' || args.body === null || Array.isArray(args.body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const patch = { ...(args.body as Record<string, unknown>) }
      delete patch['id']
      const isThresholds = args.key === 'thresholds'
      const fields: Record<string, unknown> = isThresholds ? { thresholds: patch } : patch
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'settings', args.key)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      if (args.key === 'approval_limits') {
        // Express validates before the revision check (api/routes/admin.ts:248-250), so a bad
        // ceiling answers VALIDATION_FAILED even against a stale rev — order kept.
        validateApprovalLimits(current, patch)
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      const nowIso = new Date().toISOString()
      const next = {
        ...fields,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      }
      await db.patch('settings', row.docId, next)
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'update',
        collection: 'settings',
        docId: args.key,
        changes: diffChanges(current, { ...current, ...fields }, Object.keys(fields)),
        correlationId: args.correlationId,
      })
      const updated = isThresholds
        ? { ...patch, id: args.key, rev: next.rev }
        : withoutSystemFields({ ...current, ...fields, ...next, id: args.key })
      return {
        status: 200,
        body: { data: updated },
        replayed: false,
      }
    })
  },
})

export const disableUser = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'users.manage')
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'users', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc as Record<string, unknown>
      if (current['deleted_at'] !== null && current['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      if (args.id === auth.id) {
        throw ApiError.make('FORBIDDEN', { reason: 'cannot disable yourself' })
      }
      const nowIso = new Date().toISOString()
      await db.patch('users', row.docId, {
        is_active: false,
        pin_hash: null,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: Number(current['rev'] ?? 0) + 1,
      })
      const sessions = await db.query('sessions')
        .withIndex('by_user', (q: any) => q.eq('user_id', String(current['id'])))
        .collect()
      for (const session of sessions) {
        const sdoc = session as Record<string, unknown>
        if (sdoc['revoked_at'] === null) {
          await db.patch('sessions', (sdoc as any)._id, {
            revoked_at: nowIso,
            updated_at: nowIso,
            updated_by: auth.id,
            rev: Number(sdoc['rev'] ?? 0) + 1,
          })
        }
      }
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'update',
        collection: 'users',
        docId: args.id,
        changes: diffChanges(current, { ...current, is_active: false, pin_hash: null }),
        correlationId: args.correlationId,
      })
      return {
        status: 200,
        body: { disabled: true, sessionCount: sessions.length },
        replayed: false,
      }
    })
  },
})

export const disableExtraUsersMutation = internalMutation({
  args: {},
  returns: v.object({
    disabledUsers: v.number(),
    revokedSessions: v.number(),
    forcedPinChange: v.number(),
  }),
  handler: async (ctx, _args): Promise<{ disabledUsers: number; revokedSessions: number; forcedPinChange: number }> => {
    const now = new Date().toISOString()
    const allUsers = await ctx.db.query('users').collect()

    let disabledUsers = 0
    let revokedSessions = 0
    let forcedPinChange = 0

    for (const user of allUsers) {
      const doc = user as Record<string, unknown>
      const id = String(doc['id'])
      const createdBy = String(doc['created_by'] ?? '')
      const isActive = doc['is_active'] === true
      const pinChangedAt = doc['pin_changed_at']
      const mustChangePin = doc['must_change_pin'] === true
      const docId = (doc as any)._id
      const rev = Number(doc['rev'] ?? 0)

      if (createdBy !== 'seed') {
        if (isActive) {
          await ctx.db.patch('users', docId, {
            is_active: false,
            pin_hash: null,
            updated_at: now,
            updated_by: 'system',
            rev: rev + 1,
          })
          disabledUsers++
        }
        for await (const session of ctx.db.query('sessions').withIndex('by_user', (q: any) => q.eq('user_id', id))) {
          const sdoc = session as Record<string, unknown>
          if (sdoc['revoked_at'] === null) {
            await ctx.db.patch('sessions', (sdoc as any)._id, {
              revoked_at: now,
              updated_at: now,
              updated_by: 'system',
              rev: Number(sdoc['rev'] ?? 0) + 1,
            })
            revokedSessions++
          }
        }
      } else {
        if (
          (pinChangedAt === null || pinChangedAt === undefined || pinChangedAt === '') &&
          !mustChangePin
        ) {
          await ctx.db.patch('users', docId, {
            must_change_pin: true,
            updated_at: now,
            updated_by: 'system',
            rev: rev + 1,
          })
          forcedPinChange++
        }
      }
    }

    return { disabledUsers, revokedSessions, forcedPinChange }
  },
})
