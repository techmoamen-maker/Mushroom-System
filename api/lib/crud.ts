import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { writeAudit, diffChanges } from './audit'
import type { AuthContext } from './auth'
import type { ServerContext } from './context'
import { ApiError, sendData } from './errors'
import {
  allocateNumericId,
  assertCycleOpen,
  assertNoActiveCycle,
  parseIfMatch,
  permissionMiddleware,
  rejectDerivedFields,
} from './guards'
import { asyncRoute } from './http'
import { withIdempotency } from './idempotency'
import { parseListQuery, type FilterSpec } from './pagination'
import type { Permission } from './permissions'
import type { Direction } from './repo/repo'
import { isIsoUtc } from './validate'
import type { CollectionName } from '../../src/lib/data/schema'

export type FieldSpec =
  | { t: 'text'; max?: number; nullable?: boolean }
  | { t: 'id'; nullable?: boolean }
  | { t: 'int'; min?: number; max?: number; nullable?: boolean }
  | { t: 'bool'; nullable?: boolean }
  | { t: 'date'; nullable?: boolean }
  | { t: 'iso'; nullable?: boolean }
  | { t: 'enum'; values: readonly string[]; nullable?: boolean }
  | { t: 'enumArray'; values: readonly string[] }
  | { t: 'phaseTemplate' }

export const text = (max = 500): FieldSpec => ({ t: 'text', max })
export const textOrNull = (max = 500): FieldSpec => ({ t: 'text', max, nullable: true })
export const idField = (): FieldSpec => ({ t: 'id' })
export const idOrNull = (): FieldSpec => ({ t: 'id', nullable: true })
export const int = (min = 0, max = Number.MAX_SAFE_INTEGER): FieldSpec => ({ t: 'int', min, max })
export const intOrNull = (min = 0, max = Number.MAX_SAFE_INTEGER): FieldSpec => ({
  t: 'int',
  min,
  max,
  nullable: true,
})
export const bool = (): FieldSpec => ({ t: 'bool' })
export const dateField = (): FieldSpec => ({ t: 'date' })
export const dateOrNull = (): FieldSpec => ({ t: 'date', nullable: true })
export const isoField = (): FieldSpec => ({ t: 'iso' })
export const isoOrNull = (): FieldSpec => ({ t: 'iso', nullable: true })
export const enumOf = (values: readonly string[]): FieldSpec => ({ t: 'enum', values })
export const enumOrNull = (values: readonly string[]): FieldSpec => ({
  t: 'enum',
  values,
  nullable: true,
})
export const enumArray = (values: readonly string[]): FieldSpec => ({ t: 'enumArray', values })
export const phaseTemplate = (): FieldSpec => ({ t: 'phaseTemplate' })

export interface ResourceConfig {
  segment: string
  collection: CollectionName
  read: Permission
  create: Permission | null
  update: Permission | null
  remove: Permission | null
  fields: Record<string, FieldSpec>
  required: readonly string[]
  filters: Record<string, FilterSpec>
  sortField?: string
  sortable?: readonly string[]
  direction?: Direction
  /** Field holding the cycle reference; writes are refused when that cycle is closed. */
  cycleField?: string
  appendOnly?: boolean
  numericId?: boolean
  /** Extra fields rejected as derived (beyond DERIVED_FIELDS). */
  derivedExtra?: readonly string[]
  /** Writes are owner-only (matrix says O). */
  ownerOnly?: boolean
  /** Cross-field validation applied to the parsed write body. */
  validate?: (data: Record<string, unknown>, mode: 'create' | 'update') => void
  /** Extra guard applied to an update once the current row is known. */
  guardUpdate?: (current: Record<string, unknown>, patch: Record<string, unknown>) => void
  /** Author-only edits after this many hours; owner always may edit. */
  updateWindowHours?: number
  sanitize?: (doc: Record<string, unknown>) => Record<string, unknown>
}

const DEFAULT_SANITIZE = (doc: Record<string, unknown>): Record<string, unknown> => doc

export function parseFieldValue(spec: FieldSpec, raw: unknown, field: string): unknown {
  if (raw === null) {
    if ('nullable' in spec && spec.nullable === true) {
      return null
    }
    throw ApiError.make('VALIDATION_FAILED', { field, reason: 'null not allowed' })
  }
  switch (spec.t) {
    case 'text': {
      if (typeof raw !== 'string') {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      const normalised = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
      if (normalised.length === 0 || normalised.length > (spec.max ?? 500)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return normalised
    }
    case 'id': {
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > 120 || /\s/.test(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    }
    case 'int': {
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      if (raw < (spec.min ?? Number.MIN_SAFE_INTEGER) || raw > (spec.max ?? Number.MAX_SAFE_INTEGER)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    }
    case 'bool':
      if (typeof raw !== 'boolean') {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    case 'date':
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    case 'iso':
      if (typeof raw !== 'string' || !isIsoUtc(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    case 'enum':
      if (typeof raw !== 'string' || !spec.values.includes(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field, allowed: spec.values })
      }
      return raw
    case 'enumArray':
      if (
        !Array.isArray(raw) ||
        raw.length > 20 ||
        !raw.every((value) => typeof value === 'string' && spec.values.includes(value))
      ) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return [...new Set(raw)]
    case 'phaseTemplate': {
      if (!Array.isArray(raw) || raw.length > 12) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw.map((item) => {
        if (typeof item !== 'object' || item === null) {
          throw ApiError.make('VALIDATION_FAILED', { field })
        }
        const record = item as Record<string, unknown>
        const phase = record['phase']
        const minDays = record['min_days']
        const maxDays = record['max_days']
        const defaultDays = record['default_days']
        if (
          typeof phase !== 'string' ||
          typeof minDays !== 'number' ||
          typeof maxDays !== 'number' ||
          typeof defaultDays !== 'number' ||
          !Number.isSafeInteger(minDays) ||
          !Number.isSafeInteger(maxDays) ||
          !Number.isSafeInteger(defaultDays) ||
          minDays < 0 ||
          maxDays < minDays ||
          defaultDays < minDays ||
          defaultDays > maxDays
        ) {
          throw ApiError.make('VALIDATION_FAILED', { field })
        }
        return { phase, min_days: minDays, max_days: maxDays, default_days: defaultDays }
      })
    }
    default: {
      const exhaustive: never = spec
      throw new Error(`unhandled field kind: ${JSON.stringify(exhaustive)}`)
    }
  }
}

export function parseWriteBody(
  config: ResourceConfig,
  body: unknown,
  mode: 'create' | 'update',
): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  const record = body as Record<string, unknown>
  rejectDerivedFields(config.collection, record)
  for (const field of config.derivedExtra ?? []) {
    if (record[field] !== undefined) {
      throw ApiError.make('FIELD_DERIVED', { field })
    }
  }
  const out: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(record)) {
    if (value === undefined) {
      continue
    }
    const spec = config.fields[field]
    if (spec === undefined) {
      throw ApiError.make('VALIDATION_FAILED', { field, reason: 'unknown field' })
    }
    out[field] = parseFieldValue(spec, value, field)
  }
  if (mode === 'create') {
    for (const field of config.required) {
      if (out[field] === undefined) {
        throw ApiError.make('VALIDATION_FAILED', { field, reason: 'required' })
      }
    }
  } else if (Object.keys(out).length === 0) {
    throw ApiError.make('VALIDATION_FAILED', { reason: 'empty patch' })
  }
  config.validate?.(out, mode)
  return out
}

function withId(doc: Record<string, unknown>, id: string): Record<string, unknown> {
  return { ...doc, id }
}

export function crudRouter(ctx: ServerContext, config: ResourceConfig): Router {
  const router = Router()
  const base = `/${config.segment}`
  const sanitize = config.sanitize ?? DEFAULT_SANITIZE

  router.get(
    base,
    permissionMiddleware(ctx, config.read),
    asyncRoute(async (req, res) => {
      const query = parseListQuery(req, {
        filters: config.filters,
        sortField: config.sortField ?? 'created_at',
        sortable: config.sortable,
        direction: config.direction,
      })
      const page = await ctx.repo.list(config.collection, { ...query, includeDeleted: false })
      res.json({ data: page.data.map(sanitize), next_cursor: page.next_cursor })
    }),
  )

  router.get(
    `${base}/:id`,
    permissionMiddleware(ctx, config.read),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const doc = await ctx.repo.get(config.collection, id)
      if (doc === null) {
        throw ApiError.make('NOT_FOUND')
      }
      sendData(res, sanitize(withId(doc, id)))
    }),
  )

  const ownerGate = (req: Request, _res: Response, next: (err?: unknown) => void): void => {
    if (config.ownerOnly !== true) {
      next()
      return
    }
    if (req.auth?.user.role !== 'owner') {
      next(ApiError.make('FORBIDDEN', { reason: 'owner only' }))
      return
    }
    next()
  }

  if (config.create !== null) {
    router.post(
      base,
      permissionMiddleware(ctx, config.create),
      ownerGate,
      asyncRoute(async (req, res) => {
        const parsed = parseWriteBody(config, req.body, 'create')
        const result = await withIdempotency(ctx, req, req.body, async () => {
          const created = await createRecord(ctx, config, parsed, req)
          return { status: 201, body: { data: sanitize(created) } }
        })
        if (result.replayed) {
          res.setHeader('Idempotent-Replay', 'true')
        }
        res.status(result.replayed ? 200 : result.status).json(result.body)
      }),
    )
  }

  if (config.update !== null) {
    router.patch(
      `${base}/:id`,
      permissionMiddleware(ctx, config.update),
      ownerGate,
      asyncRoute(async (req, res) => {
        const id = req.params['id'] as string
        const expectedRev = parseIfMatch(req)
        const patch = parseWriteBody(config, req.body, 'update')
        const auth = req.auth as AuthContext
        const updated = await ctx.repo.transaction(async (tx) => {
          const current = await tx.get(config.collection, id)
          if (current === null) {
            throw ApiError.make('NOT_FOUND')
          }
          if (config.updateWindowHours !== undefined && auth.user.role !== 'owner') {
            const createdAt = Date.parse(String(current['created_at'] ?? ''))
            if (
              Number.isFinite(createdAt) &&
              ctx.now().getTime() - createdAt > config.updateWindowHours * 60 * 60 * 1000
            ) {
              throw ApiError.make('FORBIDDEN', { reason: 'edit window closed' })
            }
          }
          if (config.cycleField !== undefined) {
            await assertCycleOpen(tx, current[config.cycleField] as string | null | undefined)
            if (patch[config.cycleField] !== undefined) {
              await assertCycleOpen(tx, patch[config.cycleField] as string | null | undefined)
            }
          }
          config.guardUpdate?.(current, patch)
          const next = await tx.update(config.collection, id, patch, expectedRev, auth.user.id)
          await writeAudit(tx, {
            at: ctx.now().toISOString(),
            actor: auth.user.id,
            action: 'update',
            collection: config.collection,
            docId: id,
            changes: diffChanges(current, next, Object.keys(patch)),
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
          return next
        })
        sendData(res, sanitize(withId(updated, id)))
      }),
    )
  }

  if (config.remove !== null) {
    router.delete(
      `${base}/:id`,
      permissionMiddleware(ctx, config.remove),
      ownerGate,
      asyncRoute(async (req, res) => {
        const id = req.params['id'] as string
        const expectedRev = parseIfMatch(req)
        const auth = req.auth as AuthContext
        await ctx.repo.transaction(async (tx) => {
          const current = await tx.get(config.collection, id)
          if (current === null) {
            throw ApiError.make('NOT_FOUND')
          }
          if (config.cycleField !== undefined) {
            await assertCycleOpen(tx, current[config.cycleField] as string | null | undefined)
          }
          const deleted = await tx.softDelete(config.collection, id, expectedRev, auth.user.id)
          await writeAudit(tx, {
            at: ctx.now().toISOString(),
            actor: auth.user.id,
            action: 'delete',
            collection: config.collection,
            docId: id,
            changes: { deleted_at: { from: null, to: deleted['deleted_at'] } },
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
        })
        res.status(204).end()
      }),
    )
  }

  return router
}

export async function createRecord(
  ctx: ServerContext,
  config: ResourceConfig,
  data: Record<string, unknown>,
  req: Request,
): Promise<Record<string, unknown>> {
  const auth = req.auth as AuthContext
  return ctx.repo.transaction(async (tx) => {
    const id =
      config.numericId === true
        ? await allocateNumericId(tx, config.collection)
        : randomUUID()
    if (config.cycleField !== undefined) {
      await assertCycleOpen(tx, data[config.cycleField] as string | null | undefined)
    }
    if (config.collection === 'cycles' && data['status'] === 'active') {
      await assertNoActiveCycle(ctx, tx, String(data['greenhouse_id']), id)
    }
    const doc = await tx.create(config.collection, { id, data, actor: auth.user.id })
    await writeAudit(tx, {
      at: ctx.now().toISOString(),
      actor: auth.user.id,
      action: 'create',
      collection: config.collection,
      docId: id,
      changes: diffChanges(null, data),
      correlationId: req.correlationId,
      sessionId: auth.session.id,
    })
    return withId(doc, id)
  })
}

export function respondReplay(res: Response, replayed: boolean): void {
  if (replayed) {
    res.setHeader('Idempotent-Replay', 'true')
  }
}
