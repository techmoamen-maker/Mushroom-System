import type {
  DocumentData,
  DocumentReference,
  Firestore,
  Query,
  Transaction,
} from 'firebase-admin/firestore'
import { AggregateField, FieldPath } from 'firebase-admin/firestore'
import { ApiError } from '../errors'
import { getFirestoreDb } from '../firebase-admin'
import {
  decodeCursor,
  encodeCursor,
  type CreateInput,
  type ListOptions,
  type ListResult,
  type RepoBackend,
  type TxRepo,
  type WhereFilter,
} from './repo'

const DELETED_AT = 'deleted_at'
const REV = 'rev'
const CREATED_AT = 'created_at'
const CREATED_BY = 'created_by'
const UPDATED_AT = 'updated_at'
const UPDATED_BY = 'updated_by'

export interface FirestoreRepoOptions {
  db?: Firestore
  now?: () => string
}

export class FirestoreRepo implements RepoBackend {
  readonly db: Firestore
  private readonly now: () => string

  constructor(options: FirestoreRepoOptions = {}) {
    this.db = options.db ?? getFirestoreDb()
    this.now = options.now ?? (() => new Date().toISOString())
  }

  ref(collection: string, id: string): DocumentReference {
    return this.db.collection(collection).doc(id)
  }

  autoRef(collection: string): DocumentReference {
    return this.db.collection(collection).doc()
  }

  nowString(): string {
    return this.now()
  }

  private applyFilters(query: Query, filters: WhereFilter[]): Query {
    let out = query
    for (const filter of filters) {
      out = out.where(filter.field, filter.op, filter.value)
    }
    return out
  }

  private orderedQuery(
    collection: string,
    options: ListOptions,
    after?: { key: unknown; id: string },
  ): Query {
    let query: Query = this.applyFilters(this.db.collection(collection), options.filters)
    query = query.orderBy(options.sortField as string, options.direction)
    query = query.orderBy(FieldPath.documentId(), options.direction)
    if (after !== undefined) {
      query = query.startAfter(after.key, after.id)
    }
    query = query.limit(options.limit)
    return query
  }

  async get(collection: string, id: string): Promise<Record<string, unknown> | null> {
    const snapshot = await this.ref(collection, id).get()
    if (!snapshot.exists) {
      return null
    }
    return snapshot.data() as Record<string, unknown>
  }

  async create(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    return this.db.runTransaction(async (fsTx) => {
      return this.runCreate(fsTx, collection, input)
    })
  }

  private async runCreate(
    fsTx: Transaction,
    collection: string,
    input: CreateInput,
  ): Promise<Record<string, unknown>> {
    const ref =
      input.id === undefined ? this.autoRef(collection) : this.ref(collection, input.id)
    const snapshot = await fsTx.get(ref)
    if (snapshot.exists) {
      throw ApiError.make('CONFLICT_VERSION', { field: 'id', reason: 'document id already exists' })
    }
    const doc = stampNew(input.data, input.actor, this.now())
    fsTx.set(ref, doc)
    return doc
  }

  async append(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    const doc: DocumentData = {
      ...input.data,
      [CREATED_AT]: this.now(),
      [CREATED_BY]: input.actor,
    }
    const ref = input.id === undefined ? this.autoRef(collection) : this.ref(collection, input.id)
    await ref.create(doc)
    return doc as Record<string, unknown>
  }

  async update(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return this.db.runTransaction(async (fsTx) => {
      return this.runUpdate(fsTx, collection, id, patch, expectedRev, actor)
    })
  }

  private async runUpdate(
    fsTx: Transaction,
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    const ref = this.ref(collection, id)
    const snapshot = await fsTx.get(ref)
    if (!snapshot.exists) {
      throw ApiError.make('NOT_FOUND', { field: 'id' })
    }
    const current = snapshot.data() ?? {}
    if (current[REV] !== expectedRev) {
      throw ApiError.make('CONFLICT_VERSION', { field: 'rev', current_rev: current[REV] })
    }
    const next = stampUpdate(current, patch, expectedRev, actor, this.now())
    fsTx.set(ref, next)
    return next
  }

  async softDelete(
    collection: string,
    id: string,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return this.update(collection, id, { [DELETED_AT]: this.now() }, expectedRev, actor)
  }

  async hardDelete(collection: string, id: string): Promise<void> {
    await this.ref(collection, id).delete()
  }

  async list<T = Record<string, unknown>>(
    collection: string,
    options: ListOptions,
  ): Promise<ListResult<T>> {
    let after: { key: unknown; id: string } | undefined
    if (options.cursor !== null) {
      const decoded = decodeCursor(options.cursor)
      after = { key: decoded.k, id: decoded.i }
    }
    // Tombstones are dropped here rather than with `where('deleted_at','==',null)`: that
    // equality would force a composite index for every collection × sort field, which the
    // plan's fixed index manifest does not carry. The scan stops as soon as `limit` live
    // rows are collected, so only pages that are mostly tombstones cost an extra read.
    const rows: Array<{ id: string; data: Record<string, unknown> }> = []
    for (;;) {
      const docs = (await this.orderedQuery(collection, options, after).get()).docs
      let cursorRow: { id: string; data: Record<string, unknown> } | null = null
      for (const doc of docs) {
        const data = doc.data() as Record<string, unknown>
        if (options.includeDeleted || data[DELETED_AT] == null) {
          rows.push({ id: doc.id, data })
          cursorRow = { id: doc.id, data }
          if (rows.length === options.limit) {
            break
          }
        }
      }
      if (rows.length === options.limit && cursorRow !== null) {
        return {
          data: rows.map((row) => ({ id: row.id, ...row.data }) as T),
          next_cursor: encodeCursor(cursorRow.data[options.sortField], cursorRow.id),
        }
      }
      const last = docs.at(docs.length - 1)
      if (last === undefined || docs.length < options.limit) {
        return {
          data: rows.map((row) => ({ id: row.id, ...row.data }) as T),
          next_cursor: null,
        }
      }
      after = { key: (last.data() as Record<string, unknown>)[options.sortField], id: last.id }
    }
  }

  async sum(collection: string, field: string, filters: WhereFilter[]): Promise<number> {
    const query = this.applyFilters(this.db.collection(collection), [
      ...filters,
      { field: DELETED_AT, op: '==', value: null },
    ])
    const snapshot = await query.aggregate({ total: AggregateField.sum(field) }).get()
    const data = snapshot.data()
    const total = data['total']
    return typeof total === 'number' ? total : 0
  }

  async transaction<T>(fn: (tx: TxRepo) => Promise<T>): Promise<T> {
    return this.db.runTransaction(async (fsTx) => {
      const tx = new FirestoreTx(this, fsTx)
      const result = await fn(tx)
      tx.flush()
      return result
    })
  }
}

interface Mutation {
  collection: string
  id: string
  doc: Record<string, unknown>
}

class FirestoreTx implements TxRepo {
  private readonly mutations = new Map<string, Mutation>()

  constructor(
    private readonly repo: FirestoreRepo,
    private readonly fsTx: Transaction,
  ) {}

  private buffered(collection: string, id: string): Record<string, unknown> | undefined {
    return this.mutations.get(`${collection}/${id}`)?.doc
  }

  async get(collection: string, id: string): Promise<Record<string, unknown> | null> {
    const pending = this.buffered(collection, id)
    if (pending !== undefined) {
      return pending
    }
    const snapshot = await this.fsTx.get(this.repo.ref(collection, id))
    if (!snapshot.exists) {
      return null
    }
    return snapshot.data() as Record<string, unknown>
  }

  async create(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    const ref =
      input.id === undefined ? this.repo.autoRef(collection) : this.repo.ref(collection, input.id)
    if (this.buffered(collection, ref.id) !== undefined) {
      throw ApiError.make('CONFLICT_VERSION', {
        field: 'id',
        reason: 'duplicate id inside one transaction',
      })
    }
    const snapshot = await this.fsTx.get(ref)
    if (snapshot.exists) {
      throw ApiError.make('CONFLICT_VERSION', { field: 'id', reason: 'document id already exists' })
    }
    const doc = stampNew(input.data, input.actor, this.repo.nowString())
    this.mutations.set(`${collection}/${ref.id}`, { collection, id: ref.id, doc })
    return doc
  }

  async append(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    return this.create(collection, input)
  }

  async update(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    const current = await this.get(collection, id)
    if (current === null) {
      throw ApiError.make('NOT_FOUND', { field: 'id' })
    }
    if (current[REV] !== expectedRev) {
      throw ApiError.make('CONFLICT_VERSION', { field: 'rev', current_rev: current[REV] })
    }
    const next = stampUpdate(current, patch, expectedRev, actor, this.repo.nowString())
    this.mutations.set(`${collection}/${id}`, { collection, id, doc: next })
    return next
  }

  async softDelete(
    collection: string,
    id: string,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return this.update(
      collection,
      id,
      { [DELETED_AT]: this.repo.nowString() },
      expectedRev,
      actor,
    )
  }

  /** Apply every buffered mutation. Called once the callback has completed, so all reads happen
   * before the first write stream write (a Firestore transaction requirement). */
  flush(): void {
    for (const mutation of this.mutations.values()) {
      this.fsTx.set(this.repo.ref(mutation.collection, mutation.id), mutation.doc)
    }
  }
}

function stampNew(
  data: Record<string, unknown>,
  actor: string,
  now: string,
): Record<string, unknown> {
  return {
    ...data,
    [CREATED_AT]: now,
    [CREATED_BY]: actor,
    [UPDATED_AT]: now,
    [UPDATED_BY]: actor,
    [REV]: 1,
    [DELETED_AT]: null,
  }
}

function stampUpdate(
  current: DocumentData,
  patch: Record<string, unknown>,
  expectedRev: number,
  actor: string,
  now: string,
): Record<string, unknown> {
  return {
    ...current,
    ...patch,
    [UPDATED_AT]: now,
    [UPDATED_BY]: actor,
    [REV]: expectedRev + 1,
  }
}
