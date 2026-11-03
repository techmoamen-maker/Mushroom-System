import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { DatabaseSync } from 'node:sqlite'
import { ApiError } from '../errors'
import { CREATED_AT, CREATED_BY, DELETED_AT, REV, UPDATED_AT, UPDATED_BY } from './memory'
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

/**
 * A durable `RepoBackend` that needs no account, no key and no network: one file on this machine.
 *
 * Documents are stored whole in `data` as JSON — the shape `MemoryRepo` holds — so the two are
 * interchangeable and no route can tell them apart. `rev` and `deleted_at` are copied into real
 * columns because every read stamps or filters on them.
 *
 * The behaviour (optimistic concurrency on `rev`, soft-delete visibility, cursor semantics, the
 * integer-only `sum`) is a re-implementation of `memory.ts`, not a fresh design: the suite pins
 * that behaviour, and a second backend that disagrees with it is a regression.
 */

/** SQLite reaches a document field through a JSON path, so a field name must be a plain identifier. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

type Bindable = null | number | bigint | string | Uint8Array

function bind(value: unknown): Bindable {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0
  }
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') {
    return value
  }
  if (value instanceof Uint8Array) {
    return value
  }
  return JSON.stringify(value)
}

function path(field: string): string {
  if (!FIELD_NAME.test(field)) {
    throw ApiError.make('VALIDATION_FAILED', { field, reason: 'not a filterable field name' })
  }
  return `$.${field}`
}

/**
 * `json_extract` gives NULL for both a missing key and a stored null. `json_type` distinguishes
 * them ('null' vs no row), which is what `memory.ts` does with `undefined` vs `null`.
 */
const typeOf = (field: string): string => 'json_type(data, ?)'

interface Clause {
  sql: string
  args: Bindable[]
}

function filterClause(filter: WhereFilter): Clause {
  if (filter.op === 'in') {
    const values = Array.isArray(filter.value) ? filter.value : []
    if (values.length === 0) {
      return { sql: '1 = 0', args: [] }
    }
    return {
      sql: `json_extract(data, ?) IN (${values.map(() => '?').join(', ')})`,
      args: [path(filter.field), ...values.map(bind)],
    }
  }
  if (filter.op === '==') {
    if (filter.value === null || filter.value === undefined) {
      return { sql: "json_type(data, ?) = 'null'", args: [path(filter.field)] }
    }
    return { sql: 'json_extract(data, ?) = ?', args: [path(filter.field), bind(filter.value)] }
  }
  return { sql: `json_extract(data, ?) ${filter.op} ?`, args: [path(filter.field), bind(filter.value)] }
}

/**
 * Everything strictly after the cursor row, in this direction. `compareValues` sorts nulls first
 * ascending and last descending, and SQL's `v > NULL` is never true, so the null side has to be
 * spelled out rather than left to the comparison.
 */
function seekClause(
  sortField: string,
  ascending: boolean,
  cursorValue: unknown,
  cursorId: string,
): Clause {
  const v = 'json_extract(data, ?)'
  const p = path(sortField)
  if (cursorValue === null || cursorValue === undefined) {
    // Nulls tie with each other, so only the id breaks the tie — and in ascending order they are
    // followed by every non-null row.
    return ascending
      ? { sql: `(${v} IS NOT NULL OR (id > ? AND ${typeOf(sortField)} IS NULL))`, args: [p, cursorId, p] }
      : { sql: `(${typeOf(sortField)} IS NULL AND id < ?)`, args: [p, cursorId] }
  }
  const bound = bind(cursorValue)
  return ascending
    ? {
        sql: `(${v} > ? OR (${v} = ? AND id > ?))`,
        args: [p, bound, p, bound, cursorId],
      }
    : {
        // Descending puts every null-valued row after the last non-null one.
        sql: `(${v} < ? OR (${v} = ? AND id < ?) OR ${v} IS NULL)`,
        args: [p, bound, p, bound, cursorId, p],
      }
}

function parseDoc(row: { data: string } | undefined): Record<string, unknown> | null {
  return row === undefined ? null : (JSON.parse(row.data) as Record<string, unknown>)
}

export interface SqliteRepoOptions {
  /** Database file path; `:memory:` gives a throwaway one. Parent directories are created. */
  path?: string
  now?: () => string
  newId?: () => string
}

export class SqliteRepo implements RepoBackend {
  private readonly file: string
  private handle: DatabaseSync | null = null
  private readonly now: () => string
  private readonly newIdFn: () => string
  private readonly active = new AsyncLocalStorage<TxRepo>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: SqliteRepoOptions = {}) {
    this.file = options.path ?? 'data/mushroom.sqlite'
    this.now = options.now ?? (() => new Date().toISOString())
    this.newIdFn = options.newId ?? randomUUID
  }

  /**
   * Opened on first use, never from the constructor: `api/index.ts` builds a default app at module
   * scope, so an eager open would create a database file — and take an exclusive WAL lock — in every
   * test worker that imports it, whether or not that test ever writes.
   */
  private db(): DatabaseSync {
    if (this.handle === null) {
      if (this.file !== ':memory:') {
        mkdirSync(dirname(this.file), { recursive: true })
      }
      const handle = new DatabaseSync(this.file)
      handle.exec('PRAGMA journal_mode = WAL')
      handle.exec('PRAGMA synchronous = NORMAL')
      handle.exec(`
        CREATE TABLE IF NOT EXISTS docs (
          collection TEXT NOT NULL,
          id         TEXT NOT NULL,
          rev        INTEGER NOT NULL,
          deleted_at TEXT,
          data       TEXT NOT NULL,
          PRIMARY KEY (collection, id)
        )
      `)
      this.handle = handle
    }
    return this.handle
  }

  close(): void {
    this.handle?.close()
    this.handle = null
  }

  async get(collection: string, id: string): Promise<Record<string, unknown> | null> {
    return this.read(collection, id)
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
    this.db().prepare('DELETE FROM docs WHERE collection = ? AND id = ?').run(collection, id)
  }

  async list<T = Record<string, unknown>>(
    collection: string,
    options: ListOptions,
  ): Promise<ListResult<T>> {
    const where: string[] = ['collection = ?']
    const args: Bindable[] = [collection]
    if (!options.includeDeleted) {
      where.push('deleted_at IS NULL')
    }
    for (const filter of options.filters) {
      const clause = filterClause(filter)
      where.push(clause.sql)
      args.push(...clause.args)
    }

    if (options.cursor !== null) {
      const decoded = decodeCursor(options.cursor)
      const anchor = this.anchorClause(options.sortField, decoded.k)
      const exists = this.db()
        .prepare(
          `SELECT 1 AS hit FROM docs WHERE ${[...where, anchor.sql, 'id = ?'].join(' AND ')} LIMIT 1`,
        )
        .get(...args, ...anchor.args, decoded.i)
      if (exists === undefined) {
        throw ApiError.make('INVALID_CURSOR')
      }
      const seek = seekClause(options.sortField, options.direction === 'asc', decoded.k, decoded.i)
      where.push(seek.sql)
      args.push(...seek.args)
    }

    const ascending = options.direction === 'asc'
    args.push(path(options.sortField))
    args.push(options.limit + 1)
    const rows = this.db()
      .prepare(
        `SELECT id, data FROM docs WHERE ${where.join(' AND ')}
         ORDER BY json_extract(data, ?) ${ascending ? 'ASC' : 'DESC'}, id ${ascending ? 'ASC' : 'DESC'}
         LIMIT ?`,
      )
      .all(...args) as Array<{ id: string; data: string }>

    const page = rows.slice(0, options.limit)
    const last = page.at(page.length - 1)
    return {
      data: page.map((row) => ({ id: row.id, ...JSON.parse(row.data) })) as T[],
      next_cursor:
        last !== undefined && rows.length > options.limit
          ? encodeCursor(
              (JSON.parse(last.data) as Record<string, unknown>)[options.sortField],
              last.id,
            )
          : null,
    }
  }

  async sum(collection: string, field: string, filters: WhereFilter[]): Promise<number> {
    const where: string[] = ['collection = ?', 'deleted_at IS NULL']
    // Bound by position in the statement text, so the SELECT's path comes before the WHERE's values.
    const args: Bindable[] = [path(field), collection]
    for (const filter of filters) {
      const clause = filterClause(filter)
      where.push(clause.sql)
      args.push(...clause.args)
    }
    const rows = this.db()
      .prepare(`SELECT json_extract(data, ?) AS v FROM docs WHERE ${where.join(' AND ')}`)
      .all(...args) as Array<{ v: unknown }>
    let total = 0
    for (const row of rows) {
      if (typeof row.v !== 'number' || !Number.isInteger(row.v)) {
        throw new Error(`sum expects an integer number in ${collection}.${field}`)
      }
      total += row.v
    }
    return total
  }

  async transaction<T>(fn: (tx: TxRepo) => Promise<T>): Promise<T> {
    const joined = this.active.getStore()
    if (joined !== undefined) {
      return fn(joined)
    }
    return this.serialize(() => {
      this.db().exec('BEGIN IMMEDIATE')
      const tx = new SqliteTx(this)
      let started: Promise<T>
      try {
        started = this.active.run(tx, () => fn(tx))
      } catch (error) {
        this.db().exec('ROLLBACK')
        throw error
      }
      return started.then(
        (value) => {
          this.db().exec('COMMIT')
          return value
        },
        (error: unknown) => {
          this.db().exec('ROLLBACK')
          throw error
        },
      )
    })
  }

  /**
   * `node:sqlite` is synchronous and a single connection cannot hold two open transactions, so
   * transactions run one at a time, in the order they were asked for.
   */
  private serialize<R>(run: () => Promise<R>): Promise<R> {
    const next = this.queue.then(run, run)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  read(collection: string, id: string): Record<string, unknown> | null {
    return parseDoc(
      this.db()
        .prepare('SELECT data FROM docs WHERE collection = ? AND id = ?')
        .get(collection, id) as { data: string } | undefined,
    )
  }

  private anchorClause(sortField: string, cursorValue: unknown): Clause {
    if (cursorValue === null || cursorValue === undefined) {
      return { sql: `${typeOf(sortField)} IS NULL`, args: [path(sortField)] }
    }
    return { sql: 'json_extract(data, ?) IS ?', args: [path(sortField), bind(cursorValue)] }
  }

  insert(collection: string, id: string, doc: Record<string, unknown>): void {
    try {
      this.db()
        .prepare('INSERT INTO docs (collection, id, rev, deleted_at, data) VALUES (?, ?, ?, ?, ?)')
        .run(
          collection,
          id,
          doc[REV] as number,
          (doc[DELETED_AT] as string | null | undefined) ?? null,
          JSON.stringify(doc),
        )
    } catch (error) {
      if (String((error as Error).message).includes('UNIQUE constraint failed')) {
        throw ApiError.make('CONFLICT_VERSION', { field: 'id', reason: 'document id already exists' })
      }
      throw error
    }
  }

  write(
    collection: string,
    id: string,
    doc: Record<string, unknown>,
    expectedRev: number,
  ): boolean {
    return this.db()
      .prepare('UPDATE docs SET rev = ?, deleted_at = ?, data = ? WHERE collection = ? AND id = ? AND rev = ?')
      .run(
        doc[REV] as number,
        (doc[DELETED_AT] as string | null | undefined) ?? null,
        JSON.stringify(doc),
        collection,
        id,
        expectedRev,
      ).changes > 0
  }

  stamp(): { now: string; newId: () => string } {
    return { now: this.now(), newId: this.newIdFn }
  }
}

class SqliteTx implements TxRepo {
  constructor(private readonly repo: SqliteRepo) {}

  async get(collection: string, id: string): Promise<Record<string, unknown> | null> {
    return this.repo.read(collection, id)
  }

  async create(collection: string, input: CreateInput): Promise<Record<string, unknown>> {
    const { now, newId } = this.repo.stamp()
    const id = input.id ?? newId()
    const doc: Record<string, unknown> = {
      ...structuredClone(input.data),
      [CREATED_AT]: now,
      [CREATED_BY]: input.actor,
      [UPDATED_AT]: now,
      [UPDATED_BY]: input.actor,
      [REV]: 1,
      [DELETED_AT]: null,
    }
    this.repo.insert(collection, id, doc)
    return structuredClone(doc)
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
    return this.applyUpdate(collection, id, patch, expectedRev, actor, null)
  }

  async softDelete(
    collection: string,
    id: string,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return this.applyUpdate(collection, id, {}, expectedRev, actor, this.repo.stamp().now)
  }

  private applyUpdate(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
    deletedAt: string | null,
  ): Record<string, unknown> {
    const current = this.repo.read(collection, id)
    if (current === null) {
      throw ApiError.make('NOT_FOUND', { field: 'id' })
    }
    if (current[REV] !== expectedRev) {
      throw ApiError.make('CONFLICT_VERSION', { field: 'rev', current_rev: current[REV] })
    }
    const { now } = this.repo.stamp()
    const next: Record<string, unknown> = {
      ...structuredClone(current),
      ...structuredClone(patch),
      [UPDATED_AT]: now,
      [UPDATED_BY]: actor,
      [REV]: expectedRev + 1,
      [DELETED_AT]: deletedAt,
    }
    if (!this.repo.write(collection, id, next, expectedRev)) {
      throw ApiError.make('CONFLICT_VERSION', { field: 'rev', current_rev: current[REV] })
    }
    return structuredClone(next)
  }
}
