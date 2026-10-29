import { describe, expect, it } from 'vitest'
import { FirestoreRepo } from '../../../api/lib/repo/firestore'
import type { ListOptions } from '../../../api/lib/repo/repo'
import { FakeDb, fakeFirestore } from './fake-firestore'

/**
 * The shipped adapter has to agree with `MemoryRepo`, because every other backend test
 * runs on the double. The fake Firestore enforces the Admin SDK's transaction rule
 * (all reads before all writes), which is exactly what P0-1 violated in production.
 */

const FROZEN = '2026-10-29T09:00:00.000Z'

function makeRepo(db: FakeDb): FirestoreRepo {
  return new FirestoreRepo({ db: fakeFirestore(db), now: () => FROZEN })
}

function listOptions(overrides: Partial<ListOptions> = {}): ListOptions {
  return {
    limit: 50,
    cursor: null,
    sortField: 'created_at',
    direction: 'asc',
    filters: [],
    includeDeleted: false,
    ...overrides,
  }
}

describe('FirestoreRepo tombstone semantics', () => {
  it('excludes soft-deleted rows unless includeDeleted is set', async () => {
    const db = new FakeDb()
    db.seed('things', 'a', { created_at: '2026-01-01', deleted_at: null })
    db.seed('things', 'b', { created_at: '2026-01-02', deleted_at: null })
    db.seed('things', 'c', { created_at: '2026-01-03', deleted_at: '2026-01-04' })
    const repo = makeRepo(db)

    const live = await repo.list('things', listOptions())
    expect(live.data.map((row) => row['id'])).toEqual(['a', 'b'])

    const all = await repo.list('things', listOptions({ includeDeleted: true }))
    expect(all.data.map((row) => row['id'])).toEqual(['a', 'b', 'c'])
  })

  it('skips soft-deleted rows when summing, as MemoryRepo does', async () => {
    const db = new FakeDb()
    db.seed('petty_cash_transfers', 'live', { amount_piastres: 4000, deleted_at: null })
    db.seed('petty_cash_transfers', 'gone', { amount_piastres: 96000, deleted_at: '2026-01-01' })
    const repo = makeRepo(db)

    await expect(repo.sum('petty_cash_transfers', 'amount_piastres', [])).resolves.toBe(4000)
  })

  it('fills a page with live rows when tombstones sit between them', async () => {
    const db = new FakeDb()
    db.seed('things', 't1', { created_at: '2026-01-01', deleted_at: null })
    db.seed('things', 't2', { created_at: '2026-01-02', deleted_at: '2026-01-09' })
    db.seed('things', 't3', { created_at: '2026-01-03', deleted_at: null })
    db.seed('things', 't4', { created_at: '2026-01-04', deleted_at: '2026-01-09' })
    db.seed('things', 't5', { created_at: '2026-01-05', deleted_at: null })
    const repo = makeRepo(db)

    const first = await repo.list('things', listOptions({ limit: 2 }))
    expect(first.data.map((row) => row['id'])).toEqual(['t1', 't3'])
    expect(first.next_cursor).not.toBeNull()

    const second = await repo.list('things', listOptions({ limit: 2, cursor: first.next_cursor }))
    expect(second.data.map((row) => row['id'])).toEqual(['t5'])
    expect(second.next_cursor).toBeNull()
  })
})

describe('FirestoreRepo transaction shape', () => {
  it('never issues a read after a write inside one transaction', async () => {
    const db = new FakeDb()
    const repo = makeRepo(db)

    // Same shape as `POST /api/invoices`: read counters, write counters, re-read
    // counters, then create the business row (sales.ts:211-236).
    const invoice = await repo.transaction(async (tx) => {
      const meta = await tx.get('meta', 'counters')
      expect(meta).toBeNull()
      await tx.create('meta', {
        id: 'counters',
        data: { counters: { invoice_seq_2026: 1 } },
        actor: 'system',
      })
      const reread = await tx.get('meta', 'counters')
      expect(reread?.['counters']).toEqual({ invoice_seq_2026: 1 })
      return tx.create('invoices', {
        id: 'INV-2026-0001',
        data: { status: 'issued' },
        actor: 'owner-1',
      })
    })

    expect(invoice['rev']).toBe(1)
    expect(db.read('meta', 'counters')?.['counters']).toEqual({ invoice_seq_2026: 1 })
    expect(db.read('invoices', 'INV-2026-0001')?.['status']).toBe('issued')
  })

  it('reads an update back inside the same transaction', async () => {
    const db = new FakeDb()
    db.seed('meta', 'counters', { counters: { a: 1 }, rev: 1, created_at: FROZEN, deleted_at: null })
    const repo = makeRepo(db)

    const seen = await repo.transaction(async (tx) => {
      const current = await tx.get('meta', 'counters')
      await tx.update('meta', 'counters', { counters: { a: 2 } }, current?.['rev'] as number, 'system')
      return tx.get('meta', 'counters')
    })

    expect(seen?.['counters']).toEqual({ a: 2 })
    expect(db.read('meta', 'counters')?.['rev']).toBe(2)
  })
})

describe('FirestoreRepo clock and cursors', () => {
  it('stamps created_at and deleted_at from the injected clock', async () => {
    const db = new FakeDb()
    const repo = makeRepo(db)

    const created = await repo.create('things', { id: 'a', data: { name: 'x' }, actor: 'owner-1' })
    expect(created['created_at']).toBe(FROZEN)
    expect(created['updated_at']).toBe(FROZEN)
    expect(created['deleted_at']).toBeNull()

    const removed = await repo.softDelete('things', 'a', 1, 'owner-1')
    expect(removed['deleted_at']).toBe(FROZEN)
    expect(removed['rev']).toBe(2)
  })

  it('walks pages with the keyset cursor and stops at the last page', async () => {
    const db = new FakeDb()
    for (const day of ['01', '02', '03', '04', '05']) {
      db.seed('things', `t${day}`, { created_at: `2026-01-${day}`, deleted_at: null })
    }
    const repo = makeRepo(db)

    const first = await repo.list('things', listOptions({ limit: 2 }))
    expect(first.data.map((row) => row['id'])).toEqual(['t01', 't02'])
    expect(first.next_cursor).not.toBeNull()

    const second = await repo.list(
      'things',
      listOptions({ limit: 2, cursor: first.next_cursor }),
    )
    expect(second.data.map((row) => row['id'])).toEqual(['t03', 't04'])

    const third = await repo.list('things', listOptions({ limit: 2, cursor: second.next_cursor }))
    expect(third.data.map((row) => row['id'])).toEqual(['t05'])
    expect(third.next_cursor).toBeNull()
  })
})
