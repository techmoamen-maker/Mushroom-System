import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Request } from 'express'
import type { ResourceConfig } from '../../../../api/lib/crud'
import { ApiError } from '../../../../api/lib/errors'
import { parseListQuery, type FilterSpec, type ParsedListQuery } from '../../../../api/lib/pagination'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
  cycleReadConfig,
} from '../../../../api/lib/resources'
import type { DeclaredIndex, RequiredIndexShape, WhereClause } from '../fake-firestore'
import { indexCovers, indexesFromManifest, requiredIndexShape, serveMode } from '../fake-firestore'

/**
 * Which reads the deployed index manifest cannot serve.
 *
 * `firestore.indexes.json` is the list of composite indexes a deployed farm actually has, and a query
 * whose equality filters sit beside a sort on another field needs one of them (Firebase, index-overview:
 * an index is "Fields used in equality filters / Fields used in sort orders / Fields used in range and
 * inequality filters (that are not already included in sort orders)"). Two shapes need no composite
 * carrying everything: an equality-only query, and a multi-equality query with an orderBy, which
 * Firestore serves by merging one index per equality. Two things bite here.
 *
 * 1. Every list read pages by `created_at` — `api/lib/crud.ts:245` defaults the sort there and `listAll`
 *    forces it at `api/lib/aggregate.ts:27` — while the manifest indexes the business date fields
 *    instead (`occurred_at`, `harvest_date`, `start_date`, `work_date`, `performed_at`).
 * 2. The manifest declares its date sorts `DESCENDING`, and a descending index does not serve an
 *    ascending sort ("Descending … supports … sorting results in descending order based on this field
 *    value"). `listAll` reads ascending (`api/lib/aggregate.ts:33`), and `parseListQuery` lets every list
 *    ask for `?direction=asc`.
 *
 * This file enumerates every read shape the API can be handed — the CRUD surface through the real
 * `parseListQuery`, plus the hand-written reads that bypass it, each transcribed from its call site — and
 * fails while any of them needs an index nobody declared, or one declared in the other direction. The
 * limit that remains: `__name__` follows the last sorted field by default, so a read that carries a range
 * field in that last position needs an explicit `__name__` index which nothing here declares. That case is
 * not modelled, so the list stays a lower bound.
 */

const MANIFEST = JSON.parse(
  readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
) as {
  indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string; order?: string }> }>
}

const DECLARED = indexesFromManifest(MANIFEST)

/** The same declarations with the direction forgotten, which separates "no such index" from "wrong way". */
const DECLARED_EITHER_WAY: Record<string, DeclaredIndex[]> = Object.fromEntries(
  Object.entries(DECLARED).map(([collection, indexes]) => [
    collection,
    indexes.map((index) => index.map((entry) => (typeof entry === 'string' ? entry : entry.field))),
  ]),
)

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

type Kind = 'none' | 'wrong-direction' | 'merged-with-range'

interface Gap {
  collection: string
  need: RequiredIndexShape
  direction: 'asc' | 'desc'
  sources: string[]
  /**
   * `none`: no declaration carries these fields. `wrong-direction`: the fields are declared, but only in
   * the other sort direction. `merged-with-range`: only an undocumented merge can serve it.
   */
  kind: Kind
}

function gapOf(
  collection: string,
  wheres: WhereClause[],
  sort: string,
  direction: 'asc' | 'desc',
): Gap | null {
  const need = requiredIndexShape({ wheres, orders: [{ field: sort, descending: direction === 'desc' }] })
  if (need === null) {
    return null
  }
  const mode = serveMode(DECLARED[collection] ?? [], need)
  if (mode === 'direct' || mode === 'merged') {
    return null
  }
  const fieldsAreDeclaredSomewhere =
    serveMode(DECLARED_EITHER_WAY[collection] ?? [], need) !== 'none'
  return {
    collection,
    need,
    direction,
    sources: [],
    kind:
      mode === 'merged-with-range'
        ? 'merged-with-range'
        : fieldsAreDeclaredSomewhere
          ? 'wrong-direction'
          : 'none',
  }
}

/** The `none` gaps are direction-independent, so they collapse to one line per index shape. */
function keyOf(gap: Gap): string {
  const fields = `[${gap.need.fields.join(', ')}]`
  return gap.kind === 'none'
    ? `${gap.collection}: ${fields}`
    : `${gap.collection}: ${fields} ${gap.direction}`
}

/**
 * Would declaring the index `larger` needs also serve `smaller`? Then `smaller` is a second line for the
 * same work item and the report drops it. This is Firestore's own covering rule, not a subset test:
 * `[greenhouse_id, status, created_at]` does NOT serve `where(greenhouse_id) orderBy(created_at)`,
 * because the sorted field has to sit right after the query's own equality fields.
 */
function subsumes(smaller: Gap, larger: Gap): boolean {
  return (
    smaller.collection === larger.collection &&
    smaller.kind === larger.kind &&
    (smaller.kind === 'none' || smaller.direction === larger.direction) &&
    indexCovers(larger.need.fields, smaller.need)
  )
}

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

/**
 * The reads that hinge on merging one index per equality while ALSO carrying a range clause.
 *
 * Firestore states the merge for "queries with multiple equality (==) clauses and, optionally, an orderBy
 * clause" and never extends it to a range, so these are not claimed failures. They are pinned: a new one
 * has to be looked at and named here rather than quietly joining the green.
 */
const UNVERIFIED_MERGES: readonly string[] = [
  'audit_log: [collection, actor_user_id, at] desc',
  'expenses: [cycle_id, expense_type, occurred_at] desc',
  'expenses: [cycle_id, status, occurred_at] desc',
  'expenses: [status, expense_type, occurred_at] desc',
]

describe('index coverage of every read the API can serve', () => {
  it('lists the composite indexes the deployed manifest is missing', () => {
    const found = new Map<string, Gap>()
    const blocked = new Set<string>()
    const record = (gap: Gap | null, source: string): void => {
      if (gap === null) {
        return
      }
      const key = keyOf(gap)
      const existing = found.get(key)
      if (existing === undefined) {
        found.set(key, { ...gap, sources: [source] })
      } else if (!existing.sources.includes(source)) {
        existing.sources.push(source)
      }
    }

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
                blocked.add(
                  `GET /${config.segment}?${swallowed}=… — the filter param "${swallowed}" is read as a ` +
                    'pagination control (api/lib/pagination.ts:53), so the request is refused before any query runs',
                )
              }
            }
            continue
          }
          // `direction` is a documented query parameter, so both halves of it are reachable.
          for (const direction of ['desc', 'asc'] as const) {
            record(gapOf(config.collection, parsed.filters, parsed.sortField, direction), url)
          }
        }
      }
    }
    for (const read of DIRECT_READS) {
      record(gapOf(read.collection, read.wheres, read.sort, read.direction), read.source)
    }

    const all = [...found.values()]
    const minimal = all.filter(
      (gap) => !all.some((other) => other !== gap && subsumes(other, gap)),
    )
    const withSources = (gap: Gap): string =>
      `${keyOf(gap)}  ← ${gap.sources.slice(0, 3).join(', ')}` +
      `${gap.sources.length > 3 ? ` (+${gap.sources.length - 3} more)` : ''}`
    const byKind = (kind: Kind): Gap[] => minimal.filter((gap) => gap.kind === kind)

    const findings = [
      ...byKind('none').map((gap) => `undeclared index: ${withSources(gap)}`),
      ...byKind('wrong-direction').map(
        (gap) => `index declared, but only for the other sort direction (this read sorts ${gap.direction}): ${withSources(gap)}`,
      ),
      ...[...blocked].map((line) => `unreachable filter: ${line}`),
    ]
    const tally = [
      ['undeclared index', byKind('none').length],
      ['wrong sort direction', byKind('wrong-direction').length],
      ['unreachable filter', blocked.size],
    ]
      .map(([label, count]) => `${count} ${label}`)
      .join(', ')
    // The merge bucket rides along in the message: it is not a claimed failure, but a fix for the list
    // above should be reviewed with it, since both are about which indexes to declare.
    const merges = byKind('merged-with-range')
    const context = merges.length === 0 ? '' : `\n\nalso served only by an undocumented merge:\n${merges.map(withSources).join('\n')}`
    expect(findings, `${tally}\n\n${findings.join('\n')}${context}`).toEqual([])

    const mergeKeys = byKind('merged-with-range').map(keyOf).sort()
    expect(
      mergeKeys,
      'reads that would need index merging on top of a range clause — Firestore documents the merge for ' +
        `equality clauses plus an orderBy and never extends it to a range, so these need a console check:\n${byKind(
          'merged-with-range',
        )
          .map(withSources)
          .join('\n')}`,
    ).toEqual(UNVERIFIED_MERGES)
  })
})
