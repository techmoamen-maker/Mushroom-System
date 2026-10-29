import type { Request } from 'express'
import { ApiError } from './errors'
import type { Direction, WhereOp, WhereFilter } from './repo/repo'

export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200

export interface FilterSpec {
  field: string
  op: WhereOp
}

export interface ParsedListQuery {
  limit: number
  cursor: string | null
  sortField: string
  direction: Direction
  filters: WhereFilter[]
}

function parseLimit(raw: unknown): number {
  if (raw === undefined) {
    return DEFAULT_LIMIT
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'limit' })
  }
  const limit = Number.parseInt(raw, 10)
  if (limit < 1 || limit > MAX_LIMIT) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'limit', max: MAX_LIMIT })
  }
  return limit
}

export function parseListQuery(
  req: Request,
  options: {
    filters: Record<string, FilterSpec>
    sortField: string
    sortable?: readonly string[]
    direction?: Direction
  },
): ParsedListQuery {
  if (req.query['offset'] !== undefined) {
    // Keyset pagination only (INV-6); an offset would allow unbounded scans.
    throw ApiError.make('INVALID_CURSOR')
  }
  const limit = parseLimit(req.query['limit'])
  const cursorParam = req.query['cursor']
  if (cursorParam !== undefined && typeof cursorParam !== 'string') {
    throw ApiError.make('INVALID_CURSOR')
  }
  const directionParam = req.query['direction']
  const direction: Direction =
    directionParam === undefined
      ? (options.direction ?? 'desc')
      : directionParam === 'asc' || directionParam === 'desc'
        ? directionParam
        : (() => {
            throw ApiError.make('VALIDATION_FAILED', { field: 'direction' })
          })()

  const sortParam = req.query['sort']
  const sortField =
    typeof sortParam === 'string' && sortParam !== ''
      ? (options.sortable ?? [options.sortField]).includes(sortParam)
        ? sortParam
        : (() => {
            throw ApiError.make('VALIDATION_FAILED', { field: 'sort' })
          })()
      : options.sortField

  const filters: WhereFilter[] = []
  for (const [param, spec] of Object.entries(options.filters)) {
    const value = req.query[param]
    if (value === undefined) {
      continue
    }
    if (typeof value !== 'string') {
      throw ApiError.make('VALIDATION_FAILED', { field: param })
    }
    filters.push(coerceFilter(spec, value))
  }

  return {
    limit,
    cursor: typeof cursorParam === 'string' ? cursorParam : null,
    sortField,
    direction,
    filters,
  }
}

function coerceFilter(spec: FilterSpec, raw: string): WhereFilter {
  if (spec.op === 'in') {
    return { field: spec.field, op: 'in', value: raw.split(',').filter((v) => v !== '') }
  }
  const numeric = /^-?\d+$/.test(raw) ? Number(raw) : null
  if (
    numeric !== null &&
    (spec.field.endsWith('_piastres') ||
      spec.field.endsWith('_g') ||
      spec.field.endsWith('_milli') ||
      spec.field === 'rev')
  ) {
    return { field: spec.field, op: spec.op, value: numeric }
  }
  return { field: spec.field, op: spec.op, value: raw }
}
