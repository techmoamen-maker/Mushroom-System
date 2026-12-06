import { describe, expect, it } from 'vitest'
import { ClientError } from '@/src/lib/errors'
import { createDb, readRecord } from '@/src/lib/data/db'
import { assertNoLocalReferences, enqueueWrite, flushOutbox, type OutboxClient } from '@/src/lib/data/outbox'

/** The server mints its own id; the client just reads it back. */
const mintingClient: OutboxClient = {
  async post<T>(_path: string, body: unknown): Promise<T> {
    return { data: { id: 'server-1', ...(typeof body === 'object' && body !== null ? body : {}) } } as T
  },
  async patch<T>(): Promise<T> {
    throw new TypeError('offline')
  },
  async delete<T>(): Promise<T> {
    return undefined as T
  },
}

function freshDb(tag: string) {
  return createDb(`local-ref-guard-${tag}-${Math.random().toString(36).slice(2)}`)
}

describe('local-reference guard (online invoice path)', () => {
  it('refuses a create whose customer_id is device-local, with the same Arabic message as expenses', () => {
    try {
      assertNoLocalReferences('invoices', { customer_id: 'local-c1' })
      throw new Error('expected the guard to throw')
    } catch (caught) {
      const error = caught as ClientError
      expect(error).toBeInstanceOf(ClientError)
      expect(error.code).toBe('VALIDATION_FAILED')
      expect(error.status).toBe(400)
      expect(error.details?.['local_references']).toEqual(['customer_id'])
      expect(error.message).toContain('customer_id')
      expect(error.message).toContain('لسه ما اترفعش للسيرفر')
    }
  })

  it('refuses an invoice line whose cycle_id is device-local', () => {
    expect(() =>
      assertNoLocalReferences('invoices', {
        customer_id: 'c1',
        lines: [{ cycle_id: 'local-X', grade: 'A', qty_milli: 1000 }],
      }),
    ).toThrowError(ClientError)
  })

  it('leaves server-backed references alone', () => {
    expect(() =>
      assertNoLocalReferences('invoices', { customer_id: 'c1', lines: [{ cycle_id: '41', grade: 'A' }] }),
    ).not.toThrow()
  })
})

describe('local-reference guard (enqueue path)', () => {
  it('refuses an invoice create carrying a local customer', async () => {
    const db = freshDb('inv')
    await expect(
      enqueueWrite(db, {
        collection: 'invoices',
        op: 'create',
        docId: 'local-inv',
        payload: { customer_id: 'local-c1', lines: [] },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(await db.outbox.count()).toBe(0)
    expect(await readRecord(db, 'invoices', 'local-inv')).toBeNull()
  })

  it('refuses an expense create carrying a local petty cash id', async () => {
    const db = freshDb('exp')
    await expect(
      enqueueWrite(db, {
        collection: 'expenses',
        op: 'create',
        docId: 'local-exp',
        payload: { cycle_id: '41', petty_cash_id: 'local-pc', amount_piastres: 100 },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(await db.outbox.count()).toBe(0)
  })
})

describe('reconcile after create', () => {
  it('rewrites a pending dependent payload from the local id to the minted one', async () => {
    const db = freshDb('reconcile')
    await enqueueWrite(db, { collection: 'cycles', op: 'create', docId: 'local-X', payload: { mushroom_id: '41' } })
    await enqueueWrite(db, {
      collection: 'expenses',
      op: 'update',
      docId: 'local-exp',
      payload: { cycle_id: 'local-X', amount_piastres: 100 },
    })
    // The update cannot reach the server without a record; only the create flushes.
    const result = await flushOutbox(db, mintingClient)
    expect(result.sent).toBe(1)

    const pending = (await db.outbox.toArray()).find((row) => row.collection === 'expenses')
    expect(pending?.payload?.['cycle_id']).toBe('server-1')
    expect(pending?.base_doc).toBeDefined()
  })
})
