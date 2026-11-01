import { Router } from 'express'
import { z } from 'zod'
import { writeAudit, diffChanges } from '../lib/audit'
import { type AuthContext } from '../lib/auth'
import type { ServerContext } from '../lib/context'
import { ApiError, sendData } from '../lib/errors'
import { allocateNumericId, parseIfMatch, permissionMiddleware } from '../lib/guards'
import { asyncRoute } from '../lib/http'
import { hashPin } from '../lib/pin'
import { MONEY_CAP_PIASTRES } from '../lib/resources'
import { USER_ROLES, type UserRole } from '../../src/lib/data/schema/conventions'

const createUserSchema = z.object({
  name: z.string().min(1).max(120),
  role: z.enum(USER_ROLES as [UserRole, ...UserRole[]]),
  pin: z.string().regex(/^\d{4}$/),
  is_active: z.boolean(),
  color: z.string().regex(/^[0-9A-Fa-f]{6}$/),
})

const updateUserSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  role: z.enum(USER_ROLES as [UserRole, ...UserRole[]]).optional(),
  is_active: z.boolean().optional(),
  color: z.string().regex(/^[0-9A-Fa-f]{6}$/).optional(),
})

const SETTING_KEYS = ['app', 'approval_limits', 'thresholds', 'allocation'] as const

const APPROVAL_ROLES = ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'] as const

/**
 * `PLAN-backend.md:196` fixes the shape of `settings/approval_limits`: five role ceilings, `owner`
 * the only one allowed to be `null` (unlimited), the rest integer piastres. A ceiling is an
 * authorization decision, so the write that would leave one missing, nulled, quoted or fractional
 * is refused rather than stored — `finance.ts:49` reads a bad value back as 0 and denies a
 * legitimate approval, which is the failure this gate exists to make impossible.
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

function withoutPinHash(doc: Record<string, unknown>): Record<string, unknown> {
  const out = { ...doc }
  delete out['pin_hash']
  return out
}

export function adminRoute(ctx: ServerContext): Router {
  const router = Router()

  router.get(
    '/users',
    permissionMiddleware(ctx, 'users.manage'),
    asyncRoute(async (req, res) => {
      const role = req.query['role']
      const isActive = req.query['is_active']
      const filters = []
      if (typeof role === 'string') {
        filters.push({ field: 'role', op: '==' as const, value: role })
      }
      if (isActive === 'true' || isActive === 'false') {
        filters.push({ field: 'is_active', op: '==' as const, value: isActive === 'true' })
      }
      const page = await ctx.repo.list('users', {
        limit: 200,
        cursor: null,
        sortField: 'created_at',
        direction: 'asc',
        filters,
        includeDeleted: false,
      })
      res.json({ data: page.data.map(withoutPinHash), next_cursor: null })
    }),
  )

  router.post(
    '/users',
    permissionMiddleware(ctx, 'users.manage'),
    asyncRoute(async (req, res) => {
      const parsed = createUserSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const auth = req.auth as AuthContext
      const data = {
        name: parsed.data.name,
        role: parsed.data.role,
        pin_hash: hashPin(parsed.data.pin),
        is_active: parsed.data.is_active,
        last_login_at: null,
        failed_attempts: 0,
        locked_until: null,
        color: parsed.data.color.toUpperCase(),
      }
      const created = await ctx.repo.transaction(async (tx) => {
        const id = await allocateNumericId(tx, 'users')
        const doc = await tx.create('users', { id, data, actor: auth.user.id })
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'create',
          collection: 'users',
          docId: id,
          changes: diffChanges(null, data),
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return withoutPinHash({ ...doc, id })
      })
      res.status(201).json({ data: created })
    }),
  )

  router.patch(
    '/users/:id',
    permissionMiddleware(ctx, 'users.manage'),
    asyncRoute(async (req, res) => {
      const parsed = updateUserSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      if (Object.keys(parsed.data).length === 0) {
        throw ApiError.make('VALIDATION_FAILED', { reason: 'empty patch' })
      }
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const auth = req.auth as AuthContext
      const patch: Record<string, unknown> = { ...parsed.data }
      if (typeof patch['color'] === 'string') {
        patch['color'] = patch['color'].toUpperCase()
      }
      const updated = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('users', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        if (id === auth.user.id && parsed.data.is_active === false) {
          throw ApiError.make('FORBIDDEN', { reason: 'cannot deactivate yourself' })
        }
        const next = await tx.update('users', id, patch, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'update',
          collection: 'users',
          docId: id,
          changes: diffChanges(current, next, Object.keys(patch)),
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return withoutPinHash({ ...next, id })
      })
      sendData(res, updated)
    }),
  )

  router.delete(
    '/users/:id',
    permissionMiddleware(ctx, 'users.manage'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const auth = req.auth as AuthContext
      if (id === auth.user.id) {
        throw ApiError.make('FORBIDDEN', { reason: 'cannot delete yourself' })
      }
      await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('users', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        await tx.softDelete('users', id, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'delete',
          collection: 'users',
          docId: id,
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
      })
      res.status(204).end()
    }),
  )

  router.get(
    '/settings',
    permissionMiddleware(ctx, 'users.manage'),
    asyncRoute(async (_req, res) => {
      const out: Record<string, unknown> = {}
      for (const key of SETTING_KEYS) {
        const doc = await ctx.repo.get('settings', key)
        if (doc !== null) {
          out[key] = { ...doc, id: key }
        }
      }
      sendData(res, out)
    }),
  )

  router.patch(
    '/settings/:key',
    permissionMiddleware(ctx, 'users.manage'),
    asyncRoute(async (req, res) => {
      const key = req.params['key'] as string
      if (!(SETTING_KEYS as readonly string[]).includes(key)) {
        throw ApiError.make('NOT_FOUND')
      }
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const rev = parseIfMatch(req)
      const auth = req.auth as AuthContext
      const patch = { ...(req.body as Record<string, unknown>) }
      delete patch['id']
      const updated = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('settings', key)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        if (key === 'approval_limits') {
          validateApprovalLimits(current, patch)
        }
        const next = await tx.update('settings', key, patch, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'update',
          collection: 'settings',
          docId: key,
          changes: diffChanges(current, next, Object.keys(patch)),
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return { ...next, id: key }
      })
      sendData(res, updated)
    }),
  )

  return router
}
