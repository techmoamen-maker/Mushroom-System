import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { writeAudit } from './lib/audit'
import {
  LOCKOUT_MS,
  MAX_LOGIN_ATTEMPTS,
  permissionsFor,
  type UserRole,
} from './lib/constants'
import { findByAppId, findRowByAppId, genericDb } from './lib/db'
import { ApiError, fail, serializeError, type Result } from './lib/errors'
import { newId } from './lib/crypto'
import { requireSessionSecret, verifySessionToken } from './lib/token'

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const userValidator = v.object({
  id: v.string(),
  name: v.string(),
  role: roleValidator,
  permissions: v.array(v.string()),
  pin_changed: v.boolean(),
})

const serializedErrorValidator = v.object({
  code: v.string(),
  details: v.optional(v.any()),
})

const authOk = v.object({
  ok: v.literal(true),
  value: v.object({
    user: userValidator,
    sessionId: v.string(),
    expiresAt: v.string(),
    must_change_pin: v.optional(v.boolean()),
  }),
})

const authResultValidator = v.union(
  authOk,
  v.object({ ok: v.literal(false), error: serializedErrorValidator }),
)

function publicUser(doc: Record<string, unknown>): {
  id: string
  name: string
  role: UserRole
  permissions: string[]
  pin_changed: boolean
} {
  const role = doc['role'] as UserRole
  return {
    id: String(doc['id']),
    name: String(doc['name']),
    role,
    permissions: [...permissionsFor(role)],
    // Server-derived only: a client cannot claim it changed the PIN.
    pin_changed: typeof doc['pin_changed_at'] === 'string' && doc['pin_changed_at'] !== '',
  }
}

export const authenticate = internalQuery({
  args: { token: v.string() },
  returns: authResultValidator,
  handler: async (ctx, args): Promise<Result<{
    user: { id: string; name: string; role: UserRole; permissions: string[]; pin_changed: boolean; must_change_pin?: boolean }
    sessionId: string
    expiresAt: string
  }>> => {
    try {
      const secret = requireSessionSecret()
      const nowMs = Date.now()
      const payload = verifySessionToken(args.token, secret, nowMs)
      const db = genericDb(ctx)

      const sessionRow = await findRowByAppId(db, 'sessions', payload.sid)
      if (sessionRow === null || sessionRow.doc['revoked_at'] !== null) {
        throw ApiError.make('AUTH_REVOKED')
      }
      const session = sessionRow.doc
      const expiresAt = String(session['expires_at'])
      if (Date.parse(expiresAt) <= nowMs) {
        throw ApiError.make('AUTH_EXPIRED')
      }

      const userRow = await findRowByAppId(db, 'users', payload.sub)
      if (userRow === null) {
        throw ApiError.make('AUTH_REQUIRED')
      }
      const user = userRow.doc
      if (user['is_active'] !== true) {
        throw ApiError.make('AUTH_USER_INACTIVE')
      }
      if (user['role'] !== payload.role) {
        throw ApiError.make('AUTH_REQUIRED', {
          field: 'role',
          reason: 'token role does not match user',
        })
      }
      return {
        ok: true,
        value: { user: publicUser(user), sessionId: payload.sid, expiresAt },
      }
    } catch (err) {
      return fail(serializeError(err).code, serializeError(err).details)
    }
  },
})

export const getUserPinHash = internalQuery({
  args: { userId: v.string() },
  returns: v.union(v.object({ pinHash: v.union(v.string(), v.null()) }), v.null()),
  handler: async (ctx, args) => {
    const user = await findByAppId(genericDb(ctx), 'users', args.userId)
    if (user === null) {
      return null
    }
    const pinHash = user['pin_hash']
    return { pinHash: typeof pinHash === 'string' ? pinHash : null }
  },
})

/**
 * FE-3 role grid: the lock screen needs the functional role so cards can be
 * grouped (management first, then supervisor, then the operator). The role is
 * already public knowledge — the card labels say it in plain Arabic — while the
 * PIN remains a scrypt hash that never leaves the table.
 */
export const listLockUsers = internalQuery({
  args: {},
  returns: v.array(
    v.object({ id: v.string(), name: v.string(), color: v.string(), role: v.string() }),
  ),
  handler: async (ctx) => {
    const db = genericDb(ctx)
    const rows = (await db
      .query('users')
      .withIndex('by_is_active', (q: any) => q.eq('is_active', true))
      .take(50)) as Array<Record<string, unknown>>
    return rows.map((user) => ({
      id: String(user['id']),
      name: String(user['name']),
      color: String(user['color'] ?? '#0f766e'),
      role: String(user['role'] ?? 'unknown'),
    }))
  },
})

export const enforceRateLimit = internalMutation({
  args: { key: v.string(), limit: v.number(), windowMs: v.number() },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), error: serializedErrorValidator }),
  ),
  handler: async (ctx, args) => {
    const now = Date.now()
    const db = genericDb(ctx)
    const row = await findRowByAppId(db, 'rate_limits', args.key)
    const hits =
      row === null
        ? []
        : ((row.doc['hits'] as number[] | undefined) ?? []).filter(
            (at) => at > now - args.windowMs,
          )
    if (hits.length >= args.limit) {
      const oldest = hits[0] ?? now
      return fail('RATE_LIMITED', { retry_after_ms: Math.max(0, oldest + args.windowMs - now) })
    }
    hits.push(now)
    if (row === null) {
      await db.insert('rate_limits', {
        id: args.key,
        hits,
        updated_at: new Date(now).toISOString(),
      })
    } else {
      await db.patch('rate_limits', (row.doc as any)._id, {
        hits,
        updated_at: new Date(now).toISOString(),
      })
    }
    return { ok: true as const }
  },
})

export const prepareLogin = internalQuery({
  args: { userId: v.string() },
  returns: v.union(
    v.object({
      id: v.string(),
      name: v.string(),
      role: roleValidator,
      pin_hash: v.union(v.string(), v.null()),
      must_change_pin: v.optional(v.boolean()),
      is_active: v.boolean(),
      failed_attempts: v.number(),
      locked_until: v.union(v.string(), v.null()),
      color: v.string(),
      rev: v.number(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const user = await findByAppId(genericDb(ctx), 'users', args.userId)
    if (user === null) {
      return null
    }
    return {
      id: String(user['id']),
      name: String(user['name']),
      role: user['role'] as UserRole,
      pin_hash: typeof user['pin_hash'] === 'string' ? user['pin_hash'] : null,
      is_active: user['is_active'] === true,
      failed_attempts: Number(user['failed_attempts'] ?? 0),
      locked_until: typeof user['locked_until'] === 'string' ? user['locked_until'] : null,
      color: String(user['color'] ?? '#0f766e'),
      rev: Number(user['rev'] ?? 0),
      must_change_pin: user['must_change_pin'] === true,
    }
  },
})

interface AttemptInput {
  userId: string
  result: 'success' | 'invalid_pin' | 'locked' | 'inactive' | 'rate_limited'
  at: string
  ipHash: string
  uaHash: string
  correlationId: string
}

async function appendAttempt(ctx: MutationCtx, input: AttemptInput): Promise<void> {
  const db = genericDb(ctx)
  await db.insert('auth_attempts', {
    id: newId(),
    created_at: input.at,
    created_by: input.userId,
    user_id: input.userId,
    at: input.at,
    result: input.result,
    ip_hash: input.ipHash,
    ua_hash: input.uaHash,
    correlation_id: input.correlationId,
  })
}

export const recordUnknownUser = internalMutation({
  args: {
    userId: v.string(),
    at: v.string(),
    ipHash: v.string(),
    uaHash: v.string(),
    correlationId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await appendAttempt(ctx, {
      userId: args.userId,
      result: 'invalid_pin',
      at: args.at,
      ipHash: args.ipHash,
      uaHash: args.uaHash,
      correlationId: args.correlationId,
    })
    return null
  },
})

export const recordInactive = internalMutation({
  args: {
    userId: v.string(),
    at: v.string(),
    ipHash: v.string(),
    uaHash: v.string(),
    correlationId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await appendAttempt(ctx, {
      userId: args.userId,
      result: 'inactive',
      at: args.at,
      ipHash: args.ipHash,
      uaHash: args.uaHash,
      correlationId: args.correlationId,
    })
    await writeAudit(ctx, {
      at: args.at,
      actor: args.userId,
      action: 'login_failed',
      collection: 'users',
      docId: args.userId,
      result: 'denied',
      correlationId: args.correlationId,
      ipHash: args.ipHash,
    })
    return null
  },
})

export const recordLockedAttempt = internalMutation({
  args: {
    userId: v.string(),
    at: v.string(),
    ipHash: v.string(),
    uaHash: v.string(),
    correlationId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await appendAttempt(ctx, {
      userId: args.userId,
      result: 'locked',
      at: args.at,
      ipHash: args.ipHash,
      uaHash: args.uaHash,
      correlationId: args.correlationId,
    })
    return null
  },
})

export const recordFailure = internalMutation({
  args: {
    userId: v.string(),
    at: v.string(),
    ipHash: v.string(),
    uaHash: v.string(),
    correlationId: v.string(),
  },
  returns: v.object({
    locked: v.boolean(),
    lockedUntil: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const db = genericDb(ctx)
    const row = await findRowByAppId(db, 'users', args.userId)
    if (row === null) {
      return { locked: false, lockedUntil: null }
    }
    // The increment is computed from the row read inside this mutation, never from a value the
    // caller read in an earlier `prepareLogin` query. Two login actions racing on one account used
    // to hand the mutation the same `failed_attempts + 1`, so N parallel guesses recorded one strike
    // instead of N (concurrent-bypass of the 5-strike lockout). Incrementing from the in-mutation
    // read makes each failure build on the last write regardless of interleaving.
    const failed = Number(row.doc['failed_attempts'] ?? 0) + 1
    const existingLock = row.doc['locked_until'] as string | null | undefined
    const alreadyLocked =
      typeof existingLock === 'string' && Date.parse(existingLock) > Date.parse(args.at)
    const locked = failed >= MAX_LOGIN_ATTEMPTS || alreadyLocked
    // A caller who keeps guessing while locked must not push the unlock time out forever; the first
    // lock's moment stands.
    const lockedUntil = alreadyLocked
      ? (existingLock as string)
      : locked
        ? new Date(Date.parse(args.at) + LOCKOUT_MS).toISOString()
        : null
    await db.patch('users', row.docId, {
      failed_attempts: failed,
      locked_until: lockedUntil,
      updated_at: args.at,
      updated_by: args.userId,
      rev: Number(row.doc['rev'] ?? 0) + 1,
    })
    await appendAttempt(ctx, {
      userId: args.userId,
      result: locked ? 'locked' : 'invalid_pin',
      at: args.at,
      ipHash: args.ipHash,
      uaHash: args.uaHash,
      correlationId: args.correlationId,
    })
    await writeAudit(ctx, {
      at: args.at,
      actor: args.userId,
      action: 'login_failed',
      collection: 'users',
      docId: args.userId,
      result: 'denied',
      changes: { failed_attempts: { from: Number(row.doc['failed_attempts'] ?? 0), to: failed } },
      correlationId: args.correlationId,
      ipHash: args.ipHash,
    })
    return { locked, lockedUntil: locked ? lockedUntil : null }
  },
})

export const completeLogin = internalMutation({
  args: {
    userId: v.string(),
    sessionId: v.string(),
    at: v.string(),
    expiresAt: v.string(),
    ipHash: v.string(),
    uaHash: v.string(),
    correlationId: v.string(),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      value: v.object({
        user: userValidator,
        expiresAt: v.string(),
        must_change_pin: v.optional(v.boolean()),
      }),
    }),
    v.object({ ok: v.literal(false), error: serializedErrorValidator }),
  ),
  handler: async (ctx, args) => {
    const db = genericDb(ctx)
    const userRow = await findRowByAppId(db, 'users', args.userId)
    if (userRow === null) {
      return fail('AUTH_INVALID_PIN')
    }
    const user = userRow.doc
    // Re-checks what `prepareLogin` read in an earlier query. Between that read and the scrypt
    // verify, concurrent wrong guesses can have locked the account; without this re-check their
    // lock never stopped a session whose PIN had already verified.
    if (user['is_active'] !== true) {
      return fail('AUTH_USER_INACTIVE')
    }
    const lock = user['locked_until'] as string | null | undefined
    if (typeof lock === 'string' && Date.parse(lock) > Date.parse(args.at)) {
      return fail('AUTH_LOCKED', { locked_until: lock })
    }
    await db.patch('users', userRow.docId, {
      failed_attempts: 0,
      locked_until: null,
      last_login_at: args.at,
      updated_at: args.at,
      updated_by: args.userId,
      rev: Number(user['rev'] ?? 0) + 1,
    })
    await db.insert('sessions', {
      id: args.sessionId,
      created_at: args.at,
      created_by: args.userId,
      updated_at: args.at,
      updated_by: args.userId,
      rev: 1,
      deleted_at: null,
      user_id: args.userId,
      issued_at: args.at,
      expires_at: args.expiresAt,
      revoked_at: null,
      ip_hash: args.ipHash,
      ua_hash: args.uaHash,
      last_seen_at: args.at,
    })
    await appendAttempt(ctx, {
      userId: args.userId,
      result: 'success',
      at: args.at,
      ipHash: args.ipHash,
      uaHash: args.uaHash,
      correlationId: args.correlationId,
    })
    await writeAudit(ctx, {
      at: args.at,
      actor: args.userId,
      action: 'login',
      collection: 'users',
      docId: args.userId,
      result: 'ok',
      correlationId: args.correlationId,
      ipHash: args.ipHash,
      sessionId: args.sessionId,
    })
    return { ok: true as const, value: { user: publicUser(user), expiresAt: args.expiresAt, must_change_pin: Boolean(user['must_change_pin']) } }
  },
})

export const logout = internalMutation({
  args: { userId: v.string(), sessionId: v.string(), at: v.string(), correlationId: v.string() },
  returns: v.union(v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), error: serializedErrorValidator })),
  handler: async (ctx, args) => {
    try {
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'sessions', args.sessionId)
      if (row === null) {
        throw ApiError.make('AUTH_REVOKED')
      }
      await db.patch('sessions', row.docId, {
        revoked_at: args.at,
        last_seen_at: args.at,
        updated_at: args.at,
        updated_by: args.userId,
        rev: Number(row.doc['rev'] ?? 0) + 1,
      })
      await writeAudit(ctx, {
        at: args.at,
        actor: args.userId,
        action: 'logout',
        collection: 'sessions',
        docId: args.sessionId,
        result: 'ok',
        correlationId: args.correlationId,
        sessionId: args.sessionId,
      })
      return { ok: true as const }
    } catch (err) {
      return fail(serializeError(err).code, serializeError(err).details)
    }
  },
})

export const applyPinChange = internalMutation({
  args: {
    userId: v.string(),
    sessionId: v.string(),
    pinHash: v.string(),
    at: v.string(),
    correlationId: v.string(),
    clearMustChangePin: v.optional(v.boolean()),
  },
  returns: v.union(v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), error: serializedErrorValidator })),
  handler: async (ctx, args) => {
    const db = genericDb(ctx)
    const row = await findRowByAppId(db, 'users', args.userId)
    if (row === null) {
      return fail('NOT_FOUND')
    }
    await db.patch('users', row.docId, {
      pin_hash: args.pinHash,
      pin_changed_at: args.at,
      must_change_pin: args.clearMustChangePin === true ? false : undefined,
      failed_attempts: 0,
      locked_until: null,
      updated_at: args.at,
      updated_by: args.userId,
      rev: Number(row.doc['rev'] ?? 0) + 1,
    })
    await writeAudit(ctx, {
      at: args.at,
      actor: args.userId,
      action: 'update',
      collection: 'users',
      docId: args.userId,
      changes: { pin_hash: { from: '[redacted]', to: '[redacted]' } },
      correlationId: args.correlationId,
      sessionId: args.sessionId,
    })
    return { ok: true as const }
  },
})

