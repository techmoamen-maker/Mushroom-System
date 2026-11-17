import type { QueryCtx } from '../_generated/server'
import type { CollectionName } from '../../src/lib/data/schema'
import type { ResourceConfig, WhereOp } from './fields'
import { ApiError } from './errors'
import { planRead } from './index_plan'
import { base64urlToUtf8, utf8ToBase64url } from './crypto'

export interface WhereFilter {
  field: string
  op: WhereOp | '>'
  value: unknown
}

export interface GenericDb {
  query(table: string): any
  get(table: string, id: any): Promise<any>
  insert(table: string, doc: any): Promise<any>
  patch(table: string, id: any, patch: any): Promise<void>
  delete(table: string, id: any): Promise<void>
}

export function genericDb(ctx: QueryCtx): GenericDb {
  return ctx.db as unknown as GenericDb
}

export type AnyDoc = Record<string, unknown> & { _id?: unknown; id: string }

const NULLABLE_DEFAULTS: Partial<Record<CollectionName, readonly string[]>> = {
  users: ['pin_hash', 'last_login_at', 'locked_until'],
  sessions: ['revoked_at'],
  audit_log: ['ip_hash', 'session_id'],
  devices: ['device_code', 'key_hash', 'last_seen_at', 'firmware'],
  greenhouses: [
    'total_area_cm2',
    'shelf_area_cm2',
    'shelf_count',
    'capacity_qty',
    'capacity_unit',
    'rent_amount_piastres',
    'rent_period',
    'insulation_efficiency_bp',
    'status_override',
  ],
  varieties: ['code', 'casing_g_per_m2', 'expected_be_bp', 'notes'],
  partners: ['notes'],
  suppliers: ['phone', 'notes'],
  customers: ['phone', 'notes'],
  employees: ['chamber_id', 'phone'],
  cycles: [
    'batch_id',
    'phase_start_date',
    'active_flush',
    'compost_supplier_id',
    'compost_qty_g',
    'compost_dry_weight_g',
    'compost_type',
    'lot_number',
    'spawn_qty_g',
    'casing_qty_g',
    'initial_investment_piastres',
    'closed_at',
    'closed_by',
    'close_note',
  ],
  chamber_phase_history: ['from_phase', 'reason'],
  operational_logs: ['notes'],
  production: ['note'],
  waste_logs: ['cycle_id', 'note'],
  inventory_items: ['pack_size_milli', 'supplier_id'],
  inventory_movements: [
    'cycle_id',
    'chamber_id',
    'supplier_id',
    'reason',
    'waste_category',
    'ref_doc_id',
  ],
  invoices: ['invoice_no', 'dispatch_note_no', 'notes'],
  transactions: ['return_reason', 'waste_category'],
  payments: ['invoice_id', 'expense_id', 'petty_cash_id', 'reference'],
  expenses: [
    'cycle_id',
    'petty_cash_id',
    'supplier_id',
    'approved_by',
    'approved_at',
    'note',
    'receipt_url',
  ],
  labour_entries: ['cycle_id', 'hours_milli', 'qty_milli', 'note'],
  payroll_entries: ['paid_at', 'petty_cash_id'],
  utility_readings: ['meter_id'],
  assets: ['chamber_id', 'maintenance_interval_days'],
  maintenance_logs: ['cycle_id', 'vendor', 'note'],
  sensor_readings: ['cycle_id', 'depth_cm', 'device_id'],
}

const REQUIRED_DEFAULTS: Partial<Record<CollectionName, Record<string, unknown>>> = {
  // The stored document is not valid without these. `parseWriteBody` already refuses a POST that omits
  // a field named in `config.required`, so what reaches here is a writer that does not go through it:
  // `seed.ts`, the ops modules, and `allocated_from`, which no route requires.
  expenses: { status: 'draft', allocated_from: 'direct' },
  production: { qty_unit: 'kg' },
}

/** Fills nullable columns the caller omitted so every stored row matches the validator. */
export function completeDoc(
  collection: CollectionName,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of NULLABLE_DEFAULTS[collection] ?? []) {
    out[field] = null
  }
  Object.assign(out, REQUIRED_DEFAULTS[collection] ?? {}, data)
  return out
}

export function withoutSystemFields(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(doc)) {
    if (key === '_id' || key === '_creationTime') {
      continue
    }
    out[key] = value
  }
  return out
}

export async function findByAppId(
  db: GenericDb,
  table: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const found = await db
    .query(table)
    .withIndex('by_app_id', (q: any) => q.eq('id', id))
    .first()
  return (found as Record<string, unknown> | null) ?? null
}

export interface StoredRow {
  docId: unknown
  doc: Record<string, unknown>
}

export async function findRowByAppId(
  db: GenericDb,
  table: string,
  id: string,
): Promise<StoredRow | null> {
  const found = await db
    .query(table)
    .withIndex('by_app_id', (q: any) => q.eq('id', id))
    .first()
  if (found === null) {
    return null
  }
  return { docId: (found as any)._id, doc: found as Record<string, unknown> }
}

export function encodeCursor(sortValue: unknown, id: string): string {
  return utf8ToBase64url(JSON.stringify({ s: sortValue ?? null, i: id }))
}

export function decodeCursor(cursor: string | null): { s: unknown; i: string } | null {
  if (cursor === null) {
    return null
  }
  try {
    const parsed = JSON.parse(base64urlToUtf8(cursor)) as { s?: unknown; i?: unknown }
    if (typeof parsed.i !== 'string') {
      throw new Error('bad cursor')
    }
    return { s: parsed.s ?? null, i: parsed.i }
  } catch {
    throw ApiError.make('INVALID_CURSOR')
  }
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) {
    return 0
  }
  if (a === null || a === undefined) {
    return 1
  }
  if (b === null || b === undefined) {
    return -1
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a < b ? -1 : 1
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return a === b ? 0 : a ? 1 : -1
  }
  const left = String(a)
  const right = String(b)
  return left < right ? -1 : left > right ? 1 : 0
}

export function compareDocs(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  sortField: string,
  direction: 'asc' | 'desc',
): number {
  const sign = direction === 'asc' ? 1 : -1
  const primary = compareValues(a[sortField], b[sortField])
  if (primary !== 0) {
    return primary * sign
  }
  return compareValues(a['id'], b['id']) * sign
}

export function matchesFilter(row: Record<string, unknown>, filter: WhereFilter): boolean {
  const actual = row[filter.field]
  switch (filter.op) {
    case '==':
      return actual === filter.value
    case '!=':
      return actual !== filter.value
    case '>=':
      return compareValues(actual, filter.value) >= 0
    case '<=':
      return compareValues(actual, filter.value) <= 0
    case '>':
      return compareValues(actual, filter.value) > 0
    case 'in':
      return Array.isArray(filter.value) && filter.value.includes(actual as never)
    default:
      return false
  }
}

export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200

export interface ListOptions {
  limit: number
  cursor: string | null
  sortField: string
  direction: 'asc' | 'desc'
  filters: WhereFilter[]
  includeDeleted: boolean
}

export interface ListPage {
  data: Array<Record<string, unknown>>
  next_cursor: string | null
}

/**
 * Every row of one table, `_id` order. Deliberately uncapped: a bounded scan turns "more rows than the
 * cap" into a short answer that looks complete, and for a money report a wrong total is worse than a
 * slow one. Reads that carry filters go through `rowsForFilters` instead, which asks the database for
 * an index range when `convex/schema.ts` declares one that can serve them.
 */
export async function scanAll(db: GenericDb, collection: string): Promise<AnyDoc[]> {
  const rows: AnyDoc[] = []
  for await (const row of db.query(collection) as AsyncIterable<AnyDoc>) {
    rows.push(row)
  }
  return rows
}

/**
 * The part of Convex's `IndexRangeBuilder` a pushed term uses
 * (docs.convex.dev/api/interfaces/server.IndexRangeBuilder): equality terms first, in index field order,
 * then at most one lower and one upper bound on the next field. `index_plan.ts` builds terms in exactly
 * that shape, and `convex-test` rejects anything else with the same error a deployment gives.
 */
interface IndexRangeBuilderLike {
  eq(field: string, value: unknown): IndexRangeBuilderLike
  gt(field: string, value: unknown): IndexRangeBuilderLike
  gte(field: string, value: unknown): IndexRangeBuilderLike
  lt(field: string, value: unknown): IndexRangeBuilderLike
  lte(field: string, value: unknown): IndexRangeBuilderLike
}

/**
 * The rows one read has to look at, in the order `scanAll` would have handed them back.
 *
 * `convex/lib/index_plan.ts` decides the source. When a declared index can carry part of the filter set
 * the database is asked for exactly that range, and the rows it returns are a superset of the rows the
 * filters keep: `plan.residual` lists what the range did not cover, and every caller in this file still
 * applies the whole filter set, so the answer is the one the full scan gave, only read cheaper. When no
 * index can serve the filters this *is* `scanAll`, on purpose and with a reason (`planRead` returns
 * `{kind:'scan', reason}`), rather than an accident.
 *
 * An index would answer in `(index fields, _creationTime, _id)` order. Callers of `listDocuments` sort
 * afterwards and so do not care, but `listAll` hands its row order straight to report code whose output
 * arrays follow it (`reports_ops.ts:dashboardKpis` cycles, `chambersReport` chambers, `wasteReport`
 * categories). Restoring the scan order here keeps every one of those arrays exactly where it was.
 */
export async function rowsForFilters(
  db: GenericDb,
  collection: string,
  filters: readonly WhereFilter[],
): Promise<AnyDoc[]> {
  const plan = planRead(collection, filters)
  if (plan.kind === 'scan') {
    return await scanAll(db, collection)
  }
  const query = db.query(collection).withIndex(plan.index, (q: IndexRangeBuilderLike) => {
    let range = q
    for (const term of plan.terms) {
      range = range[term.op](term.field, term.value)
    }
    return range
  })
  const rows: AnyDoc[] = []
  for await (const row of query as AsyncIterable<AnyDoc>) {
    rows.push(row)
  }
  return rows.sort((a, b) => {
    const left = a as Record<string, unknown>
    const right = b as Record<string, unknown>
    const byTime = Number(left['_creationTime']) - Number(right['_creationTime'])
    if (byTime !== 0) {
      return byTime
    }
    return String(left['_id']) < String(right['_id']) ? -1 : 1
  })
}

/**
 * Keyset list over one table. The read is complete and the ordering is stable; filtered lists stay
 * correct because the cursor is the last row of the page, not an offset.
 */
export async function listDocuments(
  db: GenericDb,
  collection: CollectionName,
  options: ListOptions,
): Promise<ListPage> {
  const rows = (await rowsForFilters(db, collection, options.filters)) as Array<
    Record<string, unknown>
  >
  const filtered = rows.filter((row) => {
    if (!options.includeDeleted && row['deleted_at'] !== null && row['deleted_at'] !== undefined) {
      return false
    }
    return options.filters.every((filter) => matchesFilter(row, filter))
  })
  filtered.sort((a, b) => compareDocs(a, b, options.sortField, options.direction))

  const cursor = decodeCursor(options.cursor)
  let startIndex = 0
  if (cursor !== null) {
    const index = filtered.findIndex(
      (row) =>
        row['id'] === cursor.i && compareValues(row[options.sortField], cursor.s) === 0,
    )
    if (index === -1) {
      // The cursor row may have been filtered out or deleted between pages; resume by
      // value, which keeps pagination monotonic instead of restarting from page one.
      startIndex = filtered.findIndex(
        (row) =>
          compareDocs(
            row,
            { id: cursor.i, [options.sortField]: cursor.s },
            options.sortField,
            options.direction,
          ) > 0,
      )
      if (startIndex === -1) {
        startIndex = filtered.length
      }
    } else {
      startIndex = index + 1
    }
  }

  const page = filtered.slice(startIndex, startIndex + options.limit)
  const hasMore = startIndex + options.limit < filtered.length
  const last = page[page.length - 1]
  return {
    data: page.map(withoutSystemFields),
    next_cursor:
      hasMore && last !== undefined
        ? encodeCursor(last[options.sortField], String(last['id']))
        : null,
  }
}

/** Sync is index-ordered so a device never re-scans the table; deleted rows included. */
export async function syncPage(
  db: GenericDb,
  collection: string,
  options: {
    since: string
    sinceField: 'updated_at' | 'created_at'
    cursor: string | null
    limit: number
  },
): Promise<ListPage> {
  const indexName = options.sinceField === 'updated_at' ? 'by_updated_at' : 'by_created_at'
  const cursor = decodeCursor(options.cursor)
  const lowerBound =
    cursor !== null && typeof cursor.s === 'string' ? cursor.s : options.since
  const extra = 64
  const rows = (await db
    .query(collection)
    .withIndex(indexName, (q: any) =>
      cursor === null
        ? q.gt(options.sinceField, options.since)
        : q.gte(options.sinceField, lowerBound),
    )
    .order('asc')
    .take(options.limit + extra)) as Array<Record<string, unknown>>

  let start = 0
  if (cursor !== null) {
    while (start < rows.length) {
      const row = rows[start] as Record<string, unknown>
      const value = row[options.sinceField]
      if (typeof value === 'string' && value > lowerBound) {
        break
      }
      if (typeof value === 'string' && value === lowerBound && String(row['id']) > cursor.i) {
        break
      }
      start++
    }
  }
  const slice = rows.slice(start, start + options.limit)
  const last = slice[slice.length - 1]
  const hasMore = start + options.limit < rows.length
  return {
    data: slice.map(withoutSystemFields),
    next_cursor:
      hasMore && last !== undefined
        ? encodeCursor(last[options.sinceField], String(last['id']))
        : null,
  }
}

export function parseLimit(raw: string | null, fallback = DEFAULT_LIMIT): number {
  if (raw === null) {
    return fallback
  }
  if (!/^\d+$/.test(raw)) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'limit' })
  }
  const limit = Number.parseInt(raw, 10)
  if (limit < 1 || limit > MAX_LIMIT) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'limit', max: MAX_LIMIT })
  }
  return limit
}

export function parseDirection(raw: string | null, fallback: 'asc' | 'desc'): 'asc' | 'desc' {
  if (raw === null) {
    return fallback
  }
  if (raw !== 'asc' && raw !== 'desc') {
    throw ApiError.make('VALIDATION_FAILED', { field: 'direction' })
  }
  return raw
}

export function coerceFilterValue(field: string, raw: string): unknown {
  const numeric = /^-?\d+$/.test(raw) ? Number(raw) : null
  if (
    numeric !== null &&
    (field.endsWith('_piastres') ||
      field.endsWith('_g') ||
      field.endsWith('_milli') ||
      field === 'rev')
  ) {
    return numeric
  }
  return raw
}

export function buildFilters(
  config: ResourceConfig,
  params: Record<string, string>,
): WhereFilter[] {
  const filters: WhereFilter[] = []
  for (const [param, spec] of Object.entries(config.filters)) {
    const raw = params[param]
    if (raw === undefined) {
      continue
    }
    filters.push({ field: spec.field, op: spec.op, value: coerceFilterValue(spec.field, raw) })
  }
  return filters
}
