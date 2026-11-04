import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { compareValues, type Value } from 'convex/values'
import schema from '../../../../convex/schema'
import {
  decodeCursor,
  listDocuments,
  matchesFilter,
  scanAll,
  type GenericDb,
  type ListOptions,
  type WhereFilter,
} from '../../../../convex/lib/db'
import { listAll, cycleAggregates } from '../../../../convex/lib/aggregate'
import { planRead, scanReason } from '../../../../convex/lib/index_plan'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
  configBySegment,
} from '../../../../convex/lib/resources'
import type { CollectionName } from '../../../../src/lib/data/schema'
import {
  data,
  describeResult,
  startConvexFarm,
  maintenanceExpense,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * Indexed reads must answer exactly what the full-table scan answered.
 *
 * Every list and report read in `convex/` went through `lib/db.ts:scanAll`, which walks the whole table
 * and then filters/sorts/pages in memory, while `convex/schema.ts` declares 106 indexes that almost
 * nothing uses. Converting those reads is only safe if a converted read is provably indistinguishable
 * from the scan it replaced — same rows, same order, same `next_cursor`, same `includeDeleted` answer,
 * same piastres.
 *
 * This file proves that with one variable: the same `GenericDb` double, seeded with the same rows,
 * either honoring the index range the code asks for (`honorIndexRange: true`, what a real Convex
 * deployment does) or ignoring it and handing back the whole table (`false`, what `scanAll` did). Both
 * run the same production read function. Any difference in the result is a behaviour change.
 *
 * The double is not permissive on purpose:
 * - `withIndex('<name>')` for a name `convex/schema.ts` does not declare on that table **throws**, the
 *   way `convex-test` and a real deployment do. A conversion that invents an index goes red here, not
 *   in production.
 * - The index-range grammar (equality prefix in index field order, then one lower and one upper bound on
 *   the next field) is validated the way `convex-test` validates it, so an illegal range throws too.
 * - `documentsRead` counts every row the database handed to the function. That is the metric the
 *   conversion is for: on Convex, documents read is what costs, what is limited, and what scales.
 */

// ---------------------------------------------------------------------------------------------
// The double
// ---------------------------------------------------------------------------------------------

type Row = Record<string, unknown> & {
  _id: string
  _creationTime: number
  id: string
}

interface RangeTerm {
  kind: 'eq' | 'gt' | 'gte' | 'lt' | 'lte'
  field: string
  value: unknown
}

interface DeclaredIndex {
  name: string
  fields: string[]
}

/**
 * The slice of `convex/schema.ts` this probe reads is not public API — the schema object keeps its
 * indexes and field validators internally — so the shape is named here rather than passed around as a
 * loose type. `convex/lib/index_plan.ts` reads the same object; if Convex ever changes it, both break
 * loudly (the first by throwing on an undeclared index, the second by planning nothing).
 */
interface SchemaIndex {
  indexDescriptor: string
  fields: string[]
}

interface SchemaTable {
  indexes: SchemaIndex[]
  validator?: { fields?: Record<string, unknown> }
}

function tableDefinition(table: string): SchemaTable | undefined {
  const tables = (schema as unknown as { tables: Record<string, SchemaTable> }).tables
  return tables[table]
}

/** The indexes `convex/schema.ts` actually declares for a table, read off the live schema object. */
function declaredIndexes(table: string): DeclaredIndex[] {
  const definition = tableDefinition(table)
  if (definition === undefined) {
    throw new Error(`table "${table}" is not declared in convex/schema.ts`)
  }
  return definition.indexes.map((index) => ({
    name: index.indexDescriptor,
    fields: [...index.fields],
  }))
}

/** The value kinds an index field can hold, in the type Convex's own ordering function takes. */
function asIndexValue(value: unknown): Value {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (value === null || value === undefined) {
    return null
  }
  throw new Error(`the fixture put a non-index value (${typeof value}) in an indexed field`)
}

/** The range-builder grammar `withIndex` accepts, as `convex-test` and a deployment enforce it. */
interface RangeBuilder {
  eq(field: string, value: unknown): RangeBuilder
  gt(field: string, value: unknown): RangeBuilder
  gte(field: string, value: unknown): RangeBuilder
  lt(field: string, value: unknown): RangeBuilder
  lte(field: string, value: unknown): RangeBuilder
}

class ProbeQuery {
  private index: DeclaredIndex | null = null
  private range: RangeTerm[] = []
  private direction: 'asc' | 'desc' = 'asc'

  constructor(
    private readonly db: ProbeDb,
    private readonly table: string,
  ) {}

  withIndex(name: string, build: (q: RangeBuilder) => RangeBuilder): this {
    const index = declaredIndexes(this.table).find((candidate) => candidate.name === name)
    if (index === undefined) {
      throw new Error(
        `Cannot use index "${name}" for table "${this.table}" because it is not declared in the schema.`,
      )
    }
    this.index = index
    const terms: RangeTerm[] = []
    let nextField = 0
    let state: 'eq' | 'gt' | 'lt' | 'done' = 'eq'
    const termFor = (kind: RangeTerm['kind']) => (field: string, value: unknown) => {
      const expected = index.fields[nextField]
      if (kind === 'eq') {
        if (field !== expected) {
          throw new Error(
            `Incorrect field used in \`withIndex\`, expected "${expected}", got "${field}"`,
          )
        }
        if (state !== 'eq') {
          throw new Error(`Incorrect operator used in \`withIndex\`: \`.eq()\` after a bound`)
        }
        nextField += 1
      } else if (kind === 'gt' || kind === 'gte') {
        if (state === 'lt' || state === 'done') {
          throw new Error(`Incorrect operator used in \`withIndex\`: \`.${kind}()\` after \`.lt()\``)
        }
        if (field !== expected && field !== index.fields[nextField - 1]) {
          throw new Error(
            `Incorrect field used in \`withIndex\`, expected "${expected}", got "${field}"`,
          )
        }
        state = 'gt'
      } else {
        if (state === 'lt') {
          throw new Error(`Incorrect operator used in \`withIndex\`: two upper bounds`)
        }
        if (field !== expected && field !== index.fields[nextField - 1]) {
          throw new Error(
            `Incorrect field used in \`withIndex\`, expected "${expected}", got "${field}"`,
          )
        }
        state = 'lt'
      }
      terms.push({ kind, field, value })
      return builder
    }
    const builder: RangeBuilder = {
      eq: termFor('eq'),
      gt: termFor('gt'),
      gte: termFor('gte'),
      lt: termFor('lt'),
      lte: termFor('lte'),
    }
    build(builder)
    this.range = terms
    return this
  }

  order(direction: 'asc' | 'desc'): this {
    this.direction = direction
    return this
  }

  /** Does this row fall inside one pushed range term? `compareValues` is Convex's own value ordering. */
  private matchesTerm(row: Row, term: RangeTerm): boolean {
    const order = compareValues(asIndexValue(row[term.field]), asIndexValue(term.value))
    switch (term.kind) {
      case 'eq':
        return order === 0
      case 'gt':
        return order > 0
      case 'gte':
        return order >= 0
      case 'lt':
        return order < 0
      case 'lte':
        return order <= 0
    }
  }

  /** Rows the database hands to the function, in the order a real Convex would yield them. */
  private selected(): Row[] {
    const all = this.db.rowsFor(this.table)
    if (this.index === null || !this.db.honorsIndexRange) {
      // A full table scan: `_id`/creation-time order, every row of the table.
      return [...all].sort((a, b) => a._creationTime - b._creationTime)
    }
    const fields = this.index.fields
    const matched = all.filter((row) => this.range.every((term) => this.matchesTerm(row, term)))
    const multiplier = this.direction === 'asc' ? 1 : -1
    return matched.sort((a, b) => {
      for (const field of [...fields, '_creationTime', '_id']) {
        const order = compareValues(asIndexValue(a[field]), asIndexValue(b[field]))
        if (order !== 0) {
          return order * multiplier
        }
      }
      return 0
    })
  }

  async collect(): Promise<Row[]> {
    return this.take(this.selected().length)
  }

  async take(limit: number): Promise<Row[]> {
    const rows = this.selected().slice(0, limit)
    this.db.count(rows.length)
    return rows
  }

  async first(): Promise<Row | null> {
    const rows = await this.take(1)
    return rows[0] ?? null
  }

  [Symbol.asyncIterator](): AsyncIterator<Row> {
    const rows = this.selected()
    this.db.count(rows.length)
    let at = 0
    return {
      async next(): Promise<IteratorResult<Row>> {
        if (at >= rows.length) {
          return { done: true, value: undefined }
        }
        const row = rows[at] as Row
        at += 1
        return { done: false, value: row }
      },
    }
  }
}

class ProbeDb implements GenericDb {
  documentsRead = 0
  indexRequests: Array<{ table: string; index: string; terms: RangeTerm[] }> = []

  constructor(
    private readonly tables: Map<string, Row[]>,
    readonly honorsIndexRange: boolean,
  ) {}

  get [Symbol.toStringTag](): string {
    return 'ProbeDb'
  }

  rowsFor(table: string): Row[] {
    return this.tables.get(table) ?? []
  }

  count(n: number): void {
    this.documentsRead += n
  }

  query(table: string): ProbeQuery {
    const probe = this
    const query = new ProbeQuery(probe, table)
    const withIndex = query.withIndex.bind(query)
    query.withIndex = (name: string, build: (q: RangeBuilder) => RangeBuilder) => {
      probe.indexRequests.push({ table, index: name, terms: [] })
      return withIndex(name, build)
    }
    return query
  }

  async get(_table: string, _id: unknown): Promise<Row | null> {
    throw new Error('ProbeDb.get is not used by the reads under test')
  }

  async insert(): Promise<never> {
    throw new Error('ProbeDb is read-only')
  }

  async patch(): Promise<never> {
    throw new Error('ProbeDb is read-only')
  }

  async delete(): Promise<never> {
    throw new Error('ProbeDb is read-only')
  }
}

// ---------------------------------------------------------------------------------------------
// The fixture: 12 named cycle-4 expenses + 288 adversarial noise rows
// ---------------------------------------------------------------------------------------------

interface ExpenseSpec {
  id: string
  expense_type: string
  status: string
  amount_piastres: number
  occurred_at: string
  deleted?: boolean
  allocated_from?: string
}

/**
 * Hand-built cost base for cycle 4. Every expectation below is derived from these rows by hand, not by
 * running the code:
 *  - approved `maintenance` for cycle 4, live: e01 = 120 000. (e03 is deleted, e02 is unapproved,
 *    e10 is rejected.)
 *  - approved `general`/`other`, live: e04 10 000 + e05 20 000 = 30 000. (e11 deleted, e12 is a draft.)
 *  - every live cycle-4 row: 120 000 + 50 000 + 10 000 + 20 000 + 999 000 + 888 000 + 777 000 +
 *    666 000 + 300 000 + 40 000 = 3 870 000 piastres over 10 rows.
 *  - including deleted: 12 rows, + 75 000 (e03) + 30 000 (e11) = 3 975 000.
 */
const CYCLE_4: ExpenseSpec[] = [
  { id: 'e01', expense_type: 'maintenance', status: 'approved', amount_piastres: 120000, occurred_at: '2026-07-02T09:00:00.000Z' },
  { id: 'e02', expense_type: 'maintenance', status: 'pending_approval', amount_piastres: 50000, occurred_at: '2026-07-03T09:00:00.000Z' },
  { id: 'e03', expense_type: 'maintenance', status: 'approved', amount_piastres: 75000, occurred_at: '2026-07-04T09:00:00.000Z', deleted: true },
  { id: 'e04', expense_type: 'general', status: 'approved', amount_piastres: 10000, occurred_at: '2026-07-05T09:00:00.000Z' },
  { id: 'e05', expense_type: 'other', status: 'approved', amount_piastres: 20000, occurred_at: '2026-07-06T09:00:00.000Z' },
  { id: 'e06', expense_type: 'materials', status: 'approved', amount_piastres: 999000, occurred_at: '2026-07-07T09:00:00.000Z' },
  { id: 'e07', expense_type: 'utilities', status: 'approved', amount_piastres: 888000, occurred_at: '2026-07-08T09:00:00.000Z' },
  { id: 'e08', expense_type: 'rent', status: 'approved', amount_piastres: 777000, occurred_at: '2026-07-09T09:00:00.000Z' },
  { id: 'e09', expense_type: 'labour', status: 'approved', amount_piastres: 666000, occurred_at: '2026-07-10T09:00:00.000Z' },
  { id: 'e10', expense_type: 'maintenance', status: 'rejected', amount_piastres: 300000, occurred_at: '2026-07-11T09:00:00.000Z' },
  { id: 'e11', expense_type: 'general', status: 'approved', amount_piastres: 30000, occurred_at: '2026-07-12T09:00:00.000Z', deleted: true },
  { id: 'e12', expense_type: 'other', status: 'draft', amount_piastres: 40000, occurred_at: '2026-07-13T09:00:00.000Z' },
]

const NOISE_COUNT = 288
/** Two rows sharing `occurred_at` (e02/e02tie) pin the cursor tie-break on `id`. */
const TIE_ROW: ExpenseSpec = {
  id: 'e02tie',
  expense_type: 'maintenance',
  status: 'approved',
  amount_piastres: 1000,
  occurred_at: '2026-07-03T09:00:00.000Z',
}

function expenseRow(spec: ExpenseSpec, cycleId: string, seq: number): Row {
  return {
    _id: `row${String(seq).padStart(6, '0')}`,
    _creationTime: 1_700_000_000_000 + seq,
    id: spec.id,
    cycle_id: cycleId,
    expense_type: spec.expense_type,
    allocated_from: spec.allocated_from ?? 'direct',
    amount_piastres: spec.amount_piastres,
    occurred_at: spec.occurred_at,
    payment_method: 'cash',
    status: spec.status,
    petty_cash_id: null,
    supplier_id: null,
    approved_by: null,
    approved_at: null,
    note: null,
    receipt_url: null,
    created_at: spec.occurred_at,
    created_by: '1',
    updated_at: spec.occurred_at,
    updated_by: '1',
    rev: 1,
    deleted_at: spec.deleted === true ? '2026-07-20T00:00:00.000Z' : null,
  }
}

function buildTables(): Map<string, Row[]> {
  const rows: Row[] = []
  let seq = 0
  for (const spec of [...CYCLE_4, TIE_ROW]) {
    rows.push(expenseRow(spec, '4', seq++))
  }
  // Noise: same status/type mix, same window, different cycles. Every one of these carries
  // 5 000 000 piastres of approved maintenance, so a read that leaks another cycle into the
  // maintenance pool moves the total by millions and the test says so.
  for (let i = 0; i < NOISE_COUNT; i++) {
    rows.push(
      expenseRow(
        {
          id: `n${i}`,
          expense_type: i % 3 === 0 ? 'maintenance' : 'general',
          status: 'approved',
          amount_piastres: 5_000_000,
          occurred_at: `2026-07-${String((i % 27) + 1).padStart(2, '0')}T10:00:00.000Z`,
        },
        String(100 + (i % 7)),
        seq++,
      ),
    )
  }

  const sensor: Row[] = []
  let s = 0
  for (let i = 0; i < 40; i++) {
    sensor.push({
      _id: `sr${String(s).padStart(6, '0')}`,
      _creationTime: 1_700_000_200_000 + s++,
      id: `sr${s}`,
      chamber_id: '1',
      cycle_id: '4',
      metric: 'air_temp',
      depth_cm: null,
      value_milli: 25000,
      unit: 'C',
      source: 'device',
      is_manual_override: false,
      device_id: null,
      recorded_at: `2026-07-${String((s % 27) + 1).padStart(2, '0')}T11:00:00.000Z`,
      received_at: '2026-07-01T11:00:00.000Z',
      quality: 'ok',
      ingest_batch_id: 'b1',
      created_at: '2026-07-01T11:00:00.000Z',
      created_by: null,
    })
  }
  for (let i = 0; i < 260; i++) {
    sensor.push({
      ...(sensor[i % 40] as Row),
      _id: `sr${String(s).padStart(6, '0')}`,
      _creationTime: 1_700_000_200_000 + s++,
      id: `srx${i}`,
      chamber_id: String(50 + (i % 4)),
      metric: i % 2 === 0 ? 'humidity' : 'co2',
    })
  }

  const cycles: Row[] = []
  const cycleSpecs = [
    { id: '4', greenhouse_id: '1', status: 'active', start_date: '2026-07-18' },
    { id: '5', greenhouse_id: '1', status: 'closed', start_date: '2026-06-01' },
    { id: '6', greenhouse_id: '2', status: 'active', start_date: '2026-07-01' },
  ]
  cycleSpecs.forEach((spec, i) => {
    cycles.push({
      _id: `cy${i}`,
      _creationTime: 1_700_000_100_000 + i,
      ...spec,
      batch_id: null,
      cycle_number: spec.id,
      variety_id: '1',
      setup_mode: 'new',
      current_phase: 'harvesting',
      phase_start_date: null,
      active_flush: null,
      compost_supplier_id: null,
      compost_qty_g: null,
      compost_dry_weight_g: null,
      compost_type: null,
      lot_number: null,
      spawn_qty_g: null,
      casing_qty_g: null,
      initial_investment_piastres: null,
      closed_at: null,
      closed_by: null,
      close_note: null,
      amended_after_close: false,
      created_at: '2026-07-18T00:00:00.000Z',
      created_by: '1',
      updated_at: '2026-07-18T00:00:00.000Z',
      updated_by: '1',
      rev: 1,
      deleted_at: null,
    })
  })
  for (let i = 0; i < 200; i++) {
    cycles.push({
      ...(cycles[0] as Row),
      _id: `cy${100 + i}`,
      _creationTime: 1_700_000_101_000 + i,
      id: `c-noise-${i}`,
      greenhouse_id: String(70 + (i % 3)),
      status: 'active',
    })
  }

  const invoices: Row[] = []
  ;[
    { id: 'inv-void', status: 'void', deleted: false },
    { id: 'inv-issued', status: 'issued', deleted: false },
    { id: 'inv-void-deleted', status: 'void', deleted: true },
  ].forEach((spec, i) => {
    invoices.push({
      _id: `in${i}`,
      _creationTime: 1_700_000_300_000 + i,
      id: spec.id,
      invoice_no: null,
      customer_id: '1',
      issued_at: '2026-07-05T00:00:00.000Z',
      due_date: '2026-08-05T00:00:00.000Z',
      payment_terms_days: 30,
      status: spec.status,
      dispatch_note_no: null,
      notes: null,
      created_at: '2026-07-05T00:00:00.000Z',
      created_by: '1',
      updated_at: '2026-07-05T00:00:00.000Z',
      updated_by: '1',
      rev: 1,
      deleted_at: spec.deleted ? '2026-07-06T00:00:00.000Z' : null,
    })
  })
  for (let i = 0; i < 150; i++) {
    invoices.push({
      ...(invoices[1] as Row),
      _id: `in${100 + i}`,
      _creationTime: 1_700_000_301_000 + i,
      id: `inv-noise-${i}`,
      status: 'issued',
    })
  }

  const transactions: Row[] = []
  for (let i = 0; i < 300; i++) {
    transactions.push({
      _id: `tx${i}`,
      _creationTime: 1_700_000_400_000 + i,
      id: `tx${i}`,
      invoice_id: i % 10 === 0 ? 'inv-void' : 'inv-issued',
      customer_id: '1',
      cycle_id: i % 3 === 0 ? '4' : String(100 + (i % 5)),
      grade: 'A',
      qty_milli: 1000,
      unit_price_piastres: 100000,
      is_return: false,
      return_reason: null,
      waste_category: null,
      created_at: `2026-07-${String((i % 27) + 1).padStart(2, '0')}T12:00:00.000Z`,
      created_by: '1',
      updated_at: '2026-07-01T12:00:00.000Z',
      updated_by: '1',
      rev: 1,
      deleted_at: null,
    })
  }

  const greenhouses: Row[] = []
  for (let i = 0; i < 60; i++) {
    greenhouses.push({
      _id: `gh${i}`,
      _creationTime: 1_700_000_500_000 + i,
      id: String(i),
      code: i === 0 ? 'A' : `C${i}`,
      name: `صوبة ${i}`,
      total_area_cm2: null,
      shelf_area_cm2: 10000,
      shelf_count: null,
      capacity_qty: null,
      capacity_unit: null,
      rent_amount_piastres: 100000,
      rent_period: 'monthly',
      is_owned: true,
      insulation_efficiency_bp: null,
      status_override: i === 0 ? 'idle' : null,
      created_at: `2026-01-0${(i % 9) + 1}T00:00:00.000Z`,
      created_by: '1',
      updated_at: '2026-01-01T00:00:00.000Z',
      updated_by: '1',
      rev: 1,
      deleted_at: null,
    })
  }

  // `waste_logs.cycle_id` is NULLABLE, which is the one place an index and `compareValues` disagree:
  // an index sorts null *first*, `lib/db.ts:compareValues` sorts it *last*. A range bound pushed onto
  // this field would therefore drop the null rows the scan keeps. These rows pin that the fence holds.
  const waste: Row[] = []
  const wasteSpecs: Array<{ id: string; cycle_id: string | null }> = [
    { id: 'w1', cycle_id: '4' },
    { id: 'w2', cycle_id: '4' },
    { id: 'w3', cycle_id: '4' },
    { id: 'w4', cycle_id: '5' },
    { id: 'w5', cycle_id: '5' },
    { id: 'w6', cycle_id: null },
    { id: 'w7', cycle_id: null },
    { id: 'w8', cycle_id: null },
  ]
  wasteSpecs.forEach((spec, i) => {
    waste.push({
      _id: `wl${i}`,
      _creationTime: 1_700_000_600_000 + i,
      id: spec.id,
      cycle_id: spec.cycle_id,
      chamber_id: '1',
      category: 'mold',
      qty_g: 1000 + i,
      occurred_at: `2026-07-${String(i + 1).padStart(2, '0')}T09:00:00.000Z`,
      source: 'harvest',
      note: null,
      created_at: '2026-07-01T09:00:00.000Z',
      created_by: '1',
      updated_at: '2026-07-01T09:00:00.000Z',
      updated_by: '1',
      rev: 1,
      deleted_at: null,
    })
  })

  return new Map<string, Row[]>([
    ['expenses', rows],
    ['sensor_readings', sensor],
    ['cycles', cycles],
    ['invoices', invoices],
    ['transactions', transactions],
    ['greenhouses', greenhouses],
    ['waste_logs', waste],
  ])
}

/** A router list page, as section 5 reads it off the real backend. */
interface PageBody {
  data: Array<Record<string, unknown>>
  next_cursor: string | null
}

function idsOf(page: { data: Array<Record<string, unknown>> }): string[] {
  return page.data.map((row) => String(row['id']))
}

/** `listAll` hands back bare rows, not a page. */
function rowIds(rows: Array<Record<string, unknown>>): string[] {
  return rows.map((row) => String(row['id']))
}

function sumPiastres(rows: Array<Record<string, unknown>>): number {
  return rows.reduce(
    (sum, row) => sum + (typeof row['amount_piastres'] === 'number' ? row['amount_piastres'] : 0),
    0,
  )
}

const TABLES = buildTables()

function options(overrides: Partial<ListOptions>): ListOptions {
  return {
    limit: 50,
    cursor: null,
    sortField: 'occurred_at',
    direction: 'asc',
    filters: [],
    includeDeleted: false,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------------------------
// 1. Equivalence: index-narrowed read vs the scan it replaces
// ---------------------------------------------------------------------------------------------

describe('an indexed list read answers exactly what the scan answered', () => {
  let scanDb: ProbeDb
  let indexDb: ProbeDb

  beforeAll(() => {
    scanDb = new ProbeDb(TABLES, false)
    indexDb = new ProbeDb(TABLES, true)
  })

  const cases: Array<{ name: string; collection: CollectionName; opts: Partial<ListOptions> }> = [
    {
      name: 'unfiltered, ascending, one page',
      collection: 'expenses',
      opts: { limit: 5, sortField: 'occurred_at', direction: 'asc' },
    },
    {
      name: 'filtered by cycle, descending, paged',
      collection: 'expenses',
      opts: {
        limit: 4,
        sortField: 'occurred_at',
        direction: 'desc',
        filters: [{ field: 'cycle_id', op: '==', value: '4' }],
      },
    },
    {
      name: 'equality + status filter, the close-cycle guard',
      collection: 'expenses',
      opts: {
        limit: 50,
        filters: [
          { field: 'cycle_id', op: '==', value: '4' },
          { field: 'status', op: 'in', value: ['draft', 'pending_approval'] },
        ],
      },
    },
    {
      name: 'deleted rows included',
      collection: 'expenses',
      opts: {
        limit: 50,
        includeDeleted: true,
        filters: [{ field: 'cycle_id', op: '==', value: '4' }],
      },
    },
    {
      name: 'two equality filters + a date range',
      collection: 'sensor_readings',
      opts: {
        limit: 50,
        sortField: 'recorded_at',
        filters: [
          { field: 'chamber_id', op: '==', value: '1' },
          { field: 'metric', op: '==', value: 'air_temp' },
          { field: 'recorded_at', op: '>=', value: '2026-07-10T00:00:00.000Z' },
          { field: 'recorded_at', op: '<=', value: '2026-07-20T23:59:59.999Z' },
        ],
      },
    },
    {
      name: 'greenhouse + status, the active-cycle lookup',
      collection: 'cycles',
      opts: {
        limit: 50,
        sortField: 'start_date',
        filters: [
          { field: 'greenhouse_id', op: '==', value: '1' },
          { field: 'status', op: '==', value: 'active' },
        ],
      },
    },
    {
      name: 'no index declares this field, so it stays a scan',
      collection: 'greenhouses',
      opts: {
        limit: 50,
        sortField: 'created_at',
        filters: [{ field: 'code', op: '==', value: 'A' }],
      },
    },
    {
      name: 'sort field is not the filtered field',
      collection: 'expenses',
      opts: {
        limit: 3,
        sortField: 'id',
        direction: 'desc',
        filters: [{ field: 'cycle_id', op: '==', value: '4' }],
      },
    },
  ]

  for (const testCase of cases) {
    it(`answers identically: ${testCase.name}`, async () => {
      const viaScan = await listDocuments(scanDb, testCase.collection, options(testCase.opts))
      const viaIndex = await listDocuments(indexDb, testCase.collection, options(testCase.opts))
      expect(viaIndex).toEqual(viaScan)
    })
  }

  it('walks every page of a filtered list and lands on the same rows in the same order', async () => {
    const walk = async (db: ProbeDb): Promise<{ ids: string[]; cursors: Array<string | null> }> => {
      const ids: string[] = []
      const cursors: Array<string | null> = []
      let cursor: string | null = null
      for (let page = 0; page < 20; page++) {
        const result = await listDocuments(
          db,
          'expenses',
          options({
            limit: 3,
            cursor,
            sortField: 'occurred_at',
            direction: 'asc',
            filters: [{ field: 'cycle_id', op: '==', value: '4' }],
          }),
        )
        ids.push(...idsOf(result))
        cursors.push(result.next_cursor)
        if (result.next_cursor === null) {
          break
        }
        cursor = result.next_cursor
      }
      return { ids, cursors }
    }

    const scanned = await walk(scanDb)
    const indexed = await walk(indexDb)

    // Hand-written from CYCLE_4 + TIE_ROW: 13 rows for cycle 4, 2 of them deleted (e03, e11), so the
    // live set in ascending occurred_at order is 11 ids.
    expect(scanned.ids).toEqual([
      'e01',
      'e02',
      'e02tie',
      'e04',
      'e05',
      'e06',
      'e07',
      'e08',
      'e09',
      'e10',
      'e12',
    ])
    expect(indexed).toEqual(scanned)
    // The cursor of the last page is null, and no page is empty before it.
    expect(scanned.cursors[scanned.cursors.length - 1]).toBeNull()
    expect(scanned.cursors.slice(0, -1).every((c) => c !== null)).toBe(true)
  })

  it('keeps the keyset cursor encoding: the last row of the page, sort value + id', async () => {
    const result = await listDocuments(
      indexDb,
      'expenses',
      options({
        limit: 2,
        sortField: 'occurred_at',
        direction: 'asc',
        filters: [{ field: 'cycle_id', op: '==', value: '4' }],
      }),
    )
    expect(idsOf(result)).toEqual(['e01', 'e02'])
    expect(result.next_cursor).not.toBeNull()
    expect(decodeCursor(result.next_cursor)).toEqual({
      s: '2026-07-03T09:00:00.000Z',
      i: 'e02',
    })
  })

  it('resumes correctly when the cursor row was deleted between pages', async () => {
    const first = await listDocuments(
      indexDb,
      'expenses',
      options({
        limit: 2,
        sortField: 'occurred_at',
        filters: [{ field: 'cycle_id', op: '==', value: '4' }],
      }),
    )
    // e03 is deleted and never appears, so the third page must not restart at e01.
    const second = await listDocuments(
      indexDb,
      'expenses',
      options({
        limit: 3,
        cursor: first.next_cursor,
        sortField: 'occurred_at',
        filters: [{ field: 'cycle_id', op: '==', value: '4' }],
      }),
    )
    expect(idsOf(second)).toEqual(['e02tie', 'e04', 'e05'])
  })
})

describe('an indexed aggregate read returns the same money as the scan', () => {
  const moneyCases: Array<{ name: string; collection: string; filters: WhereFilter[] }> = [
    {
      name: 'approved maintenance of cycle 4',
      collection: 'expenses',
      filters: [
        { field: 'cycle_id', op: '==', value: '4' },
        { field: 'expense_type', op: '==', value: 'maintenance' },
        { field: 'status', op: '==', value: 'approved' },
      ],
    },
    {
      name: 'approved general + other of cycle 4',
      collection: 'expenses',
      filters: [
        { field: 'cycle_id', op: '==', value: '4' },
        { field: 'expense_type', op: 'in', value: ['general', 'other'] },
        { field: 'status', op: '==', value: 'approved' },
      ],
    },
    {
      name: 'every live expense of cycle 4',
      collection: 'expenses',
      filters: [{ field: 'cycle_id', op: '==', value: '4' }],
    },
    {
      name: 'transactions of cycle 4',
      collection: 'transactions',
      filters: [{ field: 'cycle_id', op: '==', value: '4' }],
    },
    {
      name: 'void invoices',
      collection: 'invoices',
      filters: [{ field: 'status', op: '==', value: 'void' }],
    },
    {
      name: 'all greenhouses (no filter at all)',
      collection: 'greenhouses',
      filters: [],
    },
  ]

  for (const testCase of moneyCases) {
    it(`matches row set, order and total: ${testCase.name}`, async () => {
      const scanDb = new ProbeDb(TABLES, false)
      const indexDb = new ProbeDb(TABLES, true)
      const viaScan = await listAll(scanDb, testCase.collection, testCase.filters)
      const viaIndex = await listAll(indexDb, testCase.collection, testCase.filters)
      expect(viaIndex).toEqual(viaScan)
      expect(sumPiastres(viaIndex)).toBe(sumPiastres(viaScan))
    })
  }

  it('adds up to the hand-computed pools, not to the noise', async () => {
    const db = new ProbeDb(TABLES, true)
    const maintenance = await listAll(db, 'expenses', [
      { field: 'cycle_id', op: '==', value: '4' },
      { field: 'expense_type', op: '==', value: 'maintenance' },
      { field: 'status', op: '==', value: 'approved' },
    ])
    // e01 (120 000) + the tie row e02tie (1 000). e02 is unapproved, e03 is deleted, e10 is rejected.
    expect(rowIds(maintenance)).toEqual(['e01', 'e02tie'])
    expect(sumPiastres(maintenance)).toBe(121000)

    const generalOther = await listAll(db, 'expenses', [
      { field: 'cycle_id', op: '==', value: '4' },
      { field: 'expense_type', op: 'in', value: ['general', 'other'] },
      { field: 'status', op: '==', value: 'approved' },
    ])
    expect(rowIds(generalOther)).toEqual(['e04', 'e05'])
    expect(sumPiastres(generalOther)).toBe(30000)

    const everyLive = await listAll(db, 'expenses', [
      { field: 'cycle_id', op: '==', value: '4' },
    ])
    expect(everyLive.length).toBe(11)
    // CYCLE_4 live rows (3 870 000) plus the approved tie row.
    expect(sumPiastres(everyLive)).toBe(3871000)
  })

  it('drops a soft-deleted void invoice from the void set entirely', async () => {
    const db = new ProbeDb(TABLES, true)
    const voids = await listAll(db, 'invoices', [{ field: 'status', op: '==', value: 'void' }])
    expect(rowIds(voids)).toEqual(['inv-void'])
  })

  it('keeps the void-invoice exclusion inside the cycle revenue', async () => {
    const db = new ProbeDb(TABLES, true)
    const aggregates = await cycleAggregates(db, '4')
    // 100 of the 300 transaction rows belong to cycle 4; every 10th of those carries
    // invoice 'inv-void' (10 rows), so revenue is 90 lines × divRound(1000 × 100000, 1000).
    expect(aggregates.revenuePiastres).toBe(90 * 100000)
    expect(aggregates.maintenancePiastres).toBe(121000)
    expect(aggregates.otherExpensesPiastres).toBe(30000)
  })
})

// ---------------------------------------------------------------------------------------------
// 2. The index the code asks for must exist in convex/schema.ts
// ---------------------------------------------------------------------------------------------

describe('every index the reads ask for is declared in the schema', () => {
  it('the probe throws for an index the schema does not declare', () => {
    const db = new ProbeDb(TABLES, true)
    expect(() =>
      db
        .query('greenhouses')
        .withIndex('by_code', (q: RangeBuilder) => q.eq('code', 'A'))
        .first(),
    ).toThrow(/not declared in the schema/)
  })

  it('the probe throws when a range term skips an index field', () => {
    const db = new ProbeDb(TABLES, true)
    expect(() =>
      db
        .query('expenses')
        .withIndex('by_cycle', (q: RangeBuilder) => q.eq('expense_type', 'maintenance'))
        .first(),
    ).toThrow(/expected "cycle_id", got "expense_type"/)
  })

  it('no read in this file asked for an index the schema does not declare', async () => {
    const db = new ProbeDb(TABLES, true)
    await listDocuments(
      db,
      'expenses',
      options({ filters: [{ field: 'cycle_id', op: '==', value: '4' }] }),
    )
    await listAll(db, 'expenses', [{ field: 'cycle_id', op: '==', value: '4' }])
    for (const request of db.indexRequests) {
      const names = declaredIndexes(request.table).map((index) => index.name)
      expect(names, `index "${request.index}" of ${request.table}`).toContain(request.index)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 3. The cost the conversion is for: documents read
// ---------------------------------------------------------------------------------------------

describe('the read asks the database only for the rows it needs', () => {
  it('narrows the scan for a per-cycle read', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    const filters = [{ field: 'cycle_id', op: '==', value: '4' }] as WhereFilter[]

    await listAll(scanDb, 'expenses', filters)
    await listAll(indexDb, 'expenses', filters)

    // The numbers the conversion is for — pasted into the change report.
    console.info(
      `[documentsRead] expenses cycle-4 aggregate: scan=${scanDb.documentsRead} indexed=${indexDb.documentsRead}`,
    )
    // 13 of the 301 expense rows belong to cycle 4.
    expect(scanDb.documentsRead).toBe(301)
    expect(indexDb.documentsRead).toBeLessThanOrEqual(13)
  })

  it('narrows the scan for a per-cycle list page', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    const opts = options({
      limit: 5,
      filters: [{ field: 'cycle_id', op: '==', value: '4' }],
    })
    await listDocuments(scanDb, 'expenses', opts)
    await listDocuments(indexDb, 'expenses', opts)
    console.info(
      `[documentsRead] expenses cycle-4 list: scan=${scanDb.documentsRead} indexed=${indexDb.documentsRead}`,
    )
    expect(indexDb.documentsRead).toBeLessThanOrEqual(13)
  })

  it('narrows the scan for the revenue lines of one cycle', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    const filters = [{ field: 'cycle_id', op: '==', value: '4' }] as WhereFilter[]
    await listAll(scanDb, 'transactions', filters)
    await listAll(indexDb, 'transactions', filters)
    console.info(
      `[documentsRead] transactions cycle-4: scan=${scanDb.documentsRead} indexed=${indexDb.documentsRead}`,
    )
    expect(indexDb.documentsRead).toBeLessThanOrEqual(100)
  })

  it('narrows the void-invoice read', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    await listAll(scanDb, 'invoices', [{ field: 'status', op: '==', value: 'void' }])
    await listAll(indexDb, 'invoices', [{ field: 'status', op: '==', value: 'void' }])
    console.info(
      `[documentsRead] invoices void: scan=${scanDb.documentsRead} indexed=${indexDb.documentsRead}`,
    )
    expect(indexDb.documentsRead).toBeLessThanOrEqual(2)
  })

  it('narrows a date-window read', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    const filters = [
      { field: 'chamber_id', op: '==', value: '1' },
      { field: 'metric', op: '==', value: 'air_temp' },
      { field: 'recorded_at', op: '>=', value: '2026-07-10T00:00:00.000Z' },
      { field: 'recorded_at', op: '<=', value: '2026-07-20T23:59:59.999Z' },
    ] as WhereFilter[]
    await listAll(scanDb, 'sensor_readings', filters)
    await listAll(indexDb, 'sensor_readings', filters)
    console.info(
      `[documentsRead] sensor window: scan=${scanDb.documentsRead} indexed=${indexDb.documentsRead}`,
    )
    expect(indexDb.documentsRead).toBeLessThanOrEqual(40)
  })

  it('leaves a read with no usable index as a full scan, on purpose', async () => {
    const indexDb = new ProbeDb(TABLES, true)
    const filters = [{ field: 'code', op: '==', value: 'A' }] as WhereFilter[]
    await listAll(indexDb, 'greenhouses', filters)
    console.info(`[documentsRead] greenhouses by code: indexed=${indexDb.documentsRead}`)
    // No index declares `code`; the read must stay a scan, not invent an index.
    expect(indexDb.documentsRead).toBe(60)
  })
})

// ---------------------------------------------------------------------------------------------
// 3b. The plan itself: which index is named, and why a read stays a scan
// ---------------------------------------------------------------------------------------------

/**
 * One entry per shape of read that the report and list paths issue. `index` is the name the planner is
 * expected to ask `convex/schema.ts` for; `null` means "no declared index can serve this, so it scans".
 * Both halves are load-bearing: the first is what makes the conversion real, the second is what keeps it
 * honest — a read that cannot be served is left alone out loud, not silently narrowed by an index that
 * does not exist.
 */
const PLANS: Array<{
  name: string
  collection: string
  filters: WhereFilter[]
  index: string | null
}> = [
  // --- the seven P&L pools (lib/aggregate.ts) ---
  {
    name: 'cycle maintenance pool',
    collection: 'expenses',
    filters: [
      { field: 'cycle_id', op: '==', value: '4' },
      { field: 'expense_type', op: '==', value: 'maintenance' },
      { field: 'status', op: '==', value: 'approved' },
    ],
    index: 'by_cycle',
  },
  {
    name: 'cycle other-expenses pool',
    collection: 'expenses',
    filters: [
      { field: 'cycle_id', op: '==', value: '4' },
      { field: 'expense_type', op: 'in', value: ['general', 'other'] },
      { field: 'status', op: '==', value: 'approved' },
    ],
    index: 'by_cycle',
  },
  {
    name: 'void invoice ids',
    collection: 'invoices',
    filters: [{ field: 'status', op: '==', value: 'void' }],
    index: 'by_status',
  },
  {
    name: 'cycle revenue lines',
    collection: 'transactions',
    filters: [{ field: 'cycle_id', op: '==', value: '4' }],
    index: 'by_cycle',
  },
  {
    name: 'cycle material issues',
    collection: 'inventory_movements',
    filters: [
      { field: 'cycle_id', op: '==', value: '4' },
      { field: 'type', op: 'in', value: ['issue', 'waste'] },
    ],
    index: 'by_cycle',
  },
  {
    name: 'cycle direct labour',
    collection: 'labour_entries',
    filters: [{ field: 'cycle_id', op: '==', value: '4' }],
    index: 'by_cycle',
  },
  // --- reports_ops.ts ---
  {
    name: 'dashboard expense window',
    collection: 'expenses',
    filters: [
      { field: 'occurred_at', op: '>=', value: '2026-07-01T00:00:00.000Z' },
      { field: 'occurred_at', op: '<=', value: '2026-07-31T00:00:00.000Z' },
      { field: 'status', op: '==', value: 'approved' },
    ],
    index: 'by_status',
  },
  {
    name: 'dashboard transaction window',
    collection: 'transactions',
    filters: [
      { field: 'created_at', op: '>=', value: '2026-07-01T00:00:00.000Z' },
      { field: 'created_at', op: '<=', value: '2026-07-31T00:00:00.000Z' },
    ],
    index: 'by_created_at',
  },
  {
    name: 'dashboard production window',
    collection: 'production',
    filters: [
      { field: 'harvest_date', op: '>=', value: '2026-07-01' },
      { field: 'harvest_date', op: '<=', value: '2026-07-31' },
    ],
    index: 'by_harvest_date',
  },
  {
    name: 'overhead pool of a month',
    collection: 'expenses',
    filters: [
      { field: 'allocated_from', op: '==', value: 'farm_overhead' },
      { field: 'occurred_at', op: '>=', value: '2026-07-01T00:00:00.000Z' },
      { field: 'occurred_at', op: '<=', value: '2026-07-31T23:59:59.999Z' },
      { field: 'status', op: '==', value: 'approved' },
    ],
    index: 'by_status',
  },
  {
    name: 'every greenhouse, for the allocation base',
    collection: 'greenhouses',
    filters: [],
    index: null,
  },
  {
    name: 'chamber by code',
    collection: 'greenhouses',
    filters: [{ field: 'code', op: '==', value: 'A' }],
    index: null,
  },
  {
    name: 'chamber utilities of a month',
    collection: 'utility_readings',
    filters: [{ field: 'chamber_id', op: '==', value: '1' }],
    index: 'by_chamber',
  },
  {
    name: 'chamber depreciating assets',
    collection: 'assets',
    filters: [
      { field: 'chamber_id', op: '==', value: '1' },
      { field: 'is_active', op: '==', value: true },
    ],
    index: 'by_chamber',
  },
  {
    name: 'chamber fixed staff',
    collection: 'employees',
    filters: [
      { field: 'chamber_id', op: '==', value: '1' },
      { field: 'is_active', op: '==', value: true },
    ],
    index: 'by_is_active',
  },
  {
    name: 'one employee payslips (the per-employee leg of the N+1)',
    collection: 'payroll_entries',
    filters: [{ field: 'employee_id', op: '==', value: '1' }],
    index: 'by_employee',
  },
  {
    name: 'active cycle of a chamber',
    collection: 'cycles',
    filters: [
      { field: 'greenhouse_id', op: '==', value: '1' },
      { field: 'status', op: '==', value: 'active' },
    ],
    index: 'by_greenhouse_status',
  },
  {
    name: 'cycles of one chamber, for the forecast',
    collection: 'cycles',
    filters: [{ field: 'greenhouse_id', op: '==', value: '1' }],
    index: 'by_greenhouse',
  },
  {
    name: 'waste window of a chamber',
    collection: 'waste_logs',
    filters: [
      { field: 'occurred_at', op: '>=', value: '2026-07-01T00:00:00.000Z' },
      { field: 'occurred_at', op: '<=', value: '2026-07-31T00:00:00.000Z' },
    ],
    index: 'by_occurred_at',
  },
  {
    name: 'waste window split by category',
    collection: 'waste_logs',
    filters: [
      { field: 'occurred_at', op: '>=', value: '2026-07-01T00:00:00.000Z' },
      { field: 'occurred_at', op: '<=', value: '2026-07-31T00:00:00.000Z' },
      { field: 'category', op: '==', value: 'mold' },
    ],
    index: 'by_category',
  },
  // --- sales, inventory, telemetry, admin ---
  {
    name: 'invoice lines',
    collection: 'transactions',
    filters: [{ field: 'invoice_id', op: '==', value: 'inv-1' }],
    index: 'by_invoice',
  },
  {
    name: 'invoice payments',
    collection: 'payments',
    filters: [
      { field: 'invoice_id', op: '==', value: 'inv-1' },
      { field: 'direction', op: '==', value: 'in' },
    ],
    index: 'by_invoice',
  },
  {
    name: 'customer payments',
    collection: 'payments',
    filters: [
      { field: 'party_type', op: '==', value: 'customer' },
      { field: 'party_id', op: '==', value: '1' },
      { field: 'direction', op: '==', value: 'in' },
    ],
    index: 'by_party',
  },
  {
    name: 'customer sales lines',
    collection: 'transactions',
    filters: [{ field: 'customer_id', op: '==', value: '1' }],
    index: 'by_customer',
  },
  {
    name: 'price list for one customer and grade',
    collection: 'price_list_items',
    filters: [
      { field: 'customer_id', op: '==', value: '1' },
      { field: 'grade', op: '==', value: 'A' },
      { field: 'is_active', op: '==', value: true },
    ],
    index: 'by_customer',
  },
  {
    name: 'stock movements of one item (the per-item leg of the N+1)',
    collection: 'inventory_movements',
    filters: [{ field: 'item_id', op: '==', value: '1' }],
    index: 'by_item',
  },
  {
    name: 'one inventory item by app id',
    collection: 'inventory_items',
    filters: [{ field: 'id', op: '==', value: '1' }],
    index: 'by_app_id',
  },
  {
    name: 'one cycle by app id',
    collection: 'cycles',
    filters: [{ field: 'id', op: '==', value: '4' }],
    index: 'by_app_id',
  },
  {
    name: 'active stock alerts base',
    collection: 'inventory_items',
    filters: [{ field: 'is_active', op: '==', value: true }],
    index: 'by_is_active',
  },
  {
    name: 'sensor chart window',
    collection: 'sensor_readings',
    filters: [
      { field: 'chamber_id', op: '==', value: '1' },
      { field: 'metric', op: '==', value: 'air_temp' },
      { field: 'recorded_at', op: '>=', value: '2026-07-10T00:00:00.000Z' },
      { field: 'recorded_at', op: '<=', value: '2026-07-20T23:59:59.999Z' },
    ],
    index: 'by_chamber',
  },
  {
    name: 'latest manual override',
    collection: 'sensor_readings',
    filters: [
      { field: 'chamber_id', op: '==', value: '1' },
      { field: 'metric', op: '==', value: 'air_temp' },
      { field: 'is_manual_override', op: '==', value: true },
    ],
    index: 'by_chamber',
  },
  {
    name: 'users filtered by role — no index declares role',
    collection: 'users',
    filters: [{ field: 'role', op: '==', value: 'owner' }],
    index: null,
  },
  {
    name: 'active users',
    collection: 'users',
    filters: [{ field: 'is_active', op: '==', value: true }],
    index: 'by_is_active',
  },
  {
    name: 'cycle by batch id — batch_id is not indexed',
    collection: 'cycles',
    filters: [{ field: 'batch_id', op: '==', value: 'b-1' }],
    index: null,
  },
]

describe('the read plan names a declared index, or says why it scans', () => {
  for (const entry of PLANS) {
    if (entry.index === null) {
      it(`${entry.name}: stays a scan, and states the reason`, () => {
        const plan = planRead(entry.collection, entry.filters)
        expect(plan.kind, JSON.stringify(plan)).toBe('scan')
        const reason = scanReason(entry.collection, entry.filters)
        expect(typeof reason).toBe('string')
        expect(String(reason).length).toBeGreaterThan(0)
      })
      continue
    }
    it(`${entry.name}: ${entry.collection} → ${entry.index}`, () => {
      const plan = planRead(entry.collection, entry.filters)
      if (plan.kind !== 'index') {
        throw new Error(`expected an index plan, got a scan: ${plan.reason}`)
      }
      expect(plan.index).toBe(entry.index)
      // The name the read will hand to `withIndex` must exist in the real convex/schema.ts, and each
      // term must sit on a field of that index, in index order. Rename an index in the schema without
      // updating this list, or invent one, and this is the assertion that fails.
      const declared = declaredIndexes(entry.collection)
      const names = declared.map((index) => index.name)
      expect(names, `declared indexes of ${entry.collection}`).toContain(plan.index)
      const fields = declared.find((index) => index.name === plan.index)?.fields ?? []
      let previous = -1
      for (const term of plan.terms) {
        const at = fields.indexOf(term.field)
        expect(at, `term ${term.field} is not in index ${plan.index}`).toBeGreaterThan(-1)
        expect(at).toBeGreaterThanOrEqual(previous)
        previous = at
      }
      expect(plan.terms.length).toBeGreaterThan(0)
    })
  }
})

describe('a nullable indexed field is matched by equality but never ranged into the index', () => {
  const range = [{ field: 'cycle_id', op: '>=', value: '4' }] as WhereFilter[]
  const equality = [{ field: 'cycle_id', op: '==', value: '4' }] as WhereFilter[]

  it('an index would order the null rows first, so the range is refused', () => {
    expect(planRead('waste_logs', equality).kind).toBe('index')
    const plan = planRead('waste_logs', range)
    expect(plan.kind, 'a range on a nullable field must not go to the index').toBe('scan')
  })

  it('and the rows whose cycle_id is null survive the read either way', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    const viaScan = await listAll(scanDb, 'waste_logs', range)
    const viaIndex = await listAll(indexDb, 'waste_logs', range)
    expect(viaIndex).toEqual(viaScan)
    // `compareValues` sorts null last, so `cycle_id >= '4'` keeps w6-w8. An index sorts null first and
    // would have dropped them; the row that must not vanish is the whole point of this case.
    expect(rowIds(viaIndex)).toEqual(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8'])
  })

  it('equality on the same nullable field does use the index and answers the same', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    const viaScan = await listAll(scanDb, 'waste_logs', equality)
    const viaIndex = await listAll(indexDb, 'waste_logs', equality)
    expect(rowIds(viaIndex)).toEqual(['w1', 'w2', 'w3'])
    expect(viaIndex).toEqual(viaScan)
  })
})

// ---------------------------------------------------------------------------------------------
// 3b. The two fences that make an index read safe, checked over the whole schema
// ---------------------------------------------------------------------------------------------

/**
 * `cycle_id` above is one field. These two cases are the same rule asked of every table and every
 * index in `convex/schema.ts`, so the safety of the conversion does not rest on the handful of reads
 * `PLANS` happens to name.
 */

interface ValidatorNode {
  kind?: string
  isOptional?: string
  members?: unknown[]
  value?: unknown
}

interface FieldFacts {
  admitsNull: boolean
  optional: boolean
  scalarKinds: string[]
  literals: unknown[]
}

function asValidatorNode(candidate: unknown): ValidatorNode | null {
  return typeof candidate === 'object' && candidate !== null ? (candidate as ValidatorNode) : null
}

/**
 * What the schema says about one field, read off the validator object here rather than borrowed from
 * `convex/lib/index_plan.ts` — the planner's fences are what this asserts, so it needs its own reading.
 */
function fieldFacts(node: ValidatorNode | null): FieldFacts {
  if (node === null || node.kind === undefined) {
    return { admitsNull: true, optional: true, scalarKinds: [], literals: [] }
  }
  const optionalHere = node.isOptional === 'optional'
  if (node.kind === 'null') {
    return { admitsNull: true, optional: optionalHere, scalarKinds: [], literals: [] }
  }
  if (node.kind === 'optional') {
    const inner = fieldFacts(asValidatorNode(node.value))
    return { ...inner, admitsNull: true, optional: true }
  }
  if (node.kind === 'union') {
    const members = (node.members ?? []).map((member) => fieldFacts(asValidatorNode(member)))
    return {
      admitsNull: members.some((member) => member.admitsNull),
      optional: optionalHere || members.some((member) => member.optional),
      scalarKinds: members.flatMap((member) => member.scalarKinds),
      literals: members.flatMap((member) => member.literals),
    }
  }
  if (node.kind === 'literal') {
    return { admitsNull: false, optional: optionalHere, scalarKinds: ['literal'], literals: [node.value] }
  }
  return { admitsNull: false, optional: optionalHere, scalarKinds: [node.kind], literals: [] }
}

/** A value of a kind this field admits, or null when there is nothing to ask the planner with. */
function probeValue(facts: FieldFacts): unknown | null {
  const kinds = new Set(facts.scalarKinds)
  if (kinds.has('string')) {
    return 'a'
  }
  if (kinds.has('id')) {
    return '1'
  }
  if (kinds.has('float64') || kinds.has('int64')) {
    return 1
  }
  if (kinds.has('boolean')) {
    return true
  }
  if (kinds.has('literal')) {
    return facts.literals[0] ?? null
  }
  return null
}

function factsOf(collection: string, field: string): FieldFacts {
  const definition = tableDefinition(collection)
  return fieldFacts(asValidatorNode(definition?.validator?.fields?.[field] ?? null))
}

describe('no table and no index can be ranged onto a field whose order the two engines disagree on', () => {
  it('walks every index field of every table of convex/schema.ts', () => {
    const tables = Object.keys((schema as unknown as { tables: Record<string, SchemaTable> }).tables)
    const violations: string[] = []
    let pushedRanges = 0
    let refusedRanges = 0
    let fieldsWalked = 0

    for (const collection of tables) {
      for (const index of tableDefinition(collection)?.indexes ?? []) {
        for (let position = 0; position < index.fields.length; position += 1) {
          const target = index.fields[position] as string
          // Pin every earlier field of this index with equality, so the range term is aimed at `target`
          // and not at the index's first field.
          const prefix = index.fields
            .slice(0, position)
            .map((field) => ({ field, value: probeValue(factsOf(collection, field)) }))
          const value = probeValue(factsOf(collection, target))
          if (prefix.some((term) => term.value === null) || value === null) {
            continue
          }
          fieldsWalked += 1
          const filters: WhereFilter[] = [
            ...prefix.map((term) => ({ field: term.field, op: '==', value: term.value }) as WhereFilter),
            { field: target, op: '>=', value } as WhereFilter,
          ]
          const plan = planRead(collection, filters)
          const ranged =
            plan.kind === 'index' && plan.terms.some((term) => term.field === target && term.op !== 'eq')
          if (!ranged) {
            refusedRanges += 1
            continue
          }
          pushedRanges += 1
          const facts = factsOf(collection, target)
          const distinctKinds = new Set(facts.scalarKinds.filter((kind) => kind !== 'literal'))
          // An index sorts `null` first and `compareValues` sorts it last, and a field that can hold two
          // value kinds is ordered by encoded bytes differently than by `compareValues`' fallback.
          if (facts.admitsNull) {
            violations.push(`${collection}.${target} can hold null`)
          }
          if (facts.optional) {
            violations.push(`${collection}.${target} can be absent`)
          }
          if (distinctKinds.size > 1) {
            violations.push(`${collection}.${target} holds ${[...distinctKinds].join('/')}`)
          }
        }
      }
    }

    // Both sides of the fence must be exercised, or the walk proves nothing: a planner that never
    // pushed anything (because `isOptional` changed shape in a Convex upgrade, say) would be silent.
    expect(tables.length, 'tables walked').toBeGreaterThan(20)
    expect(fieldsWalked, 'index fields walked').toBeGreaterThan(50)
    expect(pushedRanges, 'ranges pushed').toBeGreaterThan(0)
    expect(refusedRanges, 'ranges refused').toBeGreaterThan(0)
    expect(violations).toEqual([])
  })
})

describe('the range filters the HTTP surface can build aim only at fields with one unambiguous order', () => {
  const configs = [
    ...MASTER_DATA_RESOURCES,
    ...OPERATIONS_RESOURCES,
    ...INVENTORY_RESOURCES,
    ...FINANCE_RESOURCES,
    ...SALES_READ_RESOURCES,
    ...READ_ONLY_RESOURCES,
  ]
  const ORDERED_SPEC_KINDS: readonly string[] = ['date', 'iso', 'int']

  it('the six exported registries are everything the router serves', () => {
    expect(configs.length).toBe(28)
    for (const config of configs) {
      expect(configBySegment(config.segment)).toBe(config)
    }
  })

  for (const config of configs) {
    const ranged = Object.entries(config.filters).filter(
      ([, spec]) => spec.op === '>=' || spec.op === '<=',
    )
    if (ranged.length === 0) {
      continue
    }
    it(`${config.segment}: ${ranged.map(([, spec]) => spec.field).join(', ')} are safe to order by`, () => {
      for (const [, spec] of ranged) {
        const fieldSpec = config.fields[spec.field]
        // Read-only configs (invoices, sensor readings, …) declare no write fields, so the field is only
        // sometimes in `fields`; where it is, a range filter may only aim at a date or a number.
        if (fieldSpec !== undefined) {
          // `compareValues` compares strings by UTF-16 code units while a Convex index compares them as
          // UTF-8 bytes, and those orders differ for astral characters. A free-text field may therefore
          // never be ranged; dates and timestamps hold ASCII, and numbers are ordered identically. `==`
          // terms are unaffected: byte equality and `===` agree for any value the field admits.
          expect(
            ORDERED_SPEC_KINDS,
            `${config.collection}.${spec.field} is a ${fieldSpec.t} and cannot be ranged safely`,
          ).toContain(fieldSpec.t)
        }
        const facts = factsOf(config.collection, spec.field)
        expect(facts.admitsNull, `${config.collection}.${spec.field} can hold null`).toBe(false)
        expect(facts.optional, `${config.collection}.${spec.field} can be absent`).toBe(false)
      }
    })
  }
})

describe('the narrowed read comes back in the order the scan returned it', () => {
  it('row for row, id for id', async () => {
    const scanDb = new ProbeDb(TABLES, false)
    const indexDb = new ProbeDb(TABLES, true)
    const filters = [{ field: 'cycle_id', op: '==', value: '4' }] as WhereFilter[]
    const wholeTable = await scanAll(scanDb, 'expenses')
    // The reference order is the scan's own row order, with the two predicates `listAll` applies written
    // out here so nothing about the expectation is derived from the function under test.
    const isLive = (row: Record<string, unknown>): boolean =>
      row['deleted_at'] === null || row['deleted_at'] === undefined
    const scanOrderIds = wholeTable
      .filter((row) => row['cycle_id'] === '4' && isLive(row))
      .map((row) => String(row['id']))
    const narrowed = await listAll(indexDb, 'expenses', filters)
    expect(rowIds(narrowed)).toEqual(scanOrderIds)
    // Insertion order, deleted rows gone: this is the order `scanAll` always gave, and the order the
    // report output arrays inherit. `e02tie` is last because it was seeded last, not by `occurred_at`.
    expect(scanOrderIds).toEqual([
      'e01',
      'e02',
      'e04',
      'e05',
      'e06',
      'e07',
      'e08',
      'e09',
      'e10',
      'e12',
      'e02tie',
    ])
    // The unfiltered scan answer is the reference for report array order, too.
    const allGreenhouses = await listAll(indexDb, 'greenhouses', [])
    expect(rowIds(allGreenhouses)).toEqual(
      (await scanAll(scanDb, 'greenhouses')).map((row) => String(row['id'])),
    )
    expect(matchesFilter({ status: 'void' }, { field: 'status', op: '==', value: 'void' })).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// 4. The same thing through the real backend, over HTTP
// ---------------------------------------------------------------------------------------------

describe('the real Convex backend answers the same through the router', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  interface ListPage {
    data: Array<Record<string, unknown>>
    next_cursor: string | null
  }

  /** `convex/http.ts:156` answers a list with `{data, next_cursor}` as the whole body. */
  async function listPage(query: string): Promise<ListPage> {
    const res = await farm.get(`/expenses?${query}`)
    expect(res.status, describeResult(res)).toBe(200)
    return res.body as unknown as ListPage
  }

  async function walkPages(queryBase: string, limit: number): Promise<ListPage> {
    const out: ListPage = { data: [], next_cursor: null }
    let cursor: string | null = null
    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams(queryBase)
      qs.set('limit', String(limit))
      if (cursor !== null) {
        qs.set('cursor', cursor)
      }
      const result = await listPage(qs.toString())
      out.data.push(...result.data)
      cursor = result.next_cursor
      if (cursor === null) {
        break
      }
    }
    out.next_cursor = null
    return out
  }

  it('pages a filtered list to the same rows the single big page returns', async () => {
    const seeded: string[] = []
    for (const amount of [10000, 20000, 30000, 40000, 50000]) {
      const res = await farm.post('/expenses', maintenanceExpense(amount, 'draft', `paging-${amount}`))
      expect(res.status, describeResult(res)).toBe(201)
      seeded.push(String(data<Record<string, unknown>>(res)['id']))
    }

    const big = await listPage('limit=200')
    const walked = await walkPages('', 2)
    expect(idsOf(walked)).toEqual(idsOf(big))
    expect(walked.data).toEqual(big.data)

    const filteredBig = await listPage('limit=200&cycle_id=4')
    const filteredWalked = await walkPages('cycle_id=4', 2)
    expect(idsOf(filteredWalked)).toEqual(idsOf(filteredBig))
    expect(new Set(seeded).size).toBe(5)
    for (const id of seeded) {
      expect(idsOf(filteredBig)).toContain(id)
    }
  })

  it('excludes a soft-deleted row from the list and still serves it to sync', async () => {
    const created = await farm.post('/expenses', maintenanceExpense(77000, 'draft', 'to-delete'))
    expect(created.status, describeResult(created)).toBe(201)
    const row = data<Record<string, unknown>>(created)
    const id = String(row['id'])
    const rev = Number(row['rev'])

    const beforeDelete = await listPage('limit=200')
    expect(idsOf(beforeDelete)).toContain(id)

    const removed = await farm.request('DELETE', `/expenses/${id}`, { ifMatch: rev })
    expect(removed.status, describeResult(removed)).toBe(204)

    const afterDelete = await listPage('limit=200')
    expect(idsOf(afterDelete)).not.toContain(id)
    expect(afterDelete.data).toEqual(
      beforeDelete.data.filter((row) => String(row['id']) !== id),
    )

    const res = await farm.get('/sync/expenses?since=1970-01-01T00:00:00.000Z&limit=200')
    expect(res.status, describeResult(res)).toBe(200)
    const page = res.body as unknown as ListPage
    const synced = page.data.find((row) => String(row['id']) === id)
    expect(synced, 'the deleted row must still be in the sync feed').toBeDefined()
    expect(synced?.['deleted_at']).not.toBeNull()
  })

  it('answers the money reports through the converted reads', async () => {
    const res = await farm.post('/expenses', maintenanceExpense(42000, 'draft', 'report-check'))
    expect(res.status, describeResult(res)).toBe(201)
    const row = data<Record<string, unknown>>(res)
    const approved = await farm.post(`/expenses/${String(row['id'])}/approve`, {
      decision: 'approve',
    })
    expect(approved.status, describeResult(approved)).toBe(200)

    const window = await farm.get(
      '/dashboard/kpis?from=2026-07-01T00:00:00.000Z&to=2026-07-31T23:59:59.000Z',
    )
    expect(window.status, describeResult(window)).toBe(200)
    const kpis = data<{ expenses_piastres: number; cycles: Array<Record<string, unknown>> }>(window)
    expect(kpis.expenses_piastres).toBe(42000)
    const cycleRow = kpis.cycles.find((entry) => entry['cycle_id'] === '4')
    expect(cycleRow, JSON.stringify(kpis.cycles)).toBeDefined()
    expect(cycleRow?.['expenses_piastres']).toBe(42000)
  })
})

// ---------------------------------------------------------------------------------------------
// 5. The same equivalence on the real database
// ---------------------------------------------------------------------------------------------

/**
 * Sections 1-4 check the plan against this file's own model of an index. This section asks the real
 * engine: `convex-test` builds the range, validates the range grammar, and returns rows in index order
 * the way a deployment does. A conversion that only agrees with the double above would pass every case
 * there and fail here.
 *
 * The comparison is between two reads of the same database in the same moment: the filtered read, which
 * now goes through an index, and the unfiltered read, which by construction still scans (`planRead`
 * returns `{kind:'scan'}` when there is no filter). The scan's rows are then narrowed by a predicate
 * written out by hand, so the reference answer is not produced by the code under test.
 */
describe('the real database answers an indexed read exactly as its own full scan does', () => {
  interface SeedExpense {
    cycle: '4' | 'other'
    expense_type: string
    status: 'draft' | 'pending_approval' | 'approved'
    amount_piastres: number
    occurred_at: string
  }

  /**
   * Hand-written expectations, from these rows and nothing else:
   *  - approved, July: 120 000 + 10 000 (cycle 4) + 55 000 (the other cycle) = 185 000
   *  - approved, July, cycle 4 alone: 130 000
   *  - every live cycle-4 row, any status: 120 000 + 10 000 + 40 000 + 999 000 = 1 169 000
   *  - maintenance, both cycles: 120 000 + 55 000 = 175 000
   *  - `occurred_at` inside 2026-07-05 … 2026-07-20: the 10 000 and the 999 000 rows
   */
  const SEED: SeedExpense[] = [
    { cycle: '4', expense_type: 'maintenance', status: 'approved', amount_piastres: 120000, occurred_at: '2026-07-02T09:00:00.001Z' },
    { cycle: '4', expense_type: 'general', status: 'approved', amount_piastres: 10000, occurred_at: '2026-07-10T09:00:00.001Z' },
    { cycle: '4', expense_type: 'other', status: 'draft', amount_piastres: 40000, occurred_at: '2026-07-25T09:00:00.001Z' },
    { cycle: '4', expense_type: 'materials', status: 'pending_approval', amount_piastres: 999000, occurred_at: '2026-07-15T09:00:00.001Z' },
    { cycle: 'other', expense_type: 'maintenance', status: 'approved', amount_piastres: 55000, occurred_at: '2026-07-06T09:00:00.001Z' },
    { cycle: 'other', expense_type: 'utilities', status: 'draft', amount_piastres: 7000, occurred_at: '2026-07-30T09:00:00.001Z' },
    { cycle: 'other', expense_type: 'general', status: 'pending_approval', amount_piastres: 3000, occurred_at: '2026-08-05T09:00:00.001Z' },
  ]

  let farm: Farm
  let otherCycleId = ''

  function bodyOf(result: ApiResult): PageBody {
    return result.body as unknown as PageBody
  }

  async function page(segment: string, query: string): Promise<PageBody> {
    const result = await farm.get(`/${segment}${query === '' ? '' : `?${query}`}`)
    expect(result.status, describeResult(result)).toBe(200)
    // The offline browser must never be able to replay any of these answers (see `api/lib/http.ts`).
    expect(result.headers.get('cache-control')).toBe('no-store')
    return bodyOf(result)
  }

  async function seedExpenses(): Promise<void> {
    for (const seed of SEED) {
      const created = await farm.post('/expenses', {
        cycle_id: seed.cycle === '4' ? '4' : otherCycleId,
        expense_type: seed.expense_type,
        allocated_from: 'direct',
        amount_piastres: seed.amount_piastres,
        occurred_at: seed.occurred_at,
        payment_method: 'cash',
        // `convex/lib/resources.ts` derives `status: 'approved'`, so money arrives through the approval
        // route exactly as a farmer's would.
        status: seed.status === 'approved' ? 'pending_approval' : seed.status,
        petty_cash_id: null,
        supplier_id: null,
        note: `indexed-${seed.expense_type}-${String(seed.amount_piastres)}`,
        receipt_url: null,
      })
      if (created.status !== 201) {
        throw new Error(`seed failed: ${describeResult(created)}`)
      }
      if (seed.status === 'approved') {
        const id = String(data<Record<string, unknown>>(created)['id'])
        const approved = await farm.post(`/expenses/${id}/approve`, { decision: 'approve' })
        if (approved.status !== 200) {
          throw new Error(`approve failed: ${describeResult(approved)}`)
        }
      }
    }
  }

  beforeAll(async () => {
    farm = await startConvexFarm()
    // A second, open cycle, entirely over the API: without rows belonging to another cycle there is
    // nothing for a `by_cycle` read to leak into, and the comparison below would prove nothing.
    const greenhouse = await farm.post('/greenhouses', {
      code: 'B',
      name: 'صوبة اختبار الفهرس',
      shelf_area_cm2: 10000,
      rent_amount_piastres: 100000,
      rent_period: 'monthly',
      is_owned: true,
    })
    if (greenhouse.status !== 201) {
      throw new Error(`greenhouse create failed: ${describeResult(greenhouse)}`)
    }
    const cycle = await farm.post('/cycles', {
      greenhouse_id: String(data<Record<string, unknown>>(greenhouse)['id']),
      variety_id: '1',
      start_date: '2026-07-01',
      cycle_number: 'اختبار',
      setup_mode: 'new',
    })
    if (cycle.status !== 201) {
      throw new Error(`cycle create failed: ${describeResult(cycle)}`)
    }
    otherCycleId = String(data<Record<string, unknown>>(cycle)['id'])
    await seedExpenses()
  })

  interface RealCase {
    name: string
    segment: string
    collection: string
    /** The filters the router builds for this query string, written out to pin the plan. */
    filters: WhereFilter[]
    query: string
    keep: (row: Record<string, unknown>) => boolean
  }

  const CASES: RealCase[] = [
    {
      name: 'one cycle',
      segment: 'expenses',
      collection: 'expenses',
      filters: [{ field: 'cycle_id', op: '==', value: '4' }],
      query: 'limit=200&cycle_id=4',
      keep: (row) => row['cycle_id'] === '4',
    },
    {
      name: 'one cycle, approved only (the status stays a residual filter)',
      segment: 'expenses',
      collection: 'expenses',
      filters: [
        { field: 'cycle_id', op: '==', value: '4' },
        { field: 'status', op: '==', value: 'approved' },
      ],
      query: 'limit=200&cycle_id=4&status=approved',
      keep: (row) => row['cycle_id'] === '4' && row['status'] === 'approved',
    },
    {
      name: 'maintenance of both cycles',
      segment: 'expenses',
      collection: 'expenses',
      filters: [{ field: 'expense_type', op: '==', value: 'maintenance' }],
      query: 'limit=200&expense_type=maintenance',
      keep: (row) => row['expense_type'] === 'maintenance',
    },
    {
      name: 'a date window (range bounds pushed into the index)',
      segment: 'expenses',
      collection: 'expenses',
      filters: [
        { field: 'occurred_at', op: '>=', value: '2026-07-05T00:00:00.000Z' },
        { field: 'occurred_at', op: '<=', value: '2026-07-20T23:59:59.999Z' },
      ],
      query: 'limit=200&from=2026-07-05T00:00:00.000Z&to=2026-07-20T23:59:59.999Z',
      keep: (row) =>
        typeof row['occurred_at'] === 'string' &&
        row['occurred_at'] >= '2026-07-05T00:00:00.000Z' &&
        row['occurred_at'] <= '2026-07-20T23:59:59.999Z',
    },
    {
      name: 'approved rows of a status window',
      segment: 'expenses',
      collection: 'expenses',
      filters: [{ field: 'status', op: '==', value: 'approved' }],
      query: 'limit=200&status=approved',
      keep: (row) => row['status'] === 'approved',
    },
    {
      name: 'the open cycle of a chamber',
      segment: 'cycles',
      collection: 'cycles',
      filters: [
        { field: 'greenhouse_id', op: '==', value: '1' },
        { field: 'status', op: '==', value: 'active' },
      ],
      query: 'limit=200&greenhouse_id=1&status=active',
      keep: (row) => row['greenhouse_id'] === '1' && row['status'] === 'active',
    },
    {
      name: 'cycles started in July',
      segment: 'cycles',
      collection: 'cycles',
      filters: [
        { field: 'start_date', op: '>=', value: '2026-07-01' },
        { field: 'start_date', op: '<=', value: '2026-07-31' },
      ],
      query: 'limit=200&from=2026-07-01&to=2026-07-31',
      keep: (row) =>
        typeof row['start_date'] === 'string' &&
        row['start_date'] >= '2026-07-01' &&
        row['start_date'] <= '2026-07-31',
    },
  ]

  for (const testCase of CASES) {
    it(`${testCase.name}: the indexed read answers what the scan answers, row for row`, async () => {
      // Without this the case could quietly be comparing two scans and proving nothing.
      const plan = planRead(testCase.collection, testCase.filters)
      expect(
        plan.kind,
        `expected an index plan, got a scan: ${plan.kind === 'scan' ? plan.reason : ''}`,
      ).toBe('index')

      const indexed = await page(testCase.segment, testCase.query)
      const scanned = await page(testCase.segment, 'limit=200')
      // `limit=200` must be enough for this fixture, or the reference answer would be truncated.
      expect(scanned.next_cursor).toBeNull()

      const reference = scanned.data.filter(testCase.keep)
      expect(indexed.data, `next_cursor: ${String(indexed.next_cursor)}`).toEqual(reference)
      expect(idsOf(indexed)).toEqual(reference.map((row) => String(row['id'])))
    })
  }

  it('keeps one cycle’s money inside that cycle on the real engine', async () => {
    const window = await farm.get(
      '/dashboard/kpis?from=2026-07-01T00:00:00.000Z&to=2026-07-31T23:59:59.000Z',
    )
    expect(window.status, describeResult(window)).toBe(200)
    const kpis = data<{ expenses_piastres: number; cycles: Array<Record<string, unknown>> }>(window)
    // 120 000 + 10 000 + 55 000: every approved July row of both cycles, and nothing that is not approved.
    expect(kpis.expenses_piastres).toBe(185000)
    const cycleFour = kpis.cycles.find((entry) => entry['cycle_id'] === '4')
    expect(cycleFour, JSON.stringify(kpis.cycles)).toBeDefined()
    // 120 000 + 10 000. A `by_cycle` read that leaked the other cycle's approved 55 000 lands here as 185 000.
    expect(cycleFour?.['expenses_piastres']).toBe(130000)
    const otherCycle = kpis.cycles.find((entry) => entry['cycle_id'] === otherCycleId)
    expect(otherCycle, JSON.stringify(kpis.cycles)).toBeDefined()
    expect(otherCycle?.['expenses_piastres']).toBe(55000)

    const maintenance = await page('expenses', 'limit=200&expense_type=maintenance&status=approved')
    expect(maintenance.data.reduce((sum, row) => sum + Number(row['amount_piastres']), 0)).toBe(175000)
    const everyCycleFour = await page('expenses', 'limit=200&cycle_id=4')
    expect(everyCycleFour.data.reduce((sum, row) => sum + Number(row['amount_piastres']), 0)).toBe(
      1169000,
    )
  })

  it('an answer the client never asked for is still uncacheable', async () => {
    const missing = await farm.request('GET', '/no-such-resource')
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toBe('no-store')

    // The gate answers before the router knows what was asked for, so this never matched a route.
    const anonymous = await farm.request('GET', '/expenses?limit=1', { token: null })
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('cache-control')).toBe('no-store')
  })
})
