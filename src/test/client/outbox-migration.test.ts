import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDb, getMeta, type MushroomDb, type OutboxRow } from '@/src/lib/data/db'
import { discardStuckLocalRows } from '@/src/lib/data/outbox'
import { Runtime, setRuntime } from '@/src/hooks/runtime'

function row(overrides: Partial<OutboxRow>): OutboxRow {
  return {
    id: 'idem-1',
    collection: 'expenses',
    op: 'create',
    doc_id: 'local-exp',
    payload: {},
    if_match: null,
    idempotency_key: 'idem-1',
    base_doc: null,
    attempts: 1,
    next_retry_at: 0,
    state: 'failed',
    error_code: 'NOT_FOUND',
    error_message: 'missing',
    ...overrides,
  }
}

const STUCK_EXPENSE = row({
  seq: 1,
  id: 'idem-exp',
  payload: { cycle_id: 'local-X', amount_piastres: 100 },
})
const STUCK_INVOICE = row({
  seq: 2,
  id: 'idem-inv',
  collection: 'invoices',
  doc_id: 'local-inv',
  payload: { customer_id: 'c1', lines: [] },
  base_doc: { customer_id: 'local-c1', lines: [] },
})
const SERVER_REF = row({ seq: 3, id: 'idem-server', payload: { cycle_id: '41', amount_piastres: 100 } })
const PENDING_LOCAL = row({ seq: 4, id: 'idem-pending', state: 'pending', payload: { cycle_id: 'local-X' } })

async function seed(db: MushroomDb): Promise<void> {
  await db.outbox.bulkPut([STUCK_EXPENSE, STUCK_INVOICE, SERVER_REF, PENDING_LOCAL])
}

afterEach(() => {
  setRuntime(null)
})

describe('discardStuckLocalRows', () => {
  it('discards only failed rows that reference a local-* id, in payload or base_doc', async () => {
    const db = createDb(`migration-${Math.random().toString(36).slice(2)}`)
    await seed(db)

    expect(await discardStuckLocalRows(db)).toBe(2)
    expect((await db.outbox.get(1))?.state).toBe('discarded')
    expect((await db.outbox.get(2))?.state).toBe('discarded')
    expect((await db.outbox.get(3))?.state).toBe('failed')
    expect((await db.outbox.get(4))?.state).toBe('pending')
  })

  it('is idempotent: a second pass finds nothing left to discard', async () => {
    const db = createDb(`migration-twice-${Math.random().toString(36).slice(2)}`)
    await seed(db)
    await discardStuckLocalRows(db)
    expect(await discardStuckLocalRows(db)).toBe(0)
  })

  it('runs once from the runtime and logs the count', async () => {
    const db = createDb(`migration-runtime-${Math.random().toString(36).slice(2)}`)
    await seed(db)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const runtime = new Runtime({ db, fetchImpl: fetch, collections: [], flushIntervalMs: 600_000, pullIntervalMs: 600_000 })
    const stop = runtime.start()

    await expect.poll(async () => (await db.outbox.get(1))?.state).toBe('discarded')
    expect(await getMeta(db, 'outbox_stuck_local_v1')).not.toBeNull()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('discarded 2'))
    log.mockRestore()

    // A row parked after the migration is left for the failed list, not silently dropped.
    await db.outbox.put(row({ seq: 9, id: 'idem-late', payload: { cycle_id: 'local-late' } }))
    stop()
    const second = new Runtime({ db, fetchImpl: fetch, collections: [], flushIntervalMs: 600_000, pullIntervalMs: 600_000 })
    const stopSecond = second.start()
    await second.countRows()
    expect((await db.outbox.get(9))?.state).toBe('failed')
    stopSecond()
  })
})
