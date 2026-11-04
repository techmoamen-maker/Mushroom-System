import { internal } from './_generated/api'
import type { ActionCtx } from './_generated/server'
import { ERROR_CODES, httpStatusOf, type SerializedError } from './lib/errors'
import { configBySegment } from './lib/resources'
import { sha256Hex } from './lib/crypto'
import { newId } from './lib/crypto'
import type { UserRole } from './lib/constants'

export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers':
    'accept, content-type, authorization, idempotency-key, if-match, x-correlation-id',
  'access-control-expose-headers': 'idempotent-replay, x-correlation-id, retry-after',
  'access-control-max-age': '86400',
}

export interface RouteAuth {
  userId: string
  role: UserRole
  sessionId: string
  expiresAt: string
  user: { id: string; name: string; role: string; permissions: string[] }
}

export type AuthOutcome = { ok: true; auth: RouteAuth } | { ok: false; error: SerializedError }

export type HandlerResult =
  | { status: number; body?: unknown; headers?: Record<string, string> }
  | { error: SerializedError }

export function correlationId(): string {
  return newId()
}

export function jsonResponse(
  body: unknown,
  status: number,
  correlation: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'x-correlation-id': correlation,
      // Measured in Playwright's Firefox: an API answer with no freshness information is replayed from the
      // browser's HTTP cache while the device is offline, so a screen could show a figure the server never
      // confirmed. Every answer here is the same rule the Express backend applies (`api/lib/http.ts:noStore`).
      'cache-control': 'no-store',
      ...headers,
    },
  })
}

export function errorResponse(error: SerializedError, correlation: string): Response {
  const [, message, retryable] = ERROR_CODES[error.code]
  const body: Record<string, unknown> = {
    error: {
      code: error.code,
      message,
      retryable,
      correlation_id: correlation,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  }
  const headers: Record<string, string> = {}
  if (error.code === 'RATE_LIMITED') {
    const retryAfterMs = error.details?.['retry_after_ms']
    if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
      headers['retry-after'] = String(Math.max(1, Math.ceil(retryAfterMs / 1000)))
    }
  }
  return jsonResponse(body, httpStatusOf(error), correlation, headers)
}

export function optionsResponse(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization')
  if (header === null || !header.startsWith('Bearer ')) {
    return null
  }
  const token = header.slice('Bearer '.length).trim()
  return token === '' ? null : token
}

export async function authenticateRequest(
  ctx: ActionCtx,
  request: Request,
): Promise<AuthOutcome> {
  const token = bearerToken(request)
  if (token === null) {
    return { ok: false, error: { code: 'AUTH_REQUIRED' } }
  }
  const result = await ctx.runQuery(internal.auth.authenticate, { token })
  if (!result.ok) {
    return { ok: false, error: result.error as SerializedError }
  }
  return {
    ok: true,
    auth: {
      userId: result.value.user.id,
      role: result.value.user.role as UserRole,
      sessionId: result.value.sessionId,
      expiresAt: result.value.expiresAt,
      user: result.value.user,
    },
  }
}

export function clientHashes(request: Request): { ipHash: string; uaHash: string } {
  const forwarded = request.headers.get('x-forwarded-for')
  const realIp = request.headers.get('x-real-ip')
  const ip = forwarded !== null ? (forwarded.split(',')[0] ?? '').trim() : (realIp ?? 'unknown')
  return {
    ipHash: sha256Hex(ip === '' ? 'unknown' : ip),
    uaHash: sha256Hex(request.headers.get('user-agent') ?? 'unknown'),
  }
}

export function pathAndQuery(request: Request): { path: string; params: Record<string, string> } {
  const url = new URL(request.url)
  const params: Record<string, string> = {}
  url.searchParams.forEach((value, key) => {
    params[key] = value
  })
  return { path: url.pathname, params }
}

export function apiPath(path: string): string | null {
  if (path === '/api') {
    return ''
  }
  if (!path.startsWith('/api/')) {
    return null
  }
  return path.slice('/api'.length)
}

export interface MatchedResource {
  segment: string
  id: string | null
}

export function matchResource(path: string): MatchedResource | null {
  const trimmed = path.startsWith('/') ? path.slice(1) : path
  if (trimmed === '') {
    return null
  }
  const candidates: MatchedResource[] = []
  const segments = trimmed.split('/')
  for (let take = segments.length; take >= 1; take--) {
    const prefix = segments.slice(0, take).join('/')
    const config = configBySegment(prefix)
    if (config !== null) {
      const rest = segments.slice(take)
      candidates.push({ segment: prefix, id: rest.length === 0 ? null : rest.join('/') })
    }
  }
  return candidates[0] ?? null
}

export function parseIfMatch(request: Request): { ok: true; rev: number } | { ok: false } {
  const header = request.headers.get('if-match')
  if (header === null || header === '') {
    return { ok: false }
  }
  const cleaned = header.replace(/^W\//, '').replace(/"/g, '').trim()
  if (!/^\d+$/.test(cleaned)) {
    return { ok: false }
  }
  return { ok: true, rev: Number.parseInt(cleaned, 10) }
}

const LARGE_BODY_PATHS = ['/api/production/bulk', '/api/telemetry/ingest', '/api/invoices']
const DEFAULT_BODY_CAP = 64 * 1024
const LARGE_BODY_CAP = 256 * 1024

export function bodyCapFor(path: string): number {
  return LARGE_BODY_PATHS.some((large) => path.startsWith(large)) ? LARGE_BODY_CAP : DEFAULT_BODY_CAP
}

export function bodyTooLarge(request: Request, path: string): boolean {
  const length = request.headers.get('content-length')
  if (length === null || !/^\d+$/.test(length)) {
    return false
  }
  return Number.parseInt(length, 10) > bodyCapFor(path)
}

export type JsonBodyOutcome = { ok: true; body: unknown } | { ok: false }

export async function readJsonBody(request: Request): Promise<JsonBodyOutcome> {
  const text = await request.text()
  if (text.trim() === '') {
    return { ok: true, body: undefined }
  }
  try {
    return { ok: true, body: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

export function sanitizeMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown non-Error thrown value'
}
