import { ApiError } from '../errors'

export type Direction = 'asc' | 'desc'

export type WhereOp = '==' | 'in' | '<=' | '<' | '>' | '>='

export interface WhereFilter {
  field: string
  op: WhereOp
  value: unknown
}

export interface ListOptions {
  limit: number
  cursor: string | null
  sortField: string
  direction: Direction
  filters: WhereFilter[]
  includeDeleted: boolean
}

export interface ListResult<T> {
  data: T[]
  next_cursor: string | null
}

export interface CreateInput {
  id?: string
  data: Record<string, unknown>
  actor: string
}

export interface RepoBackend {
  get(collection: string, id: string): Promise<Record<string, unknown> | null>
  create(collection: string, input: CreateInput): Promise<Record<string, unknown>>
  append(collection: string, input: CreateInput): Promise<Record<string, unknown>>
  update(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>>
  softDelete(collection: string, id: string, expectedRev: number, actor: string): Promise<Record<string, unknown>>
  hardDelete(collection: string, id: string): Promise<void>
  list<T = Record<string, unknown>>(collection: string, options: ListOptions): Promise<ListResult<T>>
  sum(collection: string, field: string, filters: WhereFilter[]): Promise<number>
  transaction<T>(fn: (tx: TxRepo) => Promise<T>): Promise<T>
}

export interface TxRepo {
  get(collection: string, id: string): Promise<Record<string, unknown> | null>
  create(collection: string, input: CreateInput): Promise<Record<string, unknown>>
  append(collection: string, input: CreateInput): Promise<Record<string, unknown>>
  update(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
    expectedRev: number,
    actor: string,
  ): Promise<Record<string, unknown>>
  softDelete(collection: string, id: string, expectedRev: number, actor: string): Promise<Record<string, unknown>>
}

export function encodeCursor(sortValue: unknown, docId: string): string {
  const payload = { v: 1, k: sortValue, i: docId }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

export interface DecodedCursor {
  v: number
  k: unknown
  i: string
}

export function decodeCursor(cursor: string): DecodedCursor {
  let parsed: unknown
  try {
    const json = Buffer.from(cursor, 'base64url').toString('utf8')
    parsed = JSON.parse(json)
  } catch {
    throw ApiError.make('INVALID_CURSOR')
  }
  const candidate = parsed as {
    v?: unknown
    k?: unknown
    i?: unknown
  }
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    candidate.v !== 1 ||
    candidate.i === undefined ||
    typeof candidate.i !== 'string' ||
    candidate.k === undefined
  ) {
    throw ApiError.make('INVALID_CURSOR')
  }
  return { v: 1, k: candidate.k, i: candidate.i }
}
