import { randomUUID } from 'node:crypto'
import { ApiError } from '../errors'
import {
  decodeCursor,
  encodeCursor,
  type CreateInput,
  type Direction,
  type ListOptions,
  type ListResult,
  type RepoBackend,
  type TxRepo,
  type WhereFilter,
} from './repo'

export const DELETED_AT = 'deleted_at'
export const REV = 'rev'
export const CREATED_AT = 'created_at'
export const CREATED_BY = 'created_by'
export const UPDATED_AT = 'updated_at'
export const UPDATED_BY = 'updated_by'

type Store = Map<string, Map<string, Record<string, unknown>>>

export interface MemoryRepoOptions {
  now?: () => string
  newId?: () => string
}

function clone(value: Record<string, unknown>): Record<string, unknown> {
  return structuredClone(value)
}

function compareValues(a: unknown, b: unknown): number {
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

function matchesFilter(doc: Record<string, unknown>, filter: WhereFilter): boolean {
  const value = doc[filter.field]
  switch (filter.op) {
    case '==':
      return value === filter.value
    case 'in':
      return Array.isArray(filter.value) && filter.value.includes(value)
    case '<':
      return value !== null && value !== undefined && compareValues(value, filter.value) < 0
    case '<=':
      return value !== null && value !== undefined && compareValues(value, filter.value) <= 0
    case '>':
      return value !== null && value !== undefined && compareValues(value, filter.value) > 0
    case '>=':
      return value !== null && value !== undefined && compareValues(value, filter.value) >= 0
    default: {
      const exhaustive: never = filter.op
      throw new Error(`unsupported filter op: ${String(exhaustive)}`)
    }
  }
}

function passes(doc: Record<string, unknown>, filters: WhereFilter[]): boolean {
  return filters.every((filter) => matchesFilter(doc, filter))
}

function isDeleted(doc: Record<string, unknown>): boolean {
  return doc[DELETED_AT] !== null && doc[DELETED_AT] !== undefined
}

interface Mutation {
  collection: string
  id: string
  doc: Record<string, unknown>
}

export class MemoryRepo implements RepoBackend {
  private readonly store: Store = new Map()
  private readonly now: () => string
  private readonly newIdFn: () => string

  constructor(options: MemoryRepoOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString())
    this.newIdFn = options.newId ?? randomUUID
  }

  isNow(): string {
    return this.now()
  }

  generateId(): string {
    return this.newIdFn()
  }

  private bucket(collection: string): Map<string, Record<string, unknown>> {
    let bucket = this.store.get(collection)
    if (bucket === undefined) {
      bucket = new Map()
      this.store.set(collection, bucket)
    }
    return bucket
  }

  getRaw(collection: string, id: string): Record<string, unknown> | null {
    const doc = this.bucket(collection).get(id)
    return doc === undefined ? null : doc
  }

  commitMutation(mutation: Mutation): void {
    this.bucket(mutation.collection).set(mutation.id, mutation.doc)
  }

  async get(collection: string, id: string): Promise<Record<string, unknown> | null> {
    const doc = this.getRaw(collection, id)
    return doc === null ? null : clone(doc)
  }

  async create(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    return this.transaction((tx) => tx.create(collection, input))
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
    return this.transaction((tx) => tx.update(collection, id, patch, expectedRev, actor))
  }

  async softDelete(
    collection: string,
    id: string,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return this.transaction((tx) => tx.softDelete(collection, id, expectedRev, actor))
  }

  async hardDelete(collection: string, id: string): Promise<void> {
    this.bucket(collection).delete(id)
  }

  async list<T = Record<string, unknown>>(
    collection: string,
    options: ListOptions,
  ): Promise<ListResult<T>> {
    const direction: Direction = options.direction
    const entries: Array<{ id: string; doc: Record<string, unknown> }> = []
    for (const [id, doc] of this.bucket(collection)) {
      if (!options.includeDeleted && isDeleted(doc)) {
        continue
      }
      entries.push({ id, doc })
    }
    const filtered = entries.filter(({ doc }) => passes(doc, options.filters))
    filtered.sort((a, b) => {
      const byField = compareValues(a.doc[options.sortField], b.doc[options.sortField])
      const ordered = direction === 'asc' ? byField : -byField
      if (ordered !== 0) {
        return ordered
      }
      const byId = a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      return direction === 'asc' ? byId : -byId
    })
    let start = 0
    if (options.cursor !== null) {
      const decoded = decodeCursor(options.cursor)
      start = filtered.findIndex(
        (entry) =>
          compareValues(entry.doc[options.sortField], decoded.k) === 0 && entry.id === decoded.i,
      )
      if (start === -1) {
        throw ApiError.make('INVALID_CURSOR')
      }
      start += 1
    }
    const page = filtered.slice(start, start + options.limit)
    const last = page.at(page.length - 1)
    const hasMore = start + options.limit < filtered.length
    return {
      data: page.map(({ id, doc }) => ({ id, ...clone(doc) })) as T[],
      next_cursor:
        last !== undefined && hasMore ? encodeCursor(last.doc[options.sortField], last.id) : null,
    }
  }

  async sum(collection: string, field: string, filters: WhereFilter[]): Promise<number> {
    let total = 0
    for (const [, doc] of this.bucket(collection)) {
      if (isDeleted(doc)) {
        continue
      }
      if (!passes(doc, filters)) {
        continue
      }
      const value = doc[field]
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        throw new Error(`sum expects an integer number in ${collection}.${field}`)
      }
      total += value
    }
    return total
  }

  async transaction<T>(fn: (tx: TxRepo) => Promise<T>): Promise<T> {
    const tx = new MemoryTx(this)
    const result = await fn(tx)
    tx.commitInto(this)
    return result
  }

  snapshot(): Record<string, Record<string, Record<string, unknown>>> {
    const out: Record<string, Record<string, Record<string, unknown>>> = {}
    for (const [collection, bucket] of this.store) {
      out[collection] = {}
      for (const [id, doc] of bucket) {
        out[collection][id] = clone(doc)
      }
    }
    return out
  }
}

class MemoryTx implements TxRepo {
  private readonly mutations = new Map<string, Mutation>()

  constructor(private readonly repo: MemoryRepo) {}

  private readThrough(collection: string, id: string): Record<string, unknown> | null {
    const key = `${collection}/${id}`
    const buffered = this.mutations.get(key)
    if (buffered !== undefined) {
      return clone(buffered.doc)
    }
    return this.repo.getRaw(collection, id)
  }

  get(collection: string, id: string): Promise<Record<string, unknown> | null> {
    const doc = this.readThrough(collection, id)
    return Promise.resolve(doc === null ? null : clone(doc))
  }

  create(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    const id = input.id ?? this.repo.generateId()
    const key = `${collection}/${id}`
    if (this.mutations.has(key)) {
      return Promise.reject(ApiError.make('CONFLICT_VERSION', {
        field: 'id',
        reason: 'duplicate id inside one transaction',
      }))
    }
    if (this.repo.getRaw(collection, id) !== null) {
      return Promise.reject(ApiError.make('CONFLICT_VERSION', {
        field: 'id',
        reason: 'document id already exists',
      }))
    }
    const doc = this.stampNewDoc(input.data, input.actor)
    this.mutations.set(key, { collection, id, doc })
    return Promise.resolve(clone(doc))
  }

  append(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    return this.create(collection, input)
  }

  update(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return Promise.resolve(this.applyUpdate(collection, id, patch, expectedRev, actor, null))
  }

  softDelete(
    collection: string,
    id: string,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return Promise.resolve(
      this.applyUpdate(collection, id, {}, expectedRev, actor, this.repo.isNow()),
    )
  }

  commitInto(repo: MemoryRepo): void {
    for (const mutation of this.mutations.values()) {
      repo.commitMutation(mutation)
    }
  }

  private stampNewDoc(
    data: Record<string, unknown>,
    actor: string,
  ): Record<string, unknown> {
    const now = this.repo.isNow()
    return {
      ...clone(data),
      [CREATED_AT]: now,
      [CREATED_BY]: actor,
      [UPDATED_AT]: now,
      [UPDATED_BY]: actor,
      [REV]: 1,
      [DELETED_AT]: null,
    }
  }

  private stampUpdateDoc(
    current: Record<string, unknown>,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
    deletedAt: string | null,
  ): Record<string, unknown> {
    return {
      ...clone(current),
      ...clone(patch),
      [UPDATED_AT]: this.repo.isNow(),
      [UPDATED_BY]: actor,
      [REV]: expectedRev + 1,
      [DELETED_AT]: deletedAt,
    }
  }

  private applyUpdate(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
    deletedAt: string | null,
  ): Record<string, unknown> {
    const key = `${collection}/${id}`
    const current = this.readThrough(collection, id)
    if (current === null) {
      throw ApiError.make('NOT_FOUND', { field: 'id' })
    }
    if (current[REV] !== expectedRev) {
      throw ApiError.make('CONFLICT_VERSION', { field: 'rev', current_rev: current[REV] })
    }
    const next = this.stampUpdateDoc(current, patch, expectedRev, actor, deletedAt)
    this.mutations.set(key, { collection, id, doc: next })
    return clone(next)
  }
}
