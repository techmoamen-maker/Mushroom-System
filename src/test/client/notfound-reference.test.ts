import { beforeEach, describe, expect, it } from 'vitest'
import { ClientError } from '../../../src/lib/errors'
import { MushroomDb, readRecord, recordKey, toCached } from '../../../src/lib/data/db'
import { enqueueWrite, flushOutbox, type OutboxClient } from '../../../src/lib/data/outbox'

let db: MushroomDb

beforeEach(() => {
  db = new MushroomDb(`notfound-ref-${Math.random().toString(36).slice(2)}`)
})

const expense = (cycle_id: string): Record<string, unknown> => ({
  cycle_id,
  expense_type: 'maintenance',
  allocated_from: 'chamber',
  amount_piastres: 100,
  occurred_at: '2026-01-01T00:00:00.000Z',
  payment_method: 'cash',
  status: 'pending_approval',
})

/** Server mints its own id; no referential check needed for these tests. */
const mintingClient: OutboxClient = {
  async post<T>(_path: string, body: unknown): Promise<T> {
    return { data: { id: 'server-1', ...(typeof body === 'object' && body !== null ? body : {}) } } as T
  },
  async patch<T>(): Promise<T> {
    return { data: {} } as T
  },
  async delete<T>(): Promise<T> {
    return undefined as T
  },
}

describe('NOT_FOUND reference handling', () => {
  it('(i) refuses a create carrying a device-local cycle_id', async () => {
    await expect(
      enqueueWrite(db, { collection: 'expenses', op: 'create', docId: 'local-exp', payload: expense('local-abc') }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' } satisfies Partial<ClientError>)
    expect(await db.outbox.count()).toBe(0)
    expect(await readRecord(db, 'expenses', 'local-exp')).toBeNull()
  })

  it('(ii) allows a create carrying a server cycle_id', async () => {
    await enqueueWrite(db, { collection: 'expenses', op: 'create', docId: 'local-exp', payload: expense('server-cycle') })
    const result = await flushOutbox(db, mintingClient)
    expect(result.sent).toBe(1)
    expect(result.stopped).toBe(false)
    expect(await db.outbox.count()).toBe(0)
  })

  it('(iii) rewrites a local id to the server id in dependent cached rows after a create', async () => {
    await enqueueWrite(db, { collection: 'cycles', op: 'create', docId: 'local-X', payload: {} })
    // A dependent row cached before the create flushed still points at the local id.
    await db.docs.put(toCached('expenses', { ...expense('local-X'), id: 'local-exp' }))
    await db.docs.put(
      toCached('invoices', { id: 'local-inv', customer_id: 'c1', petty_cash_id: 'local-X', lines: [{ cycle_id: 'local-X', grade: 'A', qty_milli: 1000 }] }),
    )

    const result = await flushOutbox(db, mintingClient)
    expect(result.sent).toBe(1)

    const expenseRow = await db.docs.get(recordKey('expenses', 'local-exp'))
    expect(expenseRow?.data['cycle_id']).toBe('server-1')
    const invoiceRow = await db.docs.get(recordKey('invoices', 'local-inv'))
    expect(invoiceRow?.data['petty_cash_id']).toBe('server-1')
    expect((invoiceRow?.data['lines'] as Array<Record<string, unknown>>)[0]?.['cycle_id']).toBe('server-1')
  })
})
