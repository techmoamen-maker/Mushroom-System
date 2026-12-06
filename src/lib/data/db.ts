import Dexie, { type EntityTable, type Table } from 'dexie'

export interface CachedRecord {
  /** `${collection}/${id}` so one table serves every collection. */
  key: string
  collection: string
  id: string
  data: Record<string, unknown>
  rev: number | null
  updated_at: string | null
  deleted_at: string | null
}

export type OutboxOp = 'create' | 'update' | 'delete'

export interface OutboxRow {
  seq?: number
  id: string
  collection: string
  op: OutboxOp
  doc_id: string
  payload: Record<string, unknown> | null
  if_match: number | null
  /** Persisted so a retry can never create the record twice. */
  idempotency_key: string
  /** The pre-write cache state, used to roll back a rejected write. */
  base_doc: Record<string, unknown> | null
  attempts: number
  next_retry_at: number
  state: 'pending' | 'failed' | 'discarded'
  error_code: string | null
  error_message: string | null
}

export interface MetaRow {
  key: string
  value: string
}

export class MushroomDb extends Dexie {
  docs!: EntityTable<CachedRecord, 'key'>
  outbox!: Table<OutboxRow, number>
  meta!: EntityTable<MetaRow, 'key'>

  constructor(name = 'mushroom') {
    super(name)
    this.version(1).stores({
      docs: '&key, collection, updated_at',
      outbox: '++seq, &id, collection, state, next_retry_at',
      meta: '&key',
    })
  }
}

export function recordKey(collection: string, id: string): string {
  return `${collection}/${id}`
}

export function toCached(collection: string, doc: Record<string, unknown>): CachedRecord {
  const id = String(doc['id'] ?? '')
  if (id === '') {
    throw new Error(`record from ${collection} has no id`)
  }
  const { id: _id, ...rest } = doc
  void _id
  return {
    key: recordKey(collection, id),
    collection,
    id,
    data: rest,
    rev: typeof doc['rev'] === 'number' ? doc['rev'] : null,
    updated_at: typeof doc['updated_at'] === 'string' ? doc['updated_at'] : null,
    deleted_at: typeof doc['deleted_at'] === 'string' ? doc['deleted_at'] : null,
  }
}

export async function upsertRecords(
  db: MushroomDb,
  collection: string,
  docs: Array<Record<string, unknown>>,
): Promise<void> {
  if (docs.length === 0) {
    return
  }
  await db.docs.bulkPut(docs.map((doc) => toCached(collection, doc)))
}

export async function readRecord(
  db: MushroomDb,
  collection: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const row = await db.docs.get(recordKey(collection, id))
  if (row === undefined) {
    return null
  }
  return { ...row.data, id: row.id, rev: row.rev, deleted_at: row.deleted_at }
}

export async function listRecords(
  db: MushroomDb,
  collection: string,
): Promise<Array<Record<string, unknown>>> {
  const rows = await db.docs.where('collection').equals(collection).toArray()
  return rows.map((row) => ({ ...row.data, id: row.id, rev: row.rev, deleted_at: row.deleted_at }))
}

export async function getMeta(db: MushroomDb, key: string): Promise<string | null> {
  const row = await db.meta.get(key)
  return row?.value ?? null
}

export async function setMeta(db: MushroomDb, key: string, value: string): Promise<void> {
  await db.meta.put({ key, value })
}

export const SERVER_TIME_KEY = 'server_time'

export function createDb(name?: string): MushroomDb {
  return new MushroomDb(name)
}
