import type { MutationCtx } from '../_generated/server'
import { sha256Hex, stableStringify } from './crypto'
import { findRowByAppId, genericDb } from './db'
import { ApiError } from './errors'

export interface IdempotentOutcome {
  status: number
  body: unknown
  replayed: boolean
}

const TTL_MS = 24 * 60 * 60 * 1000

/**
 * Reserves the key before the business write, then stores the response. Same key
 * and body replays the stored answer; a different body is IDEMPOTENCY_MISMATCH.
 * A failed attempt releases the reservation so the retry is not poisoned.
 *
 * The row id is `sha256(endpoint:userId:key)`, not `sha256(key)`. The key alone is
 * global, so two accountants on two devices racing with the same client-generated
 * key — trivially likely with hand-typed or clock-derived keys — replayed each
 * other's money response and collided with IDEMPOTENCY_MISMATCH on different
 * payloads. Scoping binds the key to the caller and the route it is spent on.
 */
export async function withIdempotency(
  ctx: MutationCtx,
  key: string | null,
  rawBody: unknown,
  run: () => Promise<{ status: number; body: unknown }>,
  correlationId: string,
  scope: { userId: string; endpoint: string },
): Promise<IdempotentOutcome> {
  if (key === null || key.trim() === '' || key.length > 200) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'Idempotency-Key', reason: 'required' })
  }
  const db = genericDb(ctx)
  const hash = sha256Hex(stableStringify(rawBody))
  const id = sha256Hex(`${scope.endpoint}:${scope.userId}:${key}`)
  const now = Date.now()
  const existing = await findRowByAppId(db, 'idempotency_keys', id)
  if (existing !== null) {
    const storedExpiry = Date.parse(String(existing.doc['expires_at'] ?? ''))
    if (Number.isFinite(storedExpiry) && storedExpiry > now) {
      if (existing.doc['request_hash'] !== hash) {
        throw ApiError.make('IDEMPOTENCY_MISMATCH')
      }
      if (existing.doc['status'] === 'done') {
        return {
          status: Number(existing.doc['response_status'] ?? 200),
          body: existing.doc['response_body'],
          replayed: true,
        }
      }
      throw ApiError.make('CONFLICT_VERSION', { field: 'Idempotency-Key' })
    }
  }

  const record = {
    key,
    request_hash: hash,
    status: 'pending',
    response_status: null,
    response_body: null,
    correlation_id: correlationId,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + TTL_MS).toISOString(),
  }
  let rowId: unknown
  if (existing === null) {
    rowId = await db.insert('idempotency_keys', { ...record, id })
  } else {
    rowId = (existing.doc as { _id: unknown })._id
    await db.patch('idempotency_keys', rowId, record)
  }

  let result: { status: number; body: unknown }
  try {
    result = await run()
  } catch (err) {
    await db.delete('idempotency_keys', rowId)
    throw err
  }
  await db.patch('idempotency_keys', rowId, {
    status: 'done',
    response_status: result.status,
    response_body: result.body,
  })
  return { status: result.status, body: result.body, replayed: false }
}
