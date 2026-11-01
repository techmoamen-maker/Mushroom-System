import { createHash } from 'node:crypto'
import type { Request } from 'express'
import type { ServerContext } from './context'
import { ApiError } from './errors'
import type { TxRepo } from './repo/repo'

const TTL_MS = 24 * 60 * 60 * 1000

export interface IdempotentResult {
  replayed: boolean
  status: number
  body: unknown
}

/**
 * The business write. It runs inside the transaction that also records the key, so it must write
 * through `tx` and must not open a transaction of its own — anything committed outside `tx` is not
 * part of the same commit, which is the whole point.
 */
export type IdempotentWrite = (tx: TxRepo) => Promise<{ status: number; body: unknown }>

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

/** What a stored key document says about this request, or that the key is free. */
type Verdict =
  | { kind: 'free'; doc: Record<string, unknown> | null }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'mismatch' }
  | { kind: 'in-flight' }

function verdict(doc: Record<string, unknown> | null, hash: string, now: Date): Verdict {
  if (doc === null) {
    return { kind: 'free', doc: null }
  }
  const storedExpiry = Date.parse(String(doc['expires_at'] ?? ''))
  if (!Number.isFinite(storedExpiry) || storedExpiry <= now.getTime()) {
    // Past the TTL the row is nobody's reservation any more; this request reuses the id.
    return { kind: 'free', doc }
  }
  if (doc['request_hash'] !== hash) {
    return { kind: 'mismatch' }
  }
  if (doc['status'] === 'pending') {
    // A reservation that never got an answer, left by the build that used to write the key before
    // running the business call. Its owner must not be locked out for the rest of the TTL, but a
    // replay of it must not be answered with its empty body either.
    return { kind: 'in-flight' }
  }
  return {
    kind: 'replay',
    status: (doc['response_status'] as number | null) ?? 200,
    body: doc['response_body'],
  }
}

function answer(finished: Exclude<Verdict, { kind: 'free' }>): IdempotentResult {
  if (finished.kind === 'replay') {
    return { replayed: true, status: finished.status, body: finished.body }
  }
  if (finished.kind === 'mismatch') {
    throw ApiError.make('IDEMPOTENCY_MISMATCH')
  }
  throw ApiError.make('CONFLICT_VERSION', { field: 'Idempotency-Key' })
}

/**
 * Reserves the key *in the same transaction as the business write*, then stores the response.
 *
 * The reservation used to be its own commit before `create`, and releasing it after a failure was a
 * second commit whose error was swallowed. Losing that release — the adapter rejecting it, the
 * process dying in between — left the row `pending` for the whole 24 h TTL and locked its owner out:
 * the corrected retry was refused as `IDEMPOTENCY_MISMATCH`, the original body as `CONFLICT_VERSION`.
 * INV-4 and REVIEW-REPORT §10 item 14 (P1-9) require the opposite: a failed attempt must not spend a
 * key. One commit gives exactly that — a rolled back attempt leaves the row as it found it, and there
 * is no release write left to lose.
 *
 * Same key + same body replays; same key + different body is `IDEMPOTENCY_MISMATCH`. TTL 24 h.
 */
export async function withIdempotency(
  ctx: ServerContext,
  req: Request,
  body: unknown,
  create: IdempotentWrite,
): Promise<IdempotentResult> {
  const key = requireIdempotencyKey(req)
  const id = keyId(key)
  const hash = requestHash(body)
  const now = ctx.now()
  const expiresAt = new Date(now.getTime() + TTL_MS).toISOString()

  // Read before the transaction opens: a replay must not run the business write to find the stored
  // answer, and must not take a transaction slot just to be refused.
  const stored = verdict(await ctx.repo.get('idempotency_keys', id), hash, now)
  if (stored.kind !== 'free') {
    return answer(stored)
  }

  return ctx.repo.transaction(async (tx) => {
    // Reading the row *inside* the transaction is what makes the reservation safe: Firestore puts
    // that read in the transaction's read set, so a second request racing on the same key is aborted
    // and re-run when this one commits. On the re-run it reads the finished row and replays it,
    // instead of writing a second document.
    const current = verdict(await tx.get('idempotency_keys', id), hash, now)
    if (current.kind !== 'free') {
      return answer(current)
    }
    const result = await create(tx)
    const record: Record<string, unknown> = {
      key,
      request_hash: hash,
      status: 'done',
      response_status: result.status,
      response_body: result.body,
      correlation_id: req.correlationId,
      created_at: now.toISOString(),
      expires_at: expiresAt,
    }
    if (current.doc === null) {
      await tx.create('idempotency_keys', { id, data: record, actor: 'system' })
    } else {
      await tx.update('idempotency_keys', id, record, current.doc['rev'] as number, 'system')
    }
    return { replayed: false, status: result.status, body: result.body }
  })
}
