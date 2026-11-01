import { randomUUID } from 'node:crypto'

/**
 * A stand-in for `firebase-admin/firestore`'s `Firestore` object, shaped to exactly what
 * `api/lib/repo/firestore.ts` calls, and strict about the two rules the real service enforces that
 * no in-memory double has ever checked here:
 *
 * 1. **A transaction reads before it writes.** `runTransaction` streams the reads first; calling
 *    `tx.get()` after `tx.set()` fails. That is P0-1 — the defect the review could only prove by
 *    reading the file, because every `api-node` test ran on `MemoryRepo`, which allows it.
 * 2. **A query needs an index, in the direction it sorts.** With `indexes` supplied, any query whose
 *    shape requires a composite index (equality filters plus a range or sort on another field, or two
 *    ranges) throws unless `firestore.indexes.json` declares it — and a `DESC` declaration does not
 *    serve an ascending sort, which the docs state twice ("Descending … supports sorting results in
 *    descending order based on this field value"). Firestore serves equality-only queries by merging
 *    single-field indexes, a single equality plus a sort on *that same* field from the plain
 *    single-field index, and — for several equalities plus a sort — one declared index per equality
 *    (`serveMode`). Everything else is a gap.
 *
 * Two semantics the first double in this file got wrong, and this one does not:
 *
 * - `where(f, '==', null)` matches only a document that *stores* `f: null`. The old code also let a
 *   document with no `f` match, which would make `sum()`'s `deleted_at == null` filter accept rows
 *   `append()` wrote — `append()` stamps no `deleted_at` (pinned in `firestore-adapter.test.ts`).
 * - A transaction commits or discards as a unit. The old code had no failure path, so a rolled-back
 *   transaction could not be detected at all.
 *
 * Deliberately not modelled: transaction aborts from a document changing under the transaction
 * (needs two concurrent writers), security rules (they are not in the SDK path at all), and
 * cursors over document ids beyond the `__name__` tiebreak the adapter appends.
 */

export class FakeFirestoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'FakeFirestoreError'
  }
}

type Doc = Record<string, unknown>

interface FakeSnapshot {
  readonly id: string
  readonly exists: boolean
  data(): Doc | undefined
}

export interface WhereClause {
  field: string
  op: string
  value: unknown
}

interface Row {
  id: string
  doc: Doc
}

interface OrderClause {
  field: string
  descending: boolean
}

/** `FieldPath.documentId()` is `{ segments: ['__name__'] }` on the real class; duck-typed so a
 * firebase-admin upgrade cannot silently turn the tiebreak into a field named `undefined`. */
function nameField(field: unknown): string {
  if (typeof field === 'string') {
    return field
  }
  const segments = (field as { segments?: unknown }).segments
  if (Array.isArray(segments) && segments.includes('__name__')) {
    return '__name__'
  }
  throw new FakeFirestoreError('INVALID_FIELD_PATH', `unsupported orderBy/where field: ${String(field)}`)
}

function compare(a: unknown, b: unknown): number {
  if (a === b) {
    return 0
  }
  if (a === null || a === undefined) {
    return b === null || b === undefined ? 0 : -1
  }
  if (b === null || b === undefined) {
    return 1
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b
  }
  const sa = String(a)
  const sb = String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

/** The value a row contributes to an orderBy position; `__name__` is the document id. */
function keyOf(order: OrderClause, row: { id: string; doc: Doc }): unknown {
  return order.field === '__name__' ? row.id : row.doc[order.field]
}

function matches(doc: Doc, clause: WhereClause): boolean {
  const value = doc[clause.field]
  switch (clause.op) {
    case '==':
      return value === clause.value
    case '!=':
      return value !== clause.value
    case 'in':
      return Array.isArray(clause.value) && clause.value.includes(value)
    case '<':
      return value !== undefined && compare(value, clause.value) < 0
    case '<=':
      return value !== undefined && compare(value, clause.value) <= 0
    case '>':
      return value !== undefined && compare(value, clause.value) > 0
    case '>=':
      return value !== undefined && compare(value, clause.value) >= 0
    case 'array-contains':
      return Array.isArray(value) && value.includes(clause.value)
    default:
      throw new FakeFirestoreError('INVALID_OP', `unsupported where op: ${clause.op}`)
  }
}

const RANGE_OPS = new Set(['<', '<=', '>', '>=', '!='])

/**
 * One position of a declared index: a field name, optionally with the direction Firestore stores it
 * in (`ASCENDING` / `DESCENDING` in `firestore.indexes.json`). A bare name means the declaration does
 * not say, and this double serves either direction for it — the index-overview page is explicit that a
 * descending sort needs its own descending index, so an unspecified order must not be guessed at.
 */
export type DeclaredField = string | { field: string; order?: 'ASCENDING' | 'DESCENDING' }
export type DeclaredIndex = readonly DeclaredField[]

function declaredField(entry: DeclaredField): string {
  return typeof entry === 'string' ? entry : entry.field
}

function declaredOrder(entry: DeclaredField): Direction | null {
  if (typeof entry === 'string' || entry.order === undefined) {
    return null
  }
  return entry.order === 'DESCENDING' ? 'desc' : 'asc'
}

type Direction = 'asc' | 'desc'

/**
 * The composite index a query needs, or `null` when single-field indexes can serve it.
 *
 * Shape follows the official index rules (Firestore "Index types in Cloud Firestore", Index
 * properties): an index is defined by the fields used in equality filters, then the fields used in
 * sort orders, then range/inequality fields not already sorted on. Equality fields may sit in the
 * index in any order and in either direction ("Since the query uses an equality (== or in) for the
 * country field, you can use an ascending or descending index mode for this field"). The same page's
 * "Use index merging" section adds the part that matters here: for a query with several equality
 * clauses and an `orderBy`, Firestore merges the per-equality indexes — `category, star_rating` plus
 * `city, star_rating` plus `editors_pick, star_rating` serves all four restaurant queries — so a
 * composite carrying every equality is not automatically required.
 */
export interface RequiredIndexShape {
  /** Display form: the equality fields, then the sorted and ranged fields. */
  fields: string[]
  equalityCount: number
  equalities: string[]
  /** Sorted fields in query order, then range fields not already sorted on. */
  tail: string[]
  /** The direction each `tail` position must be indexed in. */
  tailDirections: Direction[]
  hasRange: boolean
}

export function requiredIndexShape(query: {
  wheres: readonly WhereClause[]
  orders: readonly OrderClause[]
}): RequiredIndexShape | null {
  const equalities: string[] = []
  const ranges: string[] = []
  for (const clause of query.wheres) {
    if (RANGE_OPS.has(clause.op)) {
      ranges.push(clause.field)
    } else {
      equalities.push(clause.field)
    }
  }
  const sorts = query.orders
    .map((order) => ({ field: order.field, direction: (order.descending ? 'desc' : 'asc') as Direction }))
    .filter((sort) => sort.field !== '__name__')
  const equalityList = [...new Set(equalities)]
  // A field the query already pins with `==` needs no separate index position: `where(a == 1)
  // .orderBy(a)` runs off the plain single-field index on `a`, so keeping `a` in the tail would ask
  // for an impossible `[a, a]` index and report a gap that does not exist.
  const tail: string[] = []
  const tailDirections: Direction[] = []
  for (const sort of sorts) {
    if (!tail.includes(sort.field) && !equalityList.includes(sort.field)) {
      tail.push(sort.field)
      tailDirections.push(sort.direction)
    }
  }
  for (const field of ranges) {
    // "By default, inequality clauses apply an ascending sort order based on the field in the
    // inequality clause."
    if (!tail.includes(field) && !equalityList.includes(field)) {
      tail.push(field)
      tailDirections.push('asc')
    }
  }
  if (tail.length === 0) {
    // Equality-only filters, with or without a `__name__` tiebreak: Firestore merges the
    // single-field indexes for these, so no composite is required.
    return null
  }
  if (equalityList.length + tail.length < 2) {
    return null
  }
  return {
    fields: [...equalityList, ...tail],
    equalityCount: equalityList.length,
    equalities: equalityList,
    tail,
    tailDirections,
    hasRange: ranges.length > 0,
  }
}

/**
 * Does a declared index serve the query on its own? The equality part of the need may appear in the
 * index in any order and in either mode; the sorted/ranged part must follow it in the query's own
 * order and in the direction the query sorts in.
 */
export function indexCovers(declared: readonly DeclaredField[], need: RequiredIndexShape): boolean {
  const head = need.equalities
  if (declared.length < head.length + need.tail.length) {
    return false
  }
  const declaredHead = declared.slice(0, head.length).map(declaredField)
  const headMatches =
    head.length === declaredHead.length &&
    head.every((field) => declaredHead.includes(field)) &&
    declaredHead.every((field) => head.includes(field))
  if (!headMatches) {
    return false
  }
  return need.tail.every((field, i) => {
    const entry = declared[head.length + i]
    if (entry === undefined || declaredField(entry) !== field) {
      return false
    }
    const order = declaredOrder(entry)
    return order === null || order === need.tailDirections[i]
  })
}

export type ServeMode =
  /** One declared composite carries the whole query. */
  | 'direct'
  /** Firestore merges one declared index per equality clause (documented for equality + `orderBy`). */
  | 'merged'
  /** The same merge, but the query also carries a range clause; the docs never state this case. */
  | 'merged-with-range'
  /** Nothing declared can serve it: real Firestore fails this query with FAILED_PRECONDITION. */
  | 'none'

export function serveMode(
  declared: readonly DeclaredIndex[],
  need: RequiredIndexShape,
): ServeMode {
  if (declared.some((fields) => indexCovers(fields, need))) {
    return 'direct'
  }
  if (need.equalities.length < 2) {
    return 'none'
  }
  const everyEqualityHasAPartner = need.equalities.every((equality) =>
    declared.some((fields) =>
      indexCovers(fields, {
        fields: [equality, ...need.tail],
        equalityCount: 1,
        equalities: [equality],
        tail: need.tail,
        tailDirections: need.tailDirections,
        hasRange: false,
      }),
    ),
  )
  if (!everyEqualityHasAPartner) {
    return 'none'
  }
  return need.hasRange ? 'merged-with-range' : 'merged'
}

export interface FakeFirestoreOptions {
  /** Composite indexes per collection group, in the shape `firestore.indexes.json` declares. */
  indexes?: Record<string, readonly DeclaredIndex[]>
}

export class FakeFirestore {
  private readonly store = new Map<string, Map<string, Doc>>()
  readonly indexEnforced: boolean
  private readonly indexes: Record<string, readonly DeclaredIndex[]>

  constructor(options: FakeFirestoreOptions = {}) {
    this.indexEnforced = options.indexes !== undefined
    this.indexes = options.indexes ?? {}
  }

  /** Test-side seeding that bypasses the transaction rules, standing in for data another client wrote. */
  seed(collection: string, id: string, doc: Doc): void {
    this.bucket(collection).set(id, structuredClone(doc))
  }

  peek(collection: string, id: string): Doc | null {
    const doc = this.bucket(collection).get(id)
    return doc === undefined ? null : structuredClone(doc)
  }

  collection(name: string): FakeQuery {
    return new FakeQuery(this, name)
  }

  /** @internal */
  bucket(collection: string): Map<string, Doc> {
    let bucket = this.store.get(collection)
    if (bucket === undefined) {
      bucket = new Map()
      this.store.set(collection, bucket)
    }
    return bucket
  }

  /** @internal */
  assertIndexable(collection: string, wheres: readonly WhereClause[], orders: readonly OrderClause[]): void {
    if (!this.indexEnforced) {
      return
    }
    const need = requiredIndexShape({ wheres, orders })
    if (need === null) {
      return
    }
    const declared = this.indexes[collection] ?? []
    const mode = serveMode(declared, need)
    if (mode === 'none') {
      throw new FakeFirestoreError(
        'FAILED_PRECONDITION',
        `The query on ${collection} requires a composite index [${need.fields.join(', ')}], which firestore.indexes.json does not declare.`,
      )
    }
    if (mode === 'merged-with-range') {
      // The documented merge covers equality clauses plus an orderBy. Whether a range clause can ride
      // the same merge is not stated anywhere, so this is not a refusal: refusing here would report
      // gaps that may well work in production. The static gate in `p9/index-coverage.test.ts` lists
      // this bucket separately as "needs console verification".
      return
    }
  }

  async runTransaction<T>(fn: (tx: FakeTransaction) => Promise<T>): Promise<T> {
    const tx = new FakeTransaction(this)
    try {
      const result = await fn(tx)
      tx.applyWrites()
      return result
    } catch (err) {
      tx.discard()
      throw err
    }
  }
}

export class FakeTransaction {
  private writes = 0
  private readonly pending: Array<{ collection: string; id: string; doc: Doc | null }> = []

  constructor(private readonly db: FakeFirestore) {}

  async get(ref: FakeDocumentRef): Promise<FakeSnapshot> {
    if (this.writes > 0) {
      throw new FakeFirestoreError(
        'FAILED_PRECONDITION',
        `read document ${ref.collection}/${ref.id} after query: transactions must read before they write`,
      )
    }
    const doc = this.db.bucket(ref.collection).get(ref.id)
    return {
      id: ref.id,
      exists: doc !== undefined,
      data: () => (doc === undefined ? undefined : structuredClone(doc)),
    }
  }

  set(ref: FakeDocumentRef, doc: Doc): void {
    this.writes += 1
    this.pending.push({ collection: ref.collection, id: ref.id, doc: structuredClone(doc) })
  }

  delete(ref: FakeDocumentRef): void {
    this.writes += 1
    this.pending.push({ collection: ref.collection, id: ref.id, doc: null })
  }

  /** @internal */
  applyWrites(): void {
    for (const write of this.pending) {
      const bucket = this.db.bucket(write.collection)
      if (write.doc === null) {
        bucket.delete(write.id)
      } else {
        bucket.set(write.id, write.doc)
      }
    }
  }

  /** @internal */
  discard(): void {
    this.pending.length = 0
  }
}

export class FakeDocumentRef {
  constructor(
    readonly collection: string,
    readonly id: string,
    private readonly db: FakeFirestore,
  ) {}

  async get(): Promise<FakeSnapshot> {
    const doc = this.db.bucket(this.collection).get(this.id)
    return {
      id: this.id,
      exists: doc !== undefined,
      data: () => (doc === undefined ? undefined : structuredClone(doc)),
    }
  }

  async create(doc: Doc): Promise<void> {
    if (this.db.bucket(this.collection).has(this.id)) {
      throw new FakeFirestoreError('ALREADY_EXISTS', `${this.collection}/${this.id} exists`)
    }
    this.db.bucket(this.collection).set(this.id, structuredClone(doc))
  }

  async set(doc: Doc): Promise<void> {
    this.db.bucket(this.collection).set(this.id, structuredClone(doc))
  }

  async delete(): Promise<void> {
    this.db.bucket(this.collection).delete(this.id)
  }
}

interface QuerySnapshot {
  docs: Array<FakeSnapshot & { ref: FakeDocumentRef }>
}

export class FakeQuery {
  private readonly wheres: WhereClause[] = []
  private readonly orders: OrderClause[] = []
  private after: unknown[] | null = null
  private rowLimit: number | null = null

  constructor(
    private readonly db: FakeFirestore,
    private readonly name: string,
  ) {}

  doc(id?: string): FakeDocumentRef {
    return new FakeDocumentRef(this.name, id ?? randomUUID(), this.db)
  }

  where(field: string, op: string, value: unknown): FakeQuery {
    const next = this.clone()
    next.wheres.push({ field, op, value })
    return next
  }

  orderBy(field: unknown, direction?: string): FakeQuery {
    const next = this.clone()
    next.orders.push({ field: nameField(field), descending: direction === 'desc' })
    return next
  }

  startAfter(...values: unknown[]): FakeQuery {
    const next = this.clone()
    next.after = values
    return next
  }

  limit(n: number): FakeQuery {
    const next = this.clone()
    next.rowLimit = n
    return next
  }

  aggregate(spec: Record<string, unknown>): FakeAggregateQuery {
    return new FakeAggregateQuery(this, spec)
  }

  async get(): Promise<QuerySnapshot> {
    this.db.assertIndexable(this.name, this.wheres, this.orders)
    let rows = [...this.db.bucket(this.name)].map(([id, doc]) => ({ id, doc }))
    for (const clause of this.wheres) {
      rows = rows.filter((row) => matches(row.doc, clause))
    }
    const orders = this.orders
    // One lexicographic pass over every clause, so a tie on the first field is broken by the second
    // exactly as Firestore breaks it. Sorting clause-by-clause in reverse lets each pass re-impose its
    // own tiebreak and quietly contradicts `startAfter`, which is what made a page yield a row twice.
    const compareRows = (a: Row, b: Row): number => {
      for (const order of orders) {
        const byField = compare(keyOf(order, a), keyOf(order, b))
        const signed = order.descending ? -byField : byField
        if (signed !== 0) {
          return signed
        }
      }
      return orders.some((order) => order.field === '__name__') ? 0 : compare(a.id, b.id)
    }
    rows.sort(compareRows)
    if (this.after !== null) {
      const [key, id] = this.after
      const anchor: Row = { id: String(id), doc: {} }
      for (const order of orders) {
        if (order.field !== '__name__') {
          anchor.doc[order.field] = key
        }
      }
      rows = rows.filter((row) => compareRows(row, anchor) > 0)
    }
    const page = this.rowLimit === null ? rows : rows.slice(0, this.rowLimit)
    return {
      docs: page.map(({ id, doc }) => ({
        id,
        ref: new FakeDocumentRef(this.name, id, this.db),
        exists: true,
        data: () => structuredClone(doc),
      })),
    }
  }

  /** @internal */
  clone(): FakeQuery {
    const next = new FakeQuery(this.db, this.name)
    next.wheres.push(...this.wheres)
    next.orders.push(...this.orders)
    next.after = this.after
    next.rowLimit = this.rowLimit
    return next
  }
}

export class FakeAggregateQuery {
  constructor(
    private readonly query: FakeQuery,
    private readonly spec: Record<string, unknown>,
  ) {}

  async get(): Promise<{ data(): Record<string, number> }> {
    const snapshot = await this.query.get()
    const out: Record<string, number> = {}
    for (const [alias, raw] of Object.entries(this.spec)) {
      const field = (raw as { _field?: unknown })._field
      if (typeof field !== 'string') {
        throw new FakeFirestoreError(
          'INTERNAL',
          'fake-firestore: AggregateField.sum() no longer exposes its field name — update the double',
        )
      }
      let total = 0
      for (const doc of snapshot.docs) {
        const value = doc.data()?.[field]
        if (typeof value === 'number') {
          total += value
        }
      }
      out[alias] = total
    }
    return { data: () => out }
  }
}

/** Reads `firestore.indexes.json` into the shape `FakeFirestore` wants, keeping each field's direction. */
export function indexesFromManifest(manifest: {
  indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string; order?: string }> }>
}): Record<string, DeclaredIndex[]> {
  const out: Record<string, DeclaredIndex[]> = {}
  for (const index of manifest.indexes) {
    const fields: DeclaredIndex = index.fields.map((entry) =>
      entry.order === undefined
        ? entry.fieldPath
        : { field: entry.fieldPath, order: entry.order === 'DESCENDING' ? ('DESCENDING' as const) : ('ASCENDING' as const) },
    )
    out[index.collectionGroup] = [...(out[index.collectionGroup] ?? []), fields]
  }
  return out
}
