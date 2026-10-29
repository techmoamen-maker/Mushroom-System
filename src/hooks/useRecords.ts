import { useLiveQuery } from 'dexie-react-hooks'
import { listRecords, readRecord, recordKey } from '@/src/lib/data/db'
import { getRuntime } from '@/src/hooks/runtime'

/**
 * The read path (PLAN-frontend.md §3.1): screens subscribe to the Dexie cache with
 * `useLiveQuery`, never to the network. Business data never leaves Dexie (INV-5)
 * and no list is ever summed for a total (FE-5).
 */

export interface CollectionState<T> {
  rows: T[]
  loading: boolean
  /** The newest `updated_at` in the cache — shown as the offline "last sync" stamp. */
  newest: string | null
}

interface Cached {
  id: string
  created_at?: string
  updated_at?: string
  deleted_at?: string | null
}

function byCreatedDesc(a: Cached, b: Cached): number {
  const left = a.created_at ?? ''
  const right = b.created_at ?? ''
  return left < right ? 1 : left > right ? -1 : 0
}

export function useCollection<T extends Cached>(collection: string): CollectionState<T> {
  const runtime = getRuntime()
  const rows = useLiveQuery(() => listRecords(runtime.db, collection), [collection])
  if (rows === undefined) {
    return { rows: [], loading: true, newest: null }
  }
  const live = rows
    .filter((row) => row['deleted_at'] === null || row['deleted_at'] === undefined)
    .map((row) => row as unknown as T)
    .sort(byCreatedDesc)
  let newest: string | null = null
  for (const row of rows) {
    const stamp = typeof row['updated_at'] === 'string' ? row['updated_at'] : null
    if (stamp !== null && (newest === null || stamp > newest)) {
      newest = stamp
    }
  }
  return { rows: live, loading: false, newest }
}

export function useCachedDoc<T extends Cached>(collection: string, id: string | null | undefined): T | null {
  const runtime = getRuntime()
  const key = id === null || id === undefined ? null : recordKey(collection, id)
  const row = useLiveQuery(
    async () => (key === null ? null : runtime.db.docs.get(key)),
    [key],
  )
  if (key === null) {
    return null
  }
  if (row === undefined) {
    return null
  }
  if (row === null || row.deleted_at !== null) {
    return null
  }
  return { ...row.data, id: row.id, rev: row.rev } as unknown as T
}

/** Doc ids with an unsent local change, so a row can show its own pending dot. */
export function usePendingDocIds(collection: string): Set<string> {
  const runtime = getRuntime()
  const rows = useLiveQuery(
    () => runtime.db.outbox.where('collection').equals(collection).toArray(),
    [collection],
  )
  const ids = new Set<string>()
  if (rows !== undefined) {
    for (const row of rows) {
      if (row.state === 'pending') {
        ids.add(row.doc_id)
      }
    }
  }
  return ids
}

export async function readCached<T extends Cached>(collection: string, id: string): Promise<T | null> {
  const doc = await readRecord(getRuntime().db, collection, id)
  if (doc === null || doc['deleted_at'] !== null) {
    return null
  }
  return doc as unknown as T
}
