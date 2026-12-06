'use node'

import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { sha256Hex } from './lib/crypto'
import { buildSessionToken, tokenExpiry } from './lib/token'
import { DEVICE_SESSION_TTL_MS } from './lib/constants'
import { isPinCode, isTrivialPin } from './lib/validate'

const PIN_SALT_BYTES = 16
const SCRYPT_KEYLEN = 64
const PIN_HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{128}$/

function hashPin(pin: string, saltHex?: string): string {
  const salt = saltHex ?? randomBytes(PIN_SALT_BYTES).toString('hex')
  const key = scryptSync(pin, salt, SCRYPT_KEYLEN)
  return `${salt}:${key.toString('hex')}`
}

function verifyPinHash(pin: string, stored: string): boolean {
  if (!PIN_HASH_RE.test(stored)) {
    return false
  }
  const [salt, expectedHex] = stored.split(':') as [string, string]
  const actual = scryptSync(pin, salt, SCRYPT_KEYLEN)
  const expected = Buffer.from(expectedHex, 'hex')
  if (expected.length !== actual.length) {
    return false
  }
  return timingSafeEqual(actual, expected)
}

const userValidator = v.object({
  id: v.string(),
  name: v.string(),
  role: v.string(),
  permissions: v.array(v.string()),
  pin_changed: v.boolean(),
  must_change_pin: v.optional(v.boolean()),
})

const serializedErrorValidator = v.object({
  code: v.string(),
  details: v.optional(v.any()),
})

const loginResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    value: v.object({
      token: v.string(),
      expires_at: v.string(),
      user: userValidator,
      must_change_pin: v.optional(v.boolean()),
    }),
  }),
  v.object({ ok: v.literal(false), error: serializedErrorValidator }),
)

const okResultValidator = v.union(
  v.object({ ok: v.literal(true) }),
  v.object({ ok: v.literal(false), error: serializedErrorValidator }),
)

interface SerializedErr {
  code: string
  details?: Record<string, unknown>
}

interface PublicUser {
  id: string
  name: string
  role: string
  permissions: string[]
  pin_changed: boolean
  must_change_pin?: boolean
}

type LoginOutcome =
  | { ok: true; value: { token: string; expires_at: string; user: PublicUser } }
  | { ok: false; error: SerializedErr }

type OkOutcome = { ok: true } | { ok: false; error: SerializedErr }

interface PrepareLoginUser {
  id: string
  name: string
  role: string
  pin_hash: string | null
  is_active: boolean
  failed_attempts: number
  locked_until: string | null
  color: string
  rev: number
}

interface InternalAuthValue {
  user: PublicUser
  sessionId: string
  expiresAt: string
  must_change_pin?: boolean
}

type InternalAuthOutcome =
  | { ok: true; value: InternalAuthValue }
  | { ok: false; error: SerializedErr }

function err(code: string, details?: Record<string, unknown>): { ok: false; error: SerializedErr } {
  return details === undefined
    ? { ok: false as const, error: { code } }
    : { ok: false as const, error: { code, details } }
}

export const login = internalAction({
  args: {
    userId: v.string(),
    pin: v.string(),
    ipHash: v.string(),
    uaHash: v.string(),
    correlationId: v.string(),
    /** True when the client wants the long device session used for offline opens. */
    device: v.optional(v.boolean()),
  },
  returns: loginResultValidator,
  handler: async (ctx, args): Promise<LoginOutcome> => {
    if (!isPinCode(args.pin)) {
      return err('VALIDATION_FAILED', { field: 'pin' })
    }
    const limited: OkOutcome = await ctx.runMutation(internal.auth.enforceRateLimit, {
      key: sha256Hex(`login:${args.ipHash}:${args.userId}`),
      limit: 10,
      windowMs: 60_000,
    })
    if (!limited.ok) {
      return { ok: false as const, error: limited.error }
    }

    const user: PrepareLoginUser | null = await ctx.runQuery(internal.auth.prepareLogin, {
      userId: args.userId,
    })
    const at = new Date().toISOString()
    if (user === null) {
      await ctx.runMutation(internal.auth.recordUnknownUser, {
        userId: args.userId,
        at,
        ipHash: args.ipHash,
        uaHash: args.uaHash,
        correlationId: args.correlationId,
      })
      return err('AUTH_INVALID_PIN')
    }
    if (!user.is_active) {
      await ctx.runMutation(internal.auth.recordInactive, {
        userId: args.userId,
        at,
        ipHash: args.ipHash,
        uaHash: args.uaHash,
        correlationId: args.correlationId,
      })
      return err('AUTH_USER_INACTIVE')
    }
    if (user.locked_until !== null && Date.parse(user.locked_until) > Date.parse(at)) {
      await ctx.runMutation(internal.auth.recordLockedAttempt, {
        userId: args.userId,
        at,
        ipHash: args.ipHash,
        uaHash: args.uaHash,
        correlationId: args.correlationId,
      })
      return err('AUTH_LOCKED', { locked_until: user.locked_until })
    }

    const valid =
      user.pin_hash !== null && user.pin_hash !== '' && verifyPinHash(args.pin, user.pin_hash)
    if (!valid) {
      // No count is sent: `recordFailure` increments from the row it reads inside its own mutation,
      // so racing guesses cannot all hand it the same base and the lockout cannot be undercounted.
      const failure: { locked: boolean; lockedUntil: string | null } = await ctx.runMutation(
        internal.auth.recordFailure,
        {
          userId: args.userId,
          at,
          ipHash: args.ipHash,
          uaHash: args.uaHash,
          correlationId: args.correlationId,
        },
      )
      if (failure.locked) {
        return err('AUTH_LOCKED', { locked_until: failure.lockedUntil })
      }
      return err('AUTH_INVALID_PIN')
    }

    const nowMs = Date.parse(at)
    const sessionId = randomUUID()
    const expiresAt = new Date(tokenExpiry(nowMs, args.device === true ? DEVICE_SESSION_TTL_MS : undefined)).toISOString()
    const completed: { ok: true; value: { user: PublicUser; expiresAt: string } } | { ok: false; error: SerializedErr } =
      await ctx.runMutation(internal.auth.completeLogin, {
        userId: args.userId,
        sessionId,
        at,
        expiresAt,
        ipHash: args.ipHash,
        uaHash: args.uaHash,
        correlationId: args.correlationId,
      })
    if (!completed.ok) {
      return { ok: false as const, error: completed.error }
    }
    const token = buildSessionToken({
      userId: args.userId,
      role: completed.value.user.role as never,
      sessionId,
      issuedAtMs: nowMs,
      expiresAtMs: Date.parse(expiresAt),
    })
    return {
      ok: true as const,
      value: {
        token,
        expires_at: expiresAt,
        user: completed.value.user,
        must_change_pin: (completed.value as { must_change_pin?: boolean }).must_change_pin === true,
      } as { token: string; expires_at: string; user: PublicUser; must_change_pin?: boolean },
    }
  },
})

export const changePin = internalAction({
  args: {
    token: v.string(),
    currentPin: v.string(),
    newPin: v.string(),
    ipHash: v.optional(v.string()),
    uaHash: v.optional(v.string()),
    correlationId: v.string(),
  },
  returns: okResultValidator,
  handler: async (ctx, args): Promise<OkOutcome> => {
    if (!isPinCode(args.currentPin) || !isPinCode(args.newPin)) {
      return err('VALIDATION_FAILED', { field: 'pin' })
    }
    const auth: InternalAuthOutcome = await ctx.runQuery(internal.auth.authenticate, {
      token: args.token,
    })
    if (!auth.ok) {
      return { ok: false as const, error: auth.error }
    }
    const pinRow: { pinHash: string | null } | null = await ctx.runQuery(
      internal.auth.getUserPinHash,
      {
        userId: auth.value.user.id,
      },
    )
    if (pinRow === null || pinRow.pinHash === null || pinRow.pinHash === '') {
      return err('AUTH_INVALID_PIN')
    }
    // One clock read for the whole action: the failed-attempt stamp and the pin-change stamp are
    // the same instant, and the determinism gate counts clock reads per file.
    const now = new Date().toISOString()
    if (!verifyPinHash(args.currentPin, pinRow.pinHash)) {
      // A wrong current PIN here is a guess at the secret even though the session already proved
      // the caller: with a token in hand, nothing stopped repeated guessing and never locking.
      // Counting it makes this surface share the login lockout.
      const failure: { locked: boolean; lockedUntil: string | null } = await ctx.runMutation(
        internal.auth.recordFailure,
        {
          userId: auth.value.user.id,
          at: now,
          ipHash: args.ipHash ?? 'unknown',
          uaHash: args.uaHash ?? 'unknown',
          correlationId: args.correlationId,
        },
      )
      if (failure.locked) {
        return err('AUTH_LOCKED', { locked_until: failure.lockedUntil })
      }
      return err('AUTH_INVALID_PIN')
    }
    if (args.newPin === args.currentPin) {
      return err('VALIDATION_FAILED', { field: 'new_pin', reason: 'new_pin_matches_current' })
    }
    if (isTrivialPin(args.newPin)) {
      return err('VALIDATION_FAILED', { field: 'new_pin', reason: 'trivial_pin' })
    }
    const pinHash = hashPin(args.newPin)
    return await ctx.runMutation(internal.auth.applyPinChange, {
      userId: auth.value.user.id,
      sessionId: auth.value.sessionId,
      pinHash,
      at: now,
      correlationId: args.correlationId,
      clearMustChangePin: true,
    })
  },
})
