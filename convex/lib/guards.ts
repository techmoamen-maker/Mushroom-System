import { hasPermission, type Permission, type UserRole } from './constants'
import { ApiError } from './errors'
import {
  findByAppId,
  findRowByAppId,
  genericDb,
  type GenericDb,
} from './db'
import type { MutationCtx } from '../_generated/server'

export interface AuthUser {
  id: string
  name: string
  role: UserRole
  permissions: Permission[]
}

export function requirePermission(auth: AuthUser, permission: Permission): void {
  if (!hasPermission(auth.role, permission)) {
    throw ApiError.make('FORBIDDEN', { permission })
  }
}

export function requireOwner(auth: AuthUser): void {
  if (auth.role !== 'owner') {
    throw ApiError.make('FORBIDDEN', { reason: 'owner only' })
  }
}

export async function assertCycleOpen(
  db: GenericDb,
  cycleId: unknown,
): Promise<void> {
  if (cycleId === null || cycleId === undefined || cycleId === '') {
    return
  }
  const cycle = await findByAppId(db, 'cycles', String(cycleId))
  if (cycle === null) {
    throw ApiError.make('NOT_FOUND', { field: 'cycle_id' })
  }
  if (cycle['status'] === 'closed' || cycle['status'] === 'abandoned') {
    throw ApiError.make('CYCLE_CLOSED', { cycle_id: cycleId })
  }
}

export async function allocateNumericId(ctx: MutationCtx, collection: string): Promise<string> {
  const db = genericDb(ctx)
  const current = await findByAppId(db, 'meta', 'counters')
  const counters =
    current === null
      ? {}
      : ((current['counters'] as Record<string, number> | undefined) ?? {})
  const next = (counters[collection] ?? 0) + 1
  const nextCounters = { ...counters, [collection]: next }
  const nowIso = new Date().toISOString()
  if (current === null) {
    await db.insert('meta', {
      id: 'counters',
      counters: nextCounters,
      updated_at: nowIso,
      rev: 1,
    })
  } else {
    await db.patch('meta', (current as { _id: unknown })._id, {
      counters: nextCounters,
      updated_at: nowIso,
      rev: ((current['rev'] as number | undefined) ?? 0) + 1,
    })
  }
  return String(next)
}

export async function assertNoActiveCycle(
  ctx: MutationCtx,
  greenhouseId: string,
  candidateCycleId: string,
): Promise<void> {
  const db = genericDb(ctx)
  const guard = await findByAppId(db, 'meta', 'active_cycles')
  const map =
    guard === null ? {} : ((guard['by_greenhouse'] as Record<string, string> | undefined) ?? {})
  let activeId: string | undefined = map[greenhouseId]
  if (activeId === undefined) {
    const existing = await db
      .query('cycles')
      .withIndex('by_greenhouse_status', (q: any) =>
        q.eq('greenhouse_id', greenhouseId).eq('status', 'active'),
      )
      .first()
    activeId = (existing as Record<string, unknown> | null)?.['id'] as string | undefined
  }
  if (activeId !== undefined && activeId !== candidateCycleId) {
    throw ApiError.make('CYCLE_ALREADY_ACTIVE', {
      greenhouse_id: greenhouseId,
      cycle_id: activeId,
    })
  }
  const nextMap = { ...map, [greenhouseId]: candidateCycleId }
  const nowIso = new Date().toISOString()
  if (guard === null) {
    await db.insert('meta', {
      id: 'active_cycles',
      by_greenhouse: nextMap,
      updated_at: nowIso,
      rev: 1,
    })
  } else {
    await db.patch('meta', (guard as { _id: unknown })._id, {
      by_greenhouse: nextMap,
      updated_at: nowIso,
      rev: ((guard['rev'] as number | undefined) ?? 0) + 1,
    })
  }
}

export async function releaseActiveCycle(
  ctx: MutationCtx,
  greenhouseId: string,
  cycleId: string,
): Promise<void> {
  const db = genericDb(ctx)
  const guard = await findRowByAppId(db, 'meta', 'active_cycles')
  if (guard === null) {
    return
  }
  const map = (guard.doc['by_greenhouse'] as Record<string, string> | undefined) ?? {}
  if (map[greenhouseId] !== cycleId) {
    return
  }
  const next = { ...map }
  delete next[greenhouseId]
  await db.patch('meta', guard.docId, {
    by_greenhouse: next,
    updated_at: new Date().toISOString(),
    rev: ((guard.doc['rev'] as number | undefined) ?? 0) + 1,
  })
}
