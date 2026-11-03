import type { MutationCtx } from '../_generated/server'
import { diffChanges, writeAudit } from './audit'
import {
  completeDoc,
  findRowByAppId,
  genericDb,
  withoutSystemFields,
  type GenericDb,
} from './db'
import { ApiError } from './errors'
import type { ResourceConfig } from './fields'
import { newId } from './crypto'
import {
  allocateNumericId,
  assertCycleOpen,
  assertNoActiveCycle,
  releaseActiveCycle,
  type AuthUser,
} from './guards'
import { APPEND_ONLY_COLLECTIONS } from '../../src/lib/data/schema'

export interface WriteContext {
  auth: AuthUser
  correlationId: string
  nowIso: string
  ipHash?: string | null
}

/**
 * Append-only tables carry no mutable bookkeeping; their validator rejects extra fields. The set is the
 * one `/sync` already orders by `created_at` (`convex/data.ts`), so a table cannot be stamped one way and
 * read back by an index it does not have — which is how `maintenance_logs` and `petty_cash_transfers`
 * ended up syncable but with no `by_updated_at`, and soft-deletable but with no `rev` to compare.
 */
const APPEND_ONLY = new Set<string>(APPEND_ONLY_COLLECTIONS)

export function storedFieldsFor(
  collection: string,
  actor: string,
  nowIso: string,
): Record<string, unknown> {
  if (APPEND_ONLY.has(collection)) {
    return { created_at: nowIso, created_by: actor }
  }
  return {
    created_at: nowIso,
    created_by: actor,
    updated_at: nowIso,
    updated_by: actor,
    rev: 1,
    deleted_at: null,
  }
}

export async function createRecord(
  ctx: MutationCtx,
  config: ResourceConfig,
  data: Record<string, unknown>,
  wc: WriteContext,
  options: { id?: string } = {},
): Promise<Record<string, unknown>> {
  const db = genericDb(ctx)
  const id =
    options.id !== undefined
      ? options.id
      : config.numericId === true
        ? await allocateNumericId(ctx, config.collection)
        : newId()

  if (config.cycleField !== undefined) {
    await assertCycleOpen(db, data[config.cycleField])
  }
  if (config.collection === 'cycles' && data['status'] === 'active') {
    await assertNoActiveCycle(ctx, String(data['greenhouse_id']), id)
  }

  const doc = {
    ...completeDoc(config.collection, data),
    id,
    ...storedFieldsFor(config.collection, wc.auth.id, wc.nowIso),
  }
  await db.insert(config.collection, doc)
  await writeAudit(ctx, {
    at: wc.nowIso,
    actor: wc.auth.id,
    action: 'create',
    collection: config.collection,
    docId: id,
    changes: diffChanges(null, data),
    correlationId: wc.correlationId,
    ipHash: wc.ipHash ?? null,
  })
  return { ...doc }
}

export async function updateRecord(
  ctx: MutationCtx,
  config: ResourceConfig,
  id: string,
  patch: Record<string, unknown>,
  expectedRev: number,
  wc: WriteContext,
): Promise<Record<string, unknown>> {
  const db = genericDb(ctx)
  const row = await findRowByAppId(db, config.collection, id)
  if (row === null) {
    throw ApiError.make('NOT_FOUND')
  }
  const current = row.doc
  if (config.updateWindowHours !== undefined && wc.auth.role !== 'owner') {
    const createdAt = Date.parse(String(current['created_at'] ?? ''))
    if (
      Number.isFinite(createdAt) &&
      Date.parse(wc.nowIso) - createdAt > config.updateWindowHours * 60 * 60 * 1000
    ) {
      throw ApiError.make('FORBIDDEN', { reason: 'edit window closed' })
    }
  }
  if (config.cycleField !== undefined) {
    await assertCycleOpen(db, current[config.cycleField])
    if (patch[config.cycleField] !== undefined) {
      await assertCycleOpen(db, patch[config.cycleField])
    }
  }
  config.guardUpdate?.(current, patch)
  if (current['rev'] !== expectedRev) {
    throw ApiError.make('CONFLICT_VERSION', {
      expected: current['rev'],
      provided: expectedRev,
    })
  }
  const merged: Record<string, unknown> = { ...current, ...patch }
  const next: Record<string, unknown> = {
    ...patch,
  }
  let result: Record<string, unknown> = merged
  if (current['rev'] !== undefined) {
    next['updated_at'] = wc.nowIso
    next['updated_by'] = wc.auth.id
    next['rev'] = expectedRev + 1
    result = {
      ...merged,
      updated_at: wc.nowIso,
      updated_by: wc.auth.id,
      rev: expectedRev + 1,
    }
  }
  await db.patch(config.collection, row.docId, next)
  await writeAudit(ctx, {
    at: wc.nowIso,
    actor: wc.auth.id,
    action: 'update',
    collection: config.collection,
    docId: id,
    changes: diffChanges(current, merged, Object.keys(patch)),
    correlationId: wc.correlationId,
    ipHash: wc.ipHash ?? null,
  })
  return withoutSystemFields(result)
}

export async function deleteRecord(
  ctx: MutationCtx,
  config: ResourceConfig,
  id: string,
  expectedRev: number,
  wc: WriteContext,
): Promise<void> {
  const db = genericDb(ctx)
  const row = await findRowByAppId(db, config.collection, id)
  if (row === null) {
    throw ApiError.make('NOT_FOUND')
  }
  const current = row.doc
  if (config.cycleField !== undefined) {
    await assertCycleOpen(db, current[config.cycleField])
  }
  if (current['rev'] !== expectedRev) {
    throw ApiError.make('CONFLICT_VERSION', {
      expected: current['rev'],
      provided: expectedRev,
    })
  }
  await db.patch(config.collection, row.docId, {
    deleted_at: wc.nowIso,
    updated_at: wc.nowIso,
    updated_by: wc.auth.id,
    rev: expectedRev + 1,
  })
  if (config.collection === 'cycles') {
    const cycle = current
    const greenhouseId = cycle['greenhouse_id']
    if (typeof greenhouseId === 'string') {
      await releaseActiveCycle(ctx, greenhouseId, id)
    }
  }
  await writeAudit(ctx, {
    at: wc.nowIso,
    actor: wc.auth.id,
    action: 'delete',
    collection: config.collection,
    docId: id,
    changes: { deleted_at: { from: null, to: wc.nowIso } },
    correlationId: wc.correlationId,
    ipHash: wc.ipHash ?? null,
  })
}

export function sanitizeDoc(
  config: ResourceConfig,
  doc: Record<string, unknown>,
): Record<string, unknown> {
  const withoutSystem = { ...doc }
  delete withoutSystem['_id']
  delete withoutSystem['_creationTime']
  return config.sanitize === undefined ? withoutSystem : config.sanitize(withoutSystem)
}

export function expectRev(current: Record<string, unknown>, provided: number): void {
  if (current['rev'] !== provided) {
    throw ApiError.make('CONFLICT_VERSION', { expected: current['rev'], provided })
  }
}

export async function findOrThrow(
  db: GenericDb,
  collection: string,
  id: string,
): Promise<Record<string, unknown>> {
  const row = await findRowByAppId(db, collection, id)
  if (row === null) {
    throw ApiError.make('NOT_FOUND')
  }
  return row.doc
}
