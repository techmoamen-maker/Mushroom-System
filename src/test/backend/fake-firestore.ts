import type { Firestore } from 'firebase-admin/firestore'

/**
 * The smallest Firestore double that can catch the two production-only defects in
 * `api/lib/repo/firestore.ts`: a read issued after a write inside one transaction
 * (the Admin SDK rejects it with FAILED_PRECONDITION) and tombstone handling in
 * `list`/`sum`. It supports the subset the adapter actually calls.
 */

type Row = Record<string, unknown>
type Op = '==' | 'in' | '<' | '<=' | '>' | '>='

interface Filter {
  field: string
  op: Op
  value: unknown
}

interface Order {
  field: string | object
  direction: 'asc' | 'desc'
}

type Snapshot = { exists: boolean; id: string; data: () => Row | undefined }

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : -1
  if (b === null || b === undefined) return 1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const sa = String(a)
  const sb = String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

function matches(row: Row, filter: Filter): boolean {
  const value = row[filter.field]
  switch (filter.op) {
    case '==':
      return filter.value === null
        ? value === null || value === undefined
        : value === filter.value
    case 'in':
      return Array.isArray(filter.value) && filter.value.includes(value)
    case '<':
      return compare(value, filter.value) < 0
    case '<=':
      return compare(value, filter.value) <= 0
    case '>':
      return compare(value, filter.value) > 0
    case '>=':
      return compare(value, filter.value) >= 0
  }
}

export class FakeDb {
  readonly data = new Map<string, Map<string, Row>>()

  bucket(collection: string): Map<string, Row> {
    let bucket = this.data.get(collection)
    if (bucket === undefined) {
      bucket = new Map()
      this.data.set(collection, bucket)
    }
    return bucket
  }

  collection(name: string): FakeCollection {
    return new FakeCollection(this, name)
  }

  async runTransaction<T>(fn: (tx: FakeTransaction) => Promise<T>): Promise<T> {
    const tx = new FakeTransaction()
    const result = await fn(tx)
    tx.commit()
    return result
  }

  seed(collection: string, id: string, row: Row): void {
    this.bucket(collection).set(id, structuredClone(row))
  }

  read(collection: string, id: string): Row | undefined {
    const row = this.bucket(collection).get(id)
    return row === undefined ? undefined : structuredClone(row)
  }
}

export class FakeTransaction {
  private readonly writes: Array<{ ref: FakeDocRef; doc: Row | null }> = []

  async get(ref: FakeDocRef): Promise<Snapshot> {
    if (this.writes.length > 0) {
      throw new Error(
        'FAILED_PRECONDITION: Firestore transactions require all reads to be executed before all writes.',
      )
    }
    return ref.snapshot()
  }

  set(ref: FakeDocRef, doc: Row): void {
    this.writes.push({ ref, doc: structuredClone(doc) })
  }

  delete(ref: FakeDocRef): void {
    this.writes.push({ ref, doc: null })
  }

  commit(): void {
    for (const write of this.writes) {
      if (write.doc === null) write.ref.db.bucket(write.ref.collection).delete(write.ref.id)
      else write.ref.db.bucket(write.ref.collection).set(write.ref.id, write.doc)
    }
  }
}

export class FakeDocRef {
  constructor(
    readonly db: FakeDb,
    readonly collection: string,
    readonly id: string,
  ) {}

  async get(): Promise<Snapshot> {
    return this.snapshot()
  }

  snapshot(): Snapshot {
    const row = this.db.bucket(this.collection).get(this.id)
    return {
      exists: row !== undefined,
      id: this.id,
      data: () => (row === undefined ? undefined : structuredClone(row)),
    }
  }

  async create(doc: Row): Promise<void> {
    if (this.db.bucket(this.collection).has(this.id)) {
      throw new Error('ALREADY_EXISTS')
    }
    this.db.bucket(this.collection).set(this.id, structuredClone(doc))
  }

  async set(doc: Row): Promise<void> {
    this.db.bucket(this.collection).set(this.id, structuredClone(doc))
  }

  async delete(): Promise<void> {
    this.db.bucket(this.collection).delete(this.id)
  }
}

export class FakeQuery {
  constructor(
    readonly db: FakeDb,
    readonly name: string,
    private readonly filters: Filter[],
    private readonly orders: Order[],
    private readonly after: { key: unknown; id: string } | undefined,
    private readonly max: number | undefined,
  ) {}

  where(field: string, op: Op, value: unknown): FakeQuery {
    return new FakeQuery(this.db, this.name, [...this.filters, { field, op, value }], this.orders, this.after, this.max)
  }

  orderBy(field: string | object, direction: 'asc' | 'desc' = 'asc'): FakeQuery {
    return new FakeQuery(this.db, this.name, this.filters, [...this.orders, { field, direction }], this.after, this.max)
  }

  startAfter(key: unknown, id: string): FakeQuery {
    return new FakeQuery(this.db, this.name, this.filters, this.orders, { key, id }, this.max)
  }

  limit(value: number): FakeQuery {
    return new FakeQuery(this.db, this.name, this.filters, this.orders, this.after, value)
  }

  private fieldValue(row: Row, field: string | object, id: string): unknown {
    return typeof field === 'string' ? row[field] : id
  }

  async get(): Promise<{ docs: Snapshot[] }> {
    let rows = [...this.db.bucket(this.name).entries()].map(([id, row]) => ({ id, row }))
    rows = rows.filter(({ row }) => this.filters.every((filter) => matches(row, filter)))
    for (const order of [...this.orders].reverse()) {
      rows.sort((a, b) => {
        const av = this.fieldValue(a.row, order.field, a.id)
        const bv = this.fieldValue(b.row, order.field, b.id)
        const by = compare(av, bv)
        const ordered = order.direction === 'asc' ? by : -by
        if (ordered !== 0) return ordered
        const byId = a.id < b.id ? -1 : a.id > b.id ? 1 : 0
        return order.direction === 'asc' ? byId : -byId
      })
    }
    if (this.after !== undefined) {
      const cursor = this.after
      const head = this.orders[0]
      const direction = head?.direction ?? 'asc'
      const field = head?.field ?? 'id'
      rows = rows.filter(({ id, row }) => {
        const by = compare(this.fieldValue(row, field, id), cursor.key)
        const ordered = direction === 'asc' ? by : -by
        if (ordered !== 0) return ordered > 0
        const byId = id < cursor.id ? -1 : id > cursor.id ? 1 : 0
        return (direction === 'asc' ? byId : -byId) > 0
      })
    }
    if (this.max !== undefined) rows = rows.slice(0, this.max)
    return {
      docs: rows.map(({ id, row }) => ({ exists: true, id, data: () => structuredClone(row) })),
    }
  }

  aggregate(spec: Record<string, { _field?: string | { toString(): string } }>): {
    get: () => Promise<{ data: () => Record<string, number> }>
  } {
    const out: Record<string, number> = {}
    for (const [name, field] of Object.entries(spec)) {
      const path = typeof field._field === 'string' ? field._field : String(field._field)
      let total = 0
      for (const row of this.db.bucket(this.name).values()) {
        if (!this.filters.every((filter) => matches(row, filter))) continue
        const value = row[path]
        if (typeof value === 'number') total += value
      }
      out[name] = total
    }
    return { get: async () => ({ data: () => ({ ...out }) }) }
  }
}

export class FakeCollection extends FakeQuery {
  constructor(db: FakeDb, name: string) {
    super(db, name, [], [], undefined, undefined)
  }

  doc(id?: string): FakeDocRef {
    return new FakeDocRef(this.db, this.name, id ?? `auto-${this.db.bucket(this.name).size + 1}`)
  }
}

export function fakeFirestore(db: FakeDb): Firestore {
  return db as unknown as Firestore
}
