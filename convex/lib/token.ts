import { SESSION_TTL_MS, permissionsFor, type Permission, type UserRole } from './constants'
import { base64urlToBytes, base64urlToUtf8, constantTimeEqual, hmacSha256Base64url, utf8ToBase64url } from './crypto'
import { ApiError } from './errors'

export interface TokenPayload {
  v: 1
  sub: string
  role: UserRole
  perms: Permission[]
  sid: string
  iat: number
  exp: number
}

const TOKEN_PART_RE = /^[A-Za-z0-9_-]+$/

export function sessionSecret(): string | null {
  const value = process.env.SESSION_SECRET
  if (typeof value !== 'string' || value.length < 32) {
    return null
  }
  return value
}

export function requireSessionSecret(): string {
  const secret = sessionSecret()
  if (secret === null) {
    throw ApiError.make('INTERNAL', { field: 'SESSION_SECRET', reason: 'not configured' })
  }
  return secret
}

export function issueSessionToken(payload: TokenPayload, secret: string): string {
  const body = utf8ToBase64url(JSON.stringify(payload))
  return `${body}.${hmacSha256Base64url(secret, body)}`
}

export function verifySessionToken(token: string, secret: string, nowMs: number): TokenPayload {
  const parts = token.split('.')
  if (parts.length !== 2 || !TOKEN_PART_RE.test(parts[0] ?? '') || !TOKEN_PART_RE.test(parts[1] ?? '')) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  const [body, signature] = parts as [string, string]
  const expected = hmacSha256Base64url(secret, body)
  if (!constantTimeEqual(base64urlToBytes(expected), base64urlToBytes(signature))) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(base64urlToUtf8(body))
  } catch {
    throw ApiError.make('AUTH_REQUIRED')
  }
  if (!isTokenPayload(parsed)) {
    throw ApiError.make('AUTH_REQUIRED')
  }
  if (parsed.exp * 1000 <= nowMs) {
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

export function tokenExpiry(nowMs: number, ttlMs: number = SESSION_TTL_MS): number {
  return nowMs + ttlMs
}

export function buildSessionToken(input: {
  userId: string
  role: UserRole
  sessionId: string
  issuedAtMs: number
  expiresAtMs: number
}): string {
  return issueSessionToken(
    {
      v: 1,
      sub: input.userId,
      role: input.role,
      perms: [...permissionsFor(input.role)],
      sid: input.sessionId,
      iat: Math.floor(input.issuedAtMs / 1000),
      exp: Math.floor(input.expiresAtMs / 1000),
    },
    requireSessionSecret(),
  )
}
