import { createHash, randomUUID } from 'node:crypto'
import { Router, type Request } from 'express'
import { z } from 'zod'
import { writeAudit } from '../lib/audit'
import {
  authenticationMiddleware,
  invalidateSessionCache,
  issueSessionToken,
  tokenExpiry,
  type AuthContext,
} from '../lib/auth'
import { DEVICE_SESSION_TTL_MS, LOCKOUT_MS, MAX_LOGIN_ATTEMPTS, type ServerContext } from '../lib/context'
import { ApiError, sendData } from '../lib/errors'
import { asyncRoute } from '../lib/http'
import { hashPin, verifyPinHash } from '../lib/pin'
import { permissionsFor } from '../lib/permissions'
import { enforceRateLimit } from '../lib/rate-limit'
import { idStringSchema, pinCodeSchema } from '../lib/validate'
import type { UserRole } from '../../src/lib/data/schema/conventions'
import type { UserDoc, AuthAttemptResult } from '../../src/lib/data/schema/group-identity'

const loginSchema = z.object({
  user_id: idStringSchema,
  pin: pinCodeSchema,
  device: z.boolean().optional(),
})

const pinChangeSchema = z.object({
  current_pin: pinCodeSchema,
  new_pin: pinCodeSchema,
})

function hashRequestValue(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function clientHashes(req: Request): { ipHash: string; uaHash: string } {
  return {
    ipHash: hashRequestValue(req.ip ?? 'unknown'),
    uaHash: hashRequestValue(req.headers['user-agent'] ?? 'unknown'),
  }
}

function publicUser(user: UserDoc & { id: string }): {
  id: string
  name: string
  role: UserRole
  permissions: ReturnType<typeof permissionsFor>
  pin_changed: boolean
} {
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    permissions: permissionsFor(user.role),
    // Derived from the stored row, never from the request body.
    pin_changed: typeof user.pin_changed_at === 'string' && user.pin_changed_at !== '',
  }
}

export function authRoute(ctx: ServerContext): Router {
  const router = Router()
  const requireAuth = authenticationMiddleware(ctx)

  router.get(
    '/auth/users',
    asyncRoute(async (req, res) => {
      const { ipHash } = clientHashes(req)
      enforceRateLimit(ctx, `auth-users:${ipHash}`, 30, 60_000)
      const page = await ctx.repo.list<UserDoc & { id: string }>('users', {
        limit: 50,
        cursor: null,
        sortField: 'created_at',
        direction: 'asc',
        filters: [{ field: 'is_active', op: '==', value: true }],
        includeDeleted: false,
      })
      // Lock-screen tiles (FE-3): name, colour and functional role only — the
      // PIN stays a server-side scrypt hash and nothing else leaks.
      res.json({
        data: page.data.map((user) => ({
          id: user.id,
          name: user.name,
          color: user.color,
          role: user.role,
        })),
        refresh_hint_ms: 30_000,
      })
    }),
  )

  router.post(
    '/auth/login',
    asyncRoute(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const { user_id: userId, pin } = parsed.data
      const { ipHash, uaHash } = clientHashes(req)
      enforceRateLimit(ctx, `login:${ipHash}:${userId}`, 10, 60_000)
      const now = ctx.now()
      const nowIso = now.toISOString()

      const attempt = (result: AuthAttemptResult): Promise<unknown> =>
        ctx.repo.append('auth_attempts', {
          actor: userId,
          data: {
            user_id: userId,
            at: nowIso,
            result,
            ip_hash: ipHash,
            ua_hash: uaHash,
            correlation_id: req.correlationId,
          },
        })

      const rawUser = await ctx.repo.get('users', userId)
      if (rawUser === null) {
        await attempt('invalid_pin')
        throw ApiError.make('AUTH_INVALID_PIN')
      }
      const user = rawUser as unknown as UserDoc

      if (!user.is_active) {
        await attempt('inactive')
        await writeAudit(ctx.repo, {
          at: nowIso,
          actor: userId,
          action: 'login_failed',
          collection: 'users',
          docId: userId,
          result: 'denied',
          correlationId: req.correlationId,
          ipHash,
        })
        throw ApiError.make('AUTH_USER_INACTIVE')
      }

      if (user.locked_until !== null && Date.parse(user.locked_until) > now.getTime()) {
        await attempt('locked')
        throw ApiError.make('AUTH_LOCKED', { locked_until: user.locked_until })
      }

      const valid =
        user.pin_hash !== null && user.pin_hash !== '' && verifyPinHash(pin, user.pin_hash)
      if (!valid) {
        const failed = user.failed_attempts + 1
        const lockedUntil =
          failed >= MAX_LOGIN_ATTEMPTS
            ? new Date(now.getTime() + LOCKOUT_MS).toISOString()
            : user.locked_until
        await ctx.repo.transaction(async (tx) => {
          await tx.update(
            'users',
            userId,
            { failed_attempts: failed, locked_until: lockedUntil },
            user.rev,
            userId,
          )
          await tx.append('auth_attempts', {
            actor: userId,
            data: {
              user_id: userId,
              at: nowIso,
              result: failed >= MAX_LOGIN_ATTEMPTS ? 'locked' : 'invalid_pin',
              ip_hash: ipHash,
              ua_hash: uaHash,
              correlation_id: req.correlationId,
            },
          })
          await writeAudit(tx, {
            at: nowIso,
            actor: userId,
            action: 'login_failed',
            collection: 'users',
            docId: userId,
            result: 'denied',
            changes: { failed_attempts: { from: user.failed_attempts, to: failed } },
            correlationId: req.correlationId,
            ipHash,
          })
        })
        if (failed >= MAX_LOGIN_ATTEMPTS) {
          throw ApiError.make('AUTH_LOCKED', { locked_until: lockedUntil })
        }
        throw ApiError.make('AUTH_INVALID_PIN')
      }

      if (ctx.sessionSecret === null) {
        throw ApiError.make('INTERNAL', {
          field: 'SESSION_SECRET',
          reason: 'SESSION_SECRET is not configured',
        })
      }

      const sessionId = randomUUID()
      const expiresAt = tokenExpiry(now, parsed.data.device === true ? DEVICE_SESSION_TTL_MS : undefined).toISOString()
      const sessionData = {
        user_id: userId,
        issued_at: nowIso,
        expires_at: expiresAt,
        revoked_at: null,
        ip_hash: ipHash,
        ua_hash: uaHash,
        last_seen_at: nowIso,
      }

      await ctx.repo.transaction(async (tx) => {
        await tx.update(
          'users',
          userId,
          { failed_attempts: 0, locked_until: null, last_login_at: nowIso },
          user.rev,
          userId,
        )
        await tx.create('sessions', { id: sessionId, data: sessionData, actor: userId })
        await tx.append('auth_attempts', {
          actor: userId,
          data: {
            user_id: userId,
            at: nowIso,
            result: 'success',
            ip_hash: ipHash,
            ua_hash: uaHash,
            correlation_id: req.correlationId,
          },
        })
        await writeAudit(tx, {
          at: nowIso,
          actor: userId,
          action: 'login',
          collection: 'users',
          docId: userId,
          result: 'ok',
          correlationId: req.correlationId,
          ipHash,
          sessionId,
        })
      })

      // The role always comes from the stored user; any `role` in the body was stripped.
      const token = issueSessionToken(
        {
          v: 1,
          sub: userId,
          role: user.role,
          perms: permissionsFor(user.role),
          sid: sessionId,
          iat: Math.floor(now.getTime() / 1000),
          exp: Math.floor(Date.parse(expiresAt) / 1000),
        },
        ctx.sessionSecret,
      )

      sendData(res, {
        token,
        expires_at: expiresAt,
        user: publicUser({ ...user, id: userId }),
      })
    }),
  )

  router.get(
    '/auth/session',
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = req.auth as AuthContext
      sendData(res, {
        user: publicUser(auth.user),
        expires_at: auth.session.expires_at,
      })
    }),
  )

  router.post(
    '/auth/logout',
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = req.auth as AuthContext
      const nowIso = ctx.now().toISOString()
      await ctx.repo.transaction(async (tx) => {
        await tx.update(
          'sessions',
          auth.session.id,
          { revoked_at: nowIso, last_seen_at: nowIso },
          auth.session.rev,
          auth.user.id,
        )
        await writeAudit(tx, {
          at: nowIso,
          actor: auth.user.id,
          action: 'logout',
          collection: 'sessions',
          docId: auth.session.id,
          result: 'ok',
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
      })
      invalidateSessionCache(ctx, auth.session.id)
      res.status(204).end()
    }),
  )

  router.post(
    '/auth/pin',
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = pinChangeSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const auth = req.auth as AuthContext
      const currentOk =
        auth.user.pin_hash !== null &&
        auth.user.pin_hash !== '' &&
        verifyPinHash(parsed.data.current_pin, auth.user.pin_hash)
      if (!currentOk) {
        throw ApiError.make('AUTH_INVALID_PIN')
      }
      const nowIso = ctx.now().toISOString()
      await ctx.repo.transaction(async (tx) => {
        await tx.update(
          'users',
          auth.user.id,
          { pin_hash: hashPin(parsed.data.new_pin), pin_changed_at: nowIso, failed_attempts: 0, locked_until: null },
          auth.user.rev,
          auth.user.id,
        )
        await writeAudit(tx, {
          at: nowIso,
          actor: auth.user.id,
          action: 'update',
          collection: 'users',
          docId: auth.user.id,
          result: 'ok',
          // pin_hash is redacted by writeAudit.
          changes: { pin_hash: { from: '[redacted]', to: '[redacted]' } },
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
      })
      res.status(204).end()
    }),
  )

  return router
}
