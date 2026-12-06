import { createHmac, timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import type { UserDoc, SessionDoc } from '../../src/lib/data/schema/group-identity'
import type { UserRole } from '../../src/lib/data/schema/conventions'
import { SESSION_CACHE_MS, SESSION_TTL_MS, type ServerContext } from './context'
import { ApiError } from './errors'
import type { Permission } from './permissions'

export interface TokenPayload {
  v: 1
  sub: string
  role: UserRole
  perms: Permission[]
  sid: string
  iat: number
  exp: number
}

export interface AuthContext {
  user: UserDoc & { id: string }
  session: SessionDoc & { id: string }
  payload: TokenPayload
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext
  }
}

const TOKEN_PART_RE = /^[A-Za-z0-9_-]+$/

function sign(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

export function issueSessionToken(payload: TokenPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${body}.${sign(secret, body)}`
}

export function verifySessionToken(token: string, secret: string, now: Date): TokenPayload {
  const parts = token.split('.')
  if (parts.length !== 2 || !TOKEN_PART_RE.test(parts[0] ?? '') || !TOKEN_PART_RE.test(parts[1] ?? '')) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  const [body, signature] = parts as [string, string]
  const expected = Buffer.from(sign(secret, body), 'base64url')
  const actual = Buffer.from(signature, 'base64url')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    throw ApiError.make('AUTH_REQUIRED')
  }
  if (!isTokenPayload(parsed)) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  if (parsed.exp * 1000 <= now.getTime()) {
    throw ApiError.make('AUTH_EXPIRED')
  }
  return parsed
}

function isTokenPayload(value: unknown): value is TokenPayload {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const p = value as Record<string, unknown>
  return (
    p['v'] === 1 &&
    typeof p['sub'] === 'string' &&
    typeof p['role'] === 'string' &&
    Array.isArray(p['perms']) &&
    typeof p['sid'] === 'string' &&
    typeof p['iat'] === 'number' &&
    typeof p['exp'] === 'number'
  )
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return null
  }
  const token = header.slice('Bearer '.length).trim()
  return token === '' ? null : token
}

export async function authenticate(
  ctx: ServerContext,
  req: Request,
): Promise<AuthContext> {
  if (ctx.sessionSecret === null) {
    throw ApiError.make('INTERNAL', { field: 'SESSION_SECRET', reason: 'not configured' })
  }
  const token = bearerToken(req)
  if (token === null) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  const payload = verifySessionToken(token, ctx.sessionSecret, ctx.now())

  const revokedAt = await readSessionRevocation(ctx, payload.sid)
  if (revokedAt !== null) {
    throw ApiError.make('AUTH_REVOKED')
  }

  const sessionDoc = await ctx.repo.get('sessions', payload.sid)
  if (sessionDoc === null) {
    throw ApiError.make('AUTH_REVOKED')
  }
  const session = sessionDoc as unknown as SessionDoc
  if (session.revoked_at !== null) {
    throw ApiError.make('AUTH_REVOKED')
  }
  if (Date.parse(session.expires_at) <= ctx.now().getTime()) {
    throw ApiError.make('AUTH_EXPIRED')
  }

  const userDoc = await ctx.repo.get('users', payload.sub)
  if (userDoc === null) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  const user = userDoc as unknown as UserDoc
  if (!user.is_active) {
    throw ApiError.make('AUTH_USER_INACTIVE')
  }
  // A forged role in the body or a hand-edited token never wins over users.role.
  if (user.role !== payload.role) {
    throw ApiError.make('AUTH_REQUIRED', { field: 'role', reason: 'token role does not match user' })
  }

  return {
    user: { ...user, id: payload.sub },
    session: { ...session, id: payload.sid },
    payload,
  }
}

async function readSessionRevocation(
  ctx: ServerContext,
  sessionId: string,
): Promise<string | null> {
  const now = ctx.now().getTime()
  const cached = ctx.sessionCache.get(sessionId)
  if (cached !== undefined && now - cached.checkedAt < SESSION_CACHE_MS) {
    return cached.revokedAt
  }
  const doc = await ctx.repo.get('sessions', sessionId)
  if (doc === null) {
    return null
  }
  const revokedAt = (doc['revoked_at'] as string | null | undefined) ?? null
  ctx.sessionCache.set(sessionId, { revokedAt, checkedAt: now })
  return revokedAt
}

export function invalidateSessionCache(ctx: ServerContext, sessionId: string): void {
  ctx.sessionCache.delete(sessionId)
}

export function authenticationMiddleware(
  ctx: ServerContext,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, _res, next) => {
    authenticate(ctx, req)
      .then((auth) => {
        req.auth = auth
        next()
      })
      .catch(next)
  }
}

export function tokenExpiry(now: Date, ttlMs: number = SESSION_TTL_MS): Date {
  return new Date(now.getTime() + ttlMs)
}
