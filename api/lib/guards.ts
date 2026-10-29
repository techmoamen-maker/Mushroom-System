import type { NextFunction, Request, Response } from 'express'
import { ApiError } from './errors'
import { hasPermission, type Permission } from './permissions'
import type { ServerContext } from './context'
import type { TxRepo } from './repo/repo'
import { DERIVED_FIELDS, type CollectionName } from '../../src/lib/data/schema'

export function permissionMiddleware(
  _ctx: ServerContext,
  permission: Permission,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, _res, next) => {
    if (req.auth === undefined) {
      next(ApiError.make('AUTH_REQUIRED'))
      return
    }
    if (!hasPermission(req.auth.user.role, permission)) {
      next(ApiError.make('FORBIDDEN', { permission }))
      return
    }
    next()
  }
}

/** `If-Match: "3"` (weak `W/` prefix tolerated); anything else is a validation failure. */
export function parseIfMatch(req: Request): number {
  const header = req.headers['if-match']
  if (typeof header !== 'string' || header === '') {
    throw ApiError.make('VALIDATION_FAILED', { field: 'If-Match', reason: 'required' })
  }
  const cleaned = header.replace(/^W\//, '').replace(/"/g, '').trim()
  if (!/^\d+$/.test(cleaned)) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'If-Match' })
  }
  return Number.parseInt(cleaned, 10)
}

export function rejectDerivedFields(
  collection: CollectionName,
  body: Record<string, unknown>,
): void {
  const derived = DERIVED_FIELDS[collection] ?? []
  for (const field of derived) {
    if (body[field] !== undefined) {
      throw ApiError.make('FIELD_DERIVED', { field })
    }
  }
}

export interface CycleGuardSink {
  get(collection: string, id: string): Promise<Record<string, unknown> | null>
}

/** R8: a closed cycle's children are read-only. */
export async function assertCycleOpen(
  sink: CycleGuardSink | TxRepo,
  cycleId: string | null | undefined,
): Promise<void> {
  if (cycleId === null || cycleId === undefined || cycleId === '') {
    return
  }
  const cycle = await sink.get('cycles', cycleId)
  if (cycle === null) {
    throw ApiError.make('NOT_FOUND', { field: 'cycle_id' })
  }
  if (cycle['status'] === 'closed' || cycle['status'] === 'abandoned') {
    throw ApiError.make('CYCLE_CLOSED', { cycle_id: cycleId })
  }
}

/** Allocates the next readable integer id inside the caller's transaction (§2.5). */
export async function allocateNumericId(
  tx: TxRepo,
  collection: string,
): Promise<string> {
  const current = await tx.get('meta', 'counters')
  const counters =
    current === null
      ? {}
      : ((current['counters'] as Record<string, number> | undefined) ?? {})
  const next = (counters[collection] ?? 0) + 1
  if (current === null) {
    await tx.create('meta', { id: 'counters', data: { counters: { [collection]: next } }, actor: 'system' })
  } else {
    await tx.update(
      'meta',
      'counters',
      { counters: { ...counters, [collection]: next } },
      current['rev'] as number,
      'system',
    )
  }
  return String(next)
}

/**
 * One `active` cycle per greenhouse (R9/R4). The guard doc makes the check
 * transactional; when it is absent, the existing active cycle is found by query.
 */
export async function assertNoActiveCycle(
  ctx: ServerContext,
  tx: TxRepo,
  greenhouseId: string,
  candidateCycleId: string,
): Promise<void> {
  const guard = await tx.get('meta', 'active_cycles')
  const map =
    guard === null ? {} : ((guard['by_greenhouse'] as Record<string, string> | undefined) ?? {})
  let activeId = map[greenhouseId]
  if (activeId === undefined) {
    const existing = await ctx.repo.list('cycles', {
      limit: 1,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [
        { field: 'greenhouse_id', op: '==', value: greenhouseId },
        { field: 'status', op: '==', value: 'active' },
      ],
      includeDeleted: false,
    })
    activeId = (existing.data[0] as Record<string, unknown> | undefined)?.['id'] as
      | string
      | undefined
  }
  if (activeId !== undefined && activeId !== candidateCycleId) {
    throw ApiError.make('CYCLE_ALREADY_ACTIVE', { greenhouse_id: greenhouseId, cycle_id: activeId })
  }
  const nextMap = { ...map, [greenhouseId]: candidateCycleId }
  if (guard === null) {
    await tx.create('meta', {
      id: 'active_cycles',
      data: { by_greenhouse: nextMap },
      actor: 'system',
    })
  } else {
    await tx.update(
      'meta',
      'active_cycles',
      { by_greenhouse: nextMap },
      guard['rev'] as number,
      'system',
    )
  }
}

export async function releaseActiveCycle(
  tx: TxRepo,
  greenhouseId: string,
  cycleId: string,
): Promise<void> {
  const guard = await tx.get('meta', 'active_cycles')
  if (guard === null) {
    return
  }
  const map = (guard['by_greenhouse'] as Record<string, string> | undefined) ?? {}
  if (map[greenhouseId] !== cycleId) {
    return
  }
  const next = { ...map }
  delete next[greenhouseId]
  await tx.update('meta', 'active_cycles', { by_greenhouse: next }, guard['rev'] as number, 'system')
}
