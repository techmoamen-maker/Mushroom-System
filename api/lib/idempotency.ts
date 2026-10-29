import { createHash } from 'node:crypto'
import type { Request } from 'express'
import type { ServerContext } from './context'
import { ApiError, isApiError } from './errors'

const TTL_MS = 24 * 60 * 60 * 1000

export interface IdempotentResult {
  replayed: boolean
  status: number
  body: unknown
}

function keyId(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

function requestHash(body: unknown): string {
  return createHash('sha256').update(stableStringify(body)).digest('hex')
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

export function requireIdempotencyKey(req: Request): string {
  const header = req.headers['idempotency-key']
  if (typeof header !== 'string' || header.trim() === '' || header.length > 200) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'Idempotency-Key', reason: 'required' })
  }
  return header.trim()
}

/**
 * Reserves the key *before* the business write, so a second request carrying the same
 * key cannot start its own create while the first is still running (the unique key
 * document aborts it). Then runs `create` and stores the response. Same key + same
 * body replays; same key + different body is IDEMPOTENCY_MISMATCH. TTL 24 h.
 */
export async function withIdempotency(
  ctx: ServerContext,
  req: Request,
  body: unknown,
  create: () => Promise<{ status: number; body: unknown }>,
): Promise<IdempotentResult> {
  const key = requireIdempotencyKey(req)
  const id = keyId(key)
  const hash = requestHash(body)
  const now = ctx.now()
  const expiresAt = new Date(now.getTime() + TTL_MS).toISOString()

  let reserved: Record<string, unknown>
  const existing = await ctx.repo.get('idempotency_keys', id)
  if (existing !== null) {
    const storedExpiry = Date.parse(String(existing['expires_at'] ?? ''))
    if (Number.isFinite(storedExpiry) && storedExpiry > now.getTime()) {
      if (existing['request_hash'] !== hash) {
        throw ApiError.make('IDEMPOTENCY_MISMATCH')
      }
      if (existing['status'] === 'pending') {
        // The first request owns the key until it answers; a replay that arrives mid-flight
        // is a version conflict, never a second business write.
        throw ApiError.make('CONFLICT_VERSION', { field: 'Idempotency-Key' })
      }
      return {
        replayed: true,
        status: (existing['response_status'] as number | null) ?? 200,
        body: existing['response_body'],
      }
    }
    reserved = await ctx.repo.update(
      'idempotency_keys',
      id,
      pendingData(key, hash, req, now, expiresAt),
      existing['rev'] as number,
      'system',
    )
  } else {
    try {
      reserved = await ctx.repo.create('idempotency_keys', {
        id,
        data: pendingData(key, hash, req, now, expiresAt),
        actor: 'system',
      })
    } catch (err) {
      if (isApiError(err) && err.code === 'CONFLICT_VERSION') {
        throw ApiError.make('CONFLICT_VERSION', { field: 'Idempotency-Key' })
      }
      throw err
    }
  }

  let result: { status: number; body: unknown }
  try {
    result = await create()
  } catch (err) {
    // A failed attempt must not haunt the retry: release the reservation so the same key
    // can be used again (INV-4).
    await ctx.repo.hardDelete('idempotency_keys', id).catch(() => undefined)
    throw err
  }
  await ctx.repo.update(
    'idempotency_keys',
    id,
    {
      status: 'done',
      response_status: result.status,
      response_body: result.body,
    },
    reserved['rev'] as number,
    'system',
  )
  return { replayed: false, status: result.status, body: result.body }
}

function pendingData(
  key: string,
  hash: string,
  req: Request,
  now: Date,
  expiresAt: string,
): Record<string, unknown> {
  return {
    key,
    request_hash: hash,
    status: 'pending',
    response_status: null,
    response_body: null,
    correlation_id: req.correlationId,
    created_at: now.toISOString(),
    expires_at: expiresAt,
  }
}
