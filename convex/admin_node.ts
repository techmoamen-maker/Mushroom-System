'use node'

import { randomBytes, scryptSync } from 'node:crypto'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { ApiError, serializeError } from './lib/errors'
import { requirePermission, type AuthUser } from './lib/guards'
import { resultValidator } from './lib/result'
import type { UserRole } from './lib/constants'

const PIN_SALT_BYTES = 16
const SCRYPT_KEYLEN = 64

const USER_ROLES = ['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'] as const

function hashPin(pin: string): string {
  const salt = randomBytes(PIN_SALT_BYTES).toString('hex')
  const key = scryptSync(pin, salt, SCRYPT_KEYLEN)
  return `${salt}:${key.toString('hex')}`
}

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const outcomeValidator = v.object({
  status: v.number(),
  body: v.any(),
  replayed: v.boolean(),
})

type InsertOutcome =
  | { ok: true; value: { status: number; body: unknown; replayed: boolean } }
  | { ok: false; error: { code: string; details?: unknown } }

function authFrom(args: { userId: string; role: string }): AuthUser {
  return { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }
}

export const createUser = internalAction({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args): Promise<InsertOutcome> => {
    try {
      requirePermission(authFrom(args), 'users.manage')
      const body = args.body
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const record = body as Record<string, unknown>
      const name = record['name']
      if (typeof name !== 'string' || name.length < 1 || name.length > 120) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const role = record['role']
      if (typeof role !== 'string' || !USER_ROLES.includes(role as UserRole)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const pin = record['pin']
      if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const isActive = record['is_active']
      if (typeof isActive !== 'boolean') {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const color = record['color']
      if (typeof color !== 'string' || !/^[0-9A-Fa-f]{6}$/.test(color)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const inserted: InsertOutcome = await ctx.runMutation(internal.admin_ops.insertUser, {
          userId: args.userId,
          role: args.role,
          data: {
            name,
            role,
            pin_hash: hashPin(pin),
            is_active: isActive,
            last_login_at: null,
            failed_attempts: 0,
            locked_until: null,
            color: color.toUpperCase(),
          },
          correlationId: args.correlationId,
        },
      )
      return inserted
    } catch (err) {
      return { ok: false as const, error: serializeError(err) }
    }
  },
})

export const disableExtraUsers = internalAction({
  args: {},
  returns: v.object({
    disabledUsers: v.number(),
    revokedSessions: v.number(),
    forcedPinChange: v.number(),
  }),
  handler: async (ctx, _args): Promise<{ disabledUsers: number; revokedSessions: number; forcedPinChange: number }> => {
    return await ctx.runMutation(internal.admin_ops.disableExtraUsersMutation, {})
  },
})

