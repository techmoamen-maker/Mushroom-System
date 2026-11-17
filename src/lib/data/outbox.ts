import { ClientError, isPermanentFailure } from '../errors'
import {
  recordKey,
  readRecord,
  toCached,
  upsertRecords,
  type MushroomDb,
  type OutboxOp,
  type OutboxRow,
} from './db'

export interface OutboxClient {
  post<T>(path: string, body: unknown, options?: { idempotencyKey?: string }): Promise<T>
  patch<T>(path: string, body: unknown, options?: { ifMatch?: number }): Promise<T>
  delete<T = void>(path: string, options?: { ifMatch?: number }): Promise<T>
}

const COLLECTION_PATHS: Record<string, string> = {
  users: '/users',
  settings: '/settings',
  devices: '/devices',
  greenhouses: '/greenhouses',
  varieties: '/varieties',
  partners: '/partners',
  suppliers: '/suppliers',
  customers: '/customers',
  price_list_items: '/price-list-items',
  employees: '/employees',
  assets: '/assets',
  maintenance_logs: '/maintenance-logs',
  cycles: '/cycles',
  chamber_phase_history: '/chamber-phase-history',
  operational_logs: '/operational-logs',
  production: '/production',
  waste_logs: '/waste-logs',
  inventory_items: '/inventory-items',
  inventory_movements: '/inventory-movements',
  invoices: '/invoices',
  transactions: '/transactions',
  payments: '/payments',
  expenses: '/expenses',
  petty_cash: '/petty-cash',
  petty_cash_transfers: '/petty-cash/transfers',
  labour_entries: '/labour-entries',
  payroll_entries: '/payroll-entries',
  utility_readings: '/utility-readings',
  sensor_readings: '/sensor-readings',
  audit_log: '/audit-log',
}

export function pathFor(collection: string): string {
  const path = COLLECTION_PATHS[collection]
  if (path === undefined) {
    throw new Error(`no API path for collection ${collection}`)
  }
  return path
}

function newKey(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export interface EnqueueInput {
  collection: string
  op: OutboxOp
  docId: string
  payload: Record<string, unknown> | null
  ifMatch?: number | null
  idempotencyKey?: string
}

/**
 * Writes the optimistic cache row and the durable outbox row together.
 * The idempotency key is generated once and reused by every retry.
 *
 * Coalescing (edit-then-delete works on the first try): a second write for a
 * record that already has an unsent change is folded into that pending row
 * instead of being refused or stacked:
 * - pending update + new delete → drop the update, enqueue the delete with the
 *   original `if_match` and rollback snapshot;
 * - pending update + new update → replace the payload, keep originals;
 * - pending create + new update → merge the payload into the create;
 * - pending create + new delete → drop both (the record never existed remotely).
 *
 * The optimistic cache also preserves the cached `rev` on update/create, so a
 * later delete enqueued with no `ifMatch` still carries the server revision.
 */
export async function enqueueWrite(db: MushroomDb, input: EnqueueInput): Promise<OutboxRow> {
  const key = recordKey(input.collection, input.docId)
  const base = await readRecord(db, input.collection, input.docId)
  const baseRev = typeof base?.['rev'] === 'number' ? (base['rev'] as number) : null

  return db.transaction('rw', db.docs, db.outbox, async () => {
    const existing = await db.docs.get(key)
    const pending = (await db.outbox
      .where('collection')
      .equals(input.collection)
      .filter((row) => row.doc_id === input.docId && row.state === 'pending')
      .toArray())[0]
    if (pending !== undefined && pending.seq !== undefined) {
      if (pending.op === 'delete') {
        // A delete is already queued; nothing more to do.
        return pending
      }
      if (pending.op === 'create' && input.op === 'delete') {
        // The record never reached the server: drop the pending create and
        // the optimistic doc entirely — there is nothing to delete remotely.
        await db.outbox.delete(pending.seq)
        await db.docs.delete(key)
        return { ...pending, op: 'delete' }
      }
      if (pending.op === 'create' && input.op === 'update') {
        const merged: OutboxRow = {
          ...pending,
          payload: { ...(pending.payload ?? {}), ...(input.payload ?? {}) },
        }
        await db.outbox.put(merged)
        await db.docs.put({
          ...toCached(input.collection, { ...(merged.payload ?? {}), id: input.docId }),
          rev: existing?.rev ?? null,
        })
        return merged
      }
      if (pending.op === 'update' && input.op === 'update') {
        const merged: OutboxRow = {
          ...pending,
          payload: input.payload,
        }
        await db.outbox.put(merged)
        await db.docs.put({
          ...toCached(input.collection, { ...(input.payload ?? {}), id: input.docId }),
          rev: existing?.rev ?? null,
        })
        return merged
      }
      if (pending.op === 'update' && input.op === 'delete') {
        await db.outbox.delete(pending.seq)
        const row: OutboxRow = {
          id: input.idempotencyKey ?? newKey(),
          collection: input.collection,
          op: 'delete',
          doc_id: input.docId,
          payload: null,
          if_match: pending.if_match ?? input.ifMatch ?? baseRev,
          idempotency_key: input.idempotencyKey ?? pending.idempotency_key,
          base_doc: pending.base_doc ?? base,
          attempts: 0,
          next_retry_at: 0,
          state: 'pending',
          error_code: null,
          error_message: null,
        }
        if (existing !== undefined) {
          await db.docs.put({ ...existing, deleted_at: new Date().toISOString() })
        }
        await db.outbox.add(row)
        return row
      }
      // Any other pending-op pairing falls through to a fresh row below.
    }

    const idempotencyKey = input.idempotencyKey ?? newKey()
    const effectiveIfMatch =
      input.op === 'create' ? null : (input.ifMatch ?? baseRev)
    const row: OutboxRow = {
      id: idempotencyKey,
      collection: input.collection,
      op: input.op,
      doc_id: input.docId,
      payload: input.payload,
      if_match: effectiveIfMatch,
      idempotency_key: idempotencyKey,
      base_doc: base,
      attempts: 0,
      next_retry_at: 0,
      state: 'pending',
      error_code: null,
      error_message: null,
    }
    if (input.op === 'delete') {
      if (existing !== undefined) {
        await db.docs.put({
          ...existing,
          deleted_at: new Date().toISOString(),
        })
      }
    } else {
      await db.docs.put({
        ...toCached(input.collection, { ...(input.payload ?? {}), id: input.docId }),
        // The optimistic payload carries no server rev; keep the cached one so
        // a subsequent delete/update can still send If-Match.
        rev: existing?.rev ?? baseRev,
      })
    }
    await db.outbox.add(row)
    return row
  })
}

export interface FlushResult {
  sent: number
  stopped: boolean
  error?: ClientError
  row?: OutboxRow
}

const BASE_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 60_000
const MAX_ATTEMPTS = 10

export function backoffMs(attempts: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1))
}

/**
 * Drains pending rows in insertion order. A permanent 4xx rolls the optimistic
 * row back to `base_doc` and surfaces the server's Arabic message. A retryable
 * failure keeps the row and schedules a backoff. Later rows wait, so ordering
 * (and therefore foreign-key reality) is preserved.
 */
export async function flushOutbox(
  db: MushroomDb,
  client: OutboxClient,
  options: { now?: () => number; maxRows?: number } = {},
): Promise<FlushResult> {
  const now = options.now ?? (() => Date.now())
  const maxRows = options.maxRows ?? 100
  const rows = await db.outbox.where('state').equals('pending').sortBy('seq')
  let sent = 0
  for (const row of rows.slice(0, maxRows)) {
    if (row.next_retry_at > now()) {
      break
    }
    try {
      const response = await sendRow(client, row)
      await db.transaction('rw', db.docs, db.outbox, async () => {
        if (row.op === 'delete') {
          const existing = await db.docs.get(recordKey(row.collection, row.doc_id))
          if (existing !== undefined) {
            await db.docs.put({ ...existing, deleted_at: new Date(now()).toISOString() })
          }
        } else {
          const doc = (response as { data?: Record<string, unknown> } | undefined)?.data
          if (doc !== undefined) {
            const serverId = String(doc['id'] ?? row.doc_id)
            if (row.op === 'create' && serverId !== row.doc_id) {
              // Server may assign a canonical ID (e.g. numericId collections).
              // Replace the optimistic local-id record with the server record.
              await db.docs.delete(recordKey(row.collection, row.doc_id))
              await db.docs.put(toCached(row.collection, { ...doc, id: serverId }))
            } else {
              await db.docs.put(toCached(row.collection, { ...doc, id: row.doc_id }))
            }
          }
        }
        if (row.seq !== undefined) {
          await db.outbox.delete(row.seq)
        }
      })
      sent += 1
    } catch (err) {
      const clientError = err instanceof ClientError ? err : new ClientError({
        code: 'INTERNAL',
        message: 'حصل خطأ غير متوقع، جرّب تاني',
        status: 0,
        retryable: true,
        details: { cause: err instanceof Error ? err.message : String(err) },
      })
      if (isPermanentFailure(clientError)) {
        await rollbackRow(db, row)
        const failed: OutboxRow = {
          ...row,
          state: 'failed',
          attempts: row.attempts + 1,
          error_code: clientError.code,
          error_message: clientError.message,
        }
        if (row.seq !== undefined) {
          await db.outbox.put(failed)
        }
        return {
          sent,
          stopped: true,
          row: failed,
          // Present both versions on a conflict: the local base and the server detail.
          error: new ClientError({
            code: clientError.code,
            message: clientError.message,
            status: clientError.status,
            retryable: false,
            correlationId: clientError.correlationId,
            details: { local: row.base_doc ?? null, ...(clientError.details ?? {}) },
          }),
        }
      }
      const attempts = row.attempts + 1
      if (attempts >= MAX_ATTEMPTS) {
        await rollbackRow(db, row)
        const dead: OutboxRow = {
          ...row,
          state: 'failed',
          attempts,
          error_code: clientError.code,
          error_message: clientError.message,
        }
        if (row.seq !== undefined) {
          await db.outbox.put(dead)
        }
        return { sent, stopped: true, row: dead, error: clientError }
      }
      const retried: OutboxRow = {
        ...row,
        attempts,
        next_retry_at: now() + backoffMs(attempts),
        error_code: clientError.code,
        error_message: clientError.message,
      }
      if (row.seq !== undefined) {
        await db.outbox.put(retried)
      }
      return { sent, stopped: true, row: retried, error: clientError }
    }
  }
  return { sent, stopped: false }
}

async function sendRow(client: OutboxClient, row: OutboxRow): Promise<unknown> {
  const base = `${pathFor(row.collection)}/${encodeURIComponent(row.doc_id)}`
  if (row.op === 'create') {
    return client.post(pathFor(row.collection), row.payload, {
      idempotencyKey: row.idempotency_key,
    })
  }
  if (row.op === 'update') {
    return client.patch(base, row.payload, {
      ifMatch: row.if_match ?? undefined,
    })
  }
  return client.delete(base, { ifMatch: row.if_match ?? undefined })
}

async function rollbackRow(db: MushroomDb, row: OutboxRow): Promise<void> {
  const key = recordKey(row.collection, row.doc_id)
  if (row.base_doc === null) {
    await db.docs.delete(key)
    return
  }
  await db.docs.put(toCached(row.collection, { ...row.base_doc, id: row.doc_id }))
}

/** True when this record has an unsent local change (a pull must not clobber it). */
export async function hasPendingWrite(
  db: MushroomDb,
  collection: string,
  docId: string,
): Promise<boolean> {
  const rows = await db.outbox
    .where('collection')
    .equals(collection)
    .filter((row) => row.doc_id === docId && row.state === 'pending')
    .toArray()
  return rows.length > 0
}

export async function discardFailed(db: MushroomDb, seq: number): Promise<void> {
  await db.outbox.delete(seq)
}

export { upsertRecords }
