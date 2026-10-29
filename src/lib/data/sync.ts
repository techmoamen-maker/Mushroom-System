import {
  getMeta,
  setMeta,
  upsertRecords,
  SERVER_TIME_KEY,
  type MushroomDb,
} from './db'
import { hasPendingWrite } from './outbox'

export interface SyncClient {
  get<T>(path: string): Promise<T>
}

interface SyncPage {
  data: Array<Record<string, unknown>>
  next_cursor: string | null
  server_time: string
}

export const SYNC_COLLECTIONS: readonly string[] = [
  'greenhouses',
  'varieties',
  'partners',
  'suppliers',
  'customers',
  'price_list_items',
  'employees',
  'assets',
  'maintenance_logs',
  'cycles',
  'chamber_phase_history',
  'operational_logs',
  'production',
  'waste_logs',
  'inventory_items',
  'inventory_movements',
  'invoices',
  'transactions',
  'payments',
  'expenses',
  'petty_cash',
  'petty_cash_transfers',
  'labour_entries',
  'payroll_entries',
  'utility_readings',
  'sensor_readings',
  'audit_log',
]

export interface PullResult {
  collection: string
  records: number
  serverTime: string
}

/**
 * Pulls one collection since the stored server cursor. The device clock is never
 * used as the cursor; `server_time` in the response is stored instead.
 */
export async function pullCollection(
  db: MushroomDb,
  client: SyncClient,
  collection: string,
  options: { since?: string; pageLimit?: number } = {},
): Promise<PullResult> {
  const since = options.since ?? (await getMeta(db, SERVER_TIME_KEY)) ?? '1970-01-01T00:00:00.000Z'
  const limit = options.pageLimit ?? 200
  let cursor: string | null = null
  let records = 0
  let serverTime = since
  for (;;) {
    const query = new URLSearchParams({ since, limit: String(limit) })
    if (cursor !== null) {
      query.set('cursor', cursor)
    }
    const page = await client.get<SyncPage>(`/sync/${collection}?${query.toString()}`)
    const applicable: Array<Record<string, unknown>> = []
    for (const doc of page.data) {
      const id = String(doc['id'] ?? '')
      if (id !== '' && (await hasPendingWrite(db, collection, id))) {
        continue
      }
      applicable.push(doc)
    }
    await upsertRecords(db, collection, applicable)
    records += applicable.length
    serverTime = page.server_time
    cursor = page.next_cursor
    if (cursor === null) {
      // The server's clock is the only cursor we ever persist.
      await setMeta(db, SERVER_TIME_KEY, serverTime)
      return { collection, records, serverTime }
    }
  }
}

/** Drains every collection in order and advances the cursor once, at the end. */
export async function syncAll(
  db: MushroomDb,
  client: SyncClient,
  collections: readonly string[] = SYNC_COLLECTIONS,
): Promise<{ records: number; serverTime: string }> {
  const since = (await getMeta(db, SERVER_TIME_KEY)) ?? '1970-01-01T00:00:00.000Z'
  let records = 0
  let serverTime = since
  for (const collection of collections) {
    const result = await pullCollection(db, client, collection, { since })
    records += result.records
    serverTime = result.serverTime
  }
  await setMeta(db, SERVER_TIME_KEY, serverTime)
  return { records, serverTime }
}
