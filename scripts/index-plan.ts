import type { Request } from 'express'
import type { ResourceConfig } from '../api/lib/crud'
import { ApiError } from '../api/lib/errors'
import { parseListQuery, type FilterSpec, type ParsedListQuery } from '../api/lib/pagination'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
  cycleReadConfig,
} from '../api/lib/resources'
import type { WhereClause } from '../src/test/backend/fake-firestore'

/**
 * Every composite index the API can ask Firestore for, derived from the code that asks.
 *
 * This is the enumeration `src/test/backend/p9/index-coverage.test.ts` runs against
 * `firestore.indexes.json`, lifted out of the test so `scripts/generate-indexes.ts` can emit the manifest
 * from the same source. The gate keeps the assertions; neither side may hold a private copy of the list,
 * because a manifest regenerated from a second transcription of the reads could go green while the reads
 * it was supposed to cover drift.
 *
 * The rules that make a read need a composite are Google's (see the doc comment on the gate): equality
 * fields, then sort fields, then range fields not already sorted on.
 */

/** The same seven groups `api/routes/master-data.ts:15-26` mounts, so nothing CRUD is left out. */
const CRUD_RESOURCES: readonly ResourceConfig[] = [
  ...MASTER_DATA_RESOURCES,
  cycleReadConfig,
  ...OPERATIONS_RESOURCES,
  ...INVENTORY_RESOURCES,
  ...FINANCE_RESOURCES,
  ...SALES_READ_RESOURCES,
  ...READ_ONLY_RESOURCES,
]

/**
 * The hand-written reads that bypass `parseListQuery`, each transcribed from the line that issues it —
 * the filters it passes, the field it sorts on, and the direction the call asks for.
 */
const DIRECT_READS: ReadonlyArray<{
  source: string
  collection: string
  wheres: WhereClause[]
  sort: string
  direction: 'asc' | 'desc'
}> = [
  { source: 'api/lib/guards.ts:111', collection: 'cycles', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'greenhouse_id', op: '==', value: '1' }, { field: 'status', op: '==', value: 'active' } ] },
  { source: 'api/routes/cycles.ts:416', collection: 'expenses', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' }, { field: 'status', op: 'in', value: ['draft', 'pending_approval'] } ] },
  { source: 'api/routes/cycles.ts:478', collection: 'cycles', direction: 'desc', sort: 'created_at', wheres: [
    { field: 'batch_id', op: '==', value: 'GH01-B2026-01' } ] },
  { source: 'api/lib/aggregate.ts:78', collection: 'invoices', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'status', op: '==', value: 'void' } ] },
  { source: 'api/lib/aggregate.ts:101', collection: 'production', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' } ] },
  { source: 'api/lib/aggregate.ts:111', collection: 'transactions', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' } ] },
  { source: 'api/lib/aggregate.ts:126', collection: 'inventory_movements', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' }, { field: 'type', op: 'in', value: ['issue', 'waste'] } ] },
  { source: 'api/lib/aggregate.ts:142', collection: 'labour_entries', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' } ] },
  { source: 'api/lib/aggregate.ts:147', collection: 'maintenance_logs', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' } ] },
  { source: 'api/lib/aggregate.ts:150', collection: 'expenses', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' }, { field: 'expense_type', op: '==', value: 'maintenance' },
    { field: 'status', op: '==', value: 'approved' } ] },
  { source: 'api/lib/aggregate.ts:161', collection: 'expenses', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' }, { field: 'expense_type', op: 'in', value: ['general', 'other'] },
    { field: 'status', op: '==', value: 'approved' } ] },
  { source: 'api/routes/sales.ts:67', collection: 'transactions', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'invoice_id', op: '==', value: '1' } ] },
  { source: 'api/routes/sales.ts:114', collection: 'transactions', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'customer_id', op: '==', value: '1' } ] },
  { source: 'api/routes/sales.ts:128', collection: 'payments', direction: 'asc', sort: 'occurred_at', wheres: [
    { field: 'party_type', op: '==', value: 'customer' }, { field: 'party_id', op: '==', value: '1' },
    { field: 'direction', op: '==', value: 'in' } ] },
  { source: 'api/routes/sales.ts:154', collection: 'payments', direction: 'asc', sort: 'occurred_at', wheres: [
    { field: 'invoice_id', op: '==', value: '1' } ] },
  { source: 'api/routes/sales.ts:203', collection: 'price_list_items', direction: 'desc', sort: 'valid_from', wheres: [
    { field: 'customer_id', op: '==', value: '1' }, { field: 'grade', op: '==', value: 'A' } ] },
  { source: 'api/routes/reports.ts:60', collection: 'utility_readings', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'chamber_id', op: '==', value: '1' } ] },
  { source: 'api/routes/reports.ts:79', collection: 'assets', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'chamber_id', op: '==', value: '1' }, { field: 'is_active', op: '==', value: true } ] },
  { source: 'api/routes/reports.ts:103', collection: 'employees', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'chamber_id', op: '==', value: '1' }, { field: 'is_active', op: '==', value: true } ] },
  { source: 'api/routes/reports.ts:109', collection: 'payroll_entries', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'employee_id', op: '==', value: '1' } ] },
  { source: 'api/routes/reports.ts:242', collection: 'expenses', direction: 'asc', sort: 'occurred_at', wheres: [
    { field: 'allocated_from', op: '==', value: 'farm_overhead' },
    { field: 'occurred_at', op: '>=', value: '2026-07-01T00:00:00.000Z' },
    { field: 'occurred_at', op: '<=', value: '2026-07-31T00:00:00.000Z' },
    { field: 'status', op: '==', value: 'approved' } ] },
  { source: 'api/routes/reports.ts:404', collection: 'greenhouses', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'code', op: '==', value: 'GH01' } ] },
  { source: 'api/routes/reports.ts:417', collection: 'cycles', direction: 'desc', sort: 'start_date', wheres: [
    { field: 'greenhouse_id', op: '==', value: '1' }, { field: 'status', op: '==', value: 'active' } ] },
  { source: 'api/routes/reports.ts:440', collection: 'cycles', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'greenhouse_id', op: '==', value: '1' } ] },
  { source: 'api/routes/reports.ts:449', collection: 'production', direction: 'asc', sort: 'created_at', wheres: [
    { field: 'cycle_id', op: '==', value: '4' } ] },
]

function filterSubsets(
  entries: ReadonlyArray<readonly [string, FilterSpec]>,
): Array<Array<readonly [string, FilterSpec]>> {
  const out: Array<Array<readonly [string, FilterSpec]>> = []
  for (let size = 1; size <= Math.min(3, entries.length); size += 1) {
    const pick = (start: number, chosen: ReadonlyArray<readonly [string, FilterSpec]>): void => {
      if (chosen.length === size) {
        out.push([...chosen])
        return
      }
      for (let i = start; i < entries.length; i += 1) {
        const entry = entries[i]
        if (entry !== undefined) {
          pick(i + 1, [...chosen, entry])
        }
      }
    }
    pick(0, [])
  }
  return out
}

/** One query the API can put on the wire, in the shape `requiredIndexShape` reads. */
export interface ReadShape {
  /** Where it comes from: a route's query string, or the `file:line` of a hand-written read. */
  source: string
  collection: string
  wheres: WhereClause[]
  sort: string
  direction: 'asc' | 'desc'
}

export interface ReadSurface {
  reads: ReadShape[]
  /**
   * Filters a client can name but can never reach a query with, because the list builder reads the same
   * parameter as one of its own controls.
   */
  blocked: string[]
}

/**
 * The CRUD surface walked through the real `parseListQuery`, plus the reads that bypass it.
 *
 * Every filter combination up to three deep (the deepest the UI builds) against every sortable field, in
 * both sort directions, because `?direction=asc|desc` is a documented query parameter.
 */
export function enumerateReads(): ReadSurface {
  const reads: ReadShape[] = []
  const blocked: string[] = []

  for (const config of CRUD_RESOURCES) {
    const defaultSort = config.sortField ?? 'created_at'
    const sortVariants = [...new Set([defaultSort, ...(config.sortable ?? [])])]
    for (const subset of filterSubsets(Object.entries(config.filters))) {
      for (const sort of sortVariants) {
        const query: Record<string, string> = { limit: '50' }
        for (const [param, spec] of subset) {
          query[param] = spec.op === 'in' ? 'x,y' : 'x'
        }
        if (sort !== defaultSort) {
          query['sort'] = sort
        }
        // The route's own builder produces the filter list and the effective sort, so the shape below is
        // the one a client can actually put on the wire. A filter param whose name is one of the
        // builder's own controls never reaches the query at all: record that too.
        const params = Object.keys(query).filter((name) => name !== 'limit')
        const url = `GET /${config.segment}?${params.join('&=')}&=…`
        let parsed: ParsedListQuery
        try {
          parsed = parseListQuery({ query } as unknown as Request, {
            filters: config.filters,
            sortField: defaultSort,
            sortable: config.sortable,
            direction: config.direction,
          })
        } catch (err) {
          if (err instanceof ApiError) {
            const swallowed = err.details?.['field']
            if (typeof swallowed === 'string' && swallowed in config.filters) {
              const line = `GET /${config.segment}?${swallowed}=… — the filter param "${swallowed}" is read as a ` +
                'pagination control (api/lib/pagination.ts:53), so the request is refused before any query runs'
              if (!blocked.includes(line)) {
                blocked.push(line)
              }
            }
          }
          continue
        }
        // `direction` is a documented query parameter, so both halves of it are reachable.
        for (const direction of ['desc', 'asc'] as const) {
          reads.push({
            source: url,
            collection: config.collection,
            wheres: parsed.filters,
            sort: parsed.sortField,
            direction,
          })
        }
      }
    }
  }

  for (const read of DIRECT_READS) {
    reads.push({
      source: read.source,
      collection: read.collection,
      wheres: read.wheres,
      sort: read.sort,
      direction: read.direction,
    })
  }

  return { reads, blocked }
}
