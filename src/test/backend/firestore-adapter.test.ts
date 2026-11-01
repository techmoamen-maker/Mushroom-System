import { describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { FirestoreRepo } from '../../../api/lib/repo/firestore'
import type { ListResult } from '../../../api/lib/repo/repo'
import { ApiError } from '../../../api/lib/errors'
import {
  FakeFirestore,
  indexCovers,
  requiredIndexShape,
  serveMode,
  type RequiredIndexShape,
  type DeclaredIndex,
  type FakeTransaction,
} from './fake-firestore'

/**
 * The deployed data layer.
 *
 * Every one of this repo's ~650 `api-node` tests used to run on `MemoryRepo`, and the review
 * report's verdict said so in its first paragraph: green was a statement about a test double. The
 * double allows things Firestore forbids — reads interleaved with writes inside a transaction,
 * cursors that no index can serve, an `append` that carries the same stamps as a `create`.
 *
 * `FakeFirestore` enforces those rules, so everything below is a claim about `FirestoreRepo`, not
 * about the double: the same contract `p9/repo-parity.test.ts` pins for memory and SQLite, the
 * read-before-write discipline that closes P0-1 (with a negative control proving the guard bites),
 * and the places where Firestore genuinely differs — pinned as differences, not wished away.
 */

const FROZEN = '2026-10-24T00:00:00.000Z'

function adapter(): { repo: FirestoreRepo; db: FakeFirestore } {
  const db = new FakeFirestore()
  const repo = new FirestoreRepo({ db: db as unknown as Firestore, now: () => FROZEN })
  return { repo, db }
}

function codeOf(err: unknown): string | undefined {
  return err instanceof ApiError ? err.code : undefined
}

function detailsOf(err: unknown): Record<string, unknown> | undefined {
  return err instanceof ApiError ? (err.details as Record<string, unknown> | undefined) : undefined
}

const LIST_ALL = {
  limit: 50,
  cursor: null,
  sortField: 'created_at',
  direction: 'asc' as const,
  filters: [],
  includeDeleted: false,
}

describe('FirestoreRepo satisfies the shared backend contract', () => {
  it('stamps a created document exactly as the contract requires', async () => {
    const { repo } = adapter()
    const doc = await repo.create('expenses', {
      id: 'e1',
      data: { amount_piastres: 1000 },
      actor: 'u1',
    })
    expect(doc).toEqual({
      amount_piastres: 1000,
      created_at: FROZEN,
      created_by: 'u1',
      updated_at: FROZEN,
      updated_by: 'u1',
      rev: 1,
      deleted_at: null,
    })
  })

  it('refuses a duplicate id inside its own transaction', async () => {
    const { repo } = adapter()
    await repo.create('expenses', { id: 'dup', data: { n: 1 }, actor: 'u1' })
    await expect(repo.create('expenses', { id: 'dup', data: { n: 2 }, actor: 'u1' })).rejects.toThrow(
      ApiError,
    )
    const err = await repo
      .create('expenses', { id: 'dup', data: { n: 2 }, actor: 'u1' })
      .catch((e) => e)
    expect(codeOf(err)).toBe('CONFLICT_VERSION')
    expect(detailsOf(err)?.['field']).toBe('id')
  })

  it('guards the revision on update: stale rev conflicts, absent document is not found', async () => {
    const { repo } = adapter()
    await repo.create('expenses', { id: 'occ', data: { n: 1 }, actor: 'u1' })
    const stale = await repo.update('expenses', 'occ', { n: 2 }, 7, 'u1').catch((e) => e)
    expect(codeOf(stale)).toBe('CONFLICT_VERSION')
    expect(detailsOf(stale)?.['field']).toBe('rev')
    expect(detailsOf(stale)?.['current_rev']).toBe(1)

    const missing = await repo.update('expenses', 'nope', { n: 2 }, 1, 'u1').catch((e) => e)
    expect(codeOf(missing)).toBe('NOT_FOUND')

    const ok = await repo.update('expenses', 'occ', { n: 2 }, 1, 'u2')
    expect(ok['rev']).toBe(2)
    expect(ok['updated_by']).toBe('u2')
    expect(ok['created_by']).toBe('u1')
    expect(ok['deleted_at']).toBeNull()
  })

  it('hides a soft-deleted row from reads and sums until includeDeleted', async () => {
    const { repo } = adapter()
    await repo.create('expenses', { id: 'live', data: { amount_piastres: 5 }, actor: 'u1' })
    const gone = await repo.create('expenses', {
      id: 'gone',
      data: { amount_piastres: 9 },
      actor: 'u1',
    })
    const afterDelete = await repo.softDelete('expenses', 'gone', gone['rev'] as number, 'u1')
    expect(afterDelete['rev']).toBe(2)

    const page = await repo.list('expenses', LIST_ALL)
    expect(page.data.map((row) => row['id'])).toEqual(['live'])
    expect(await repo.sum('expenses', 'amount_piastres', [])).toBe(5)

    const all = await repo.list('expenses', { ...LIST_ALL, includeDeleted: true })
    expect(all.data.map((row) => row['id']).sort()).toEqual(['gone', 'live'])
    expect(all.data.find((row) => row['id'] === 'gone')?.['deleted_at']).toBe(FROZEN)
  })

  it('fills a page with live rows when tombstones sit between them', async () => {
    // `FirestoreRepo.list` drops tombstones in JS instead of a `deleted_at == null` where clause, and
    // re-runs the query until the page is full (`api/lib/repo/firestore.ts:166-207`). A page of 2 must
    // come back with 2 live rows, not with a short page that reads as the end of the collection.
    const { repo } = adapter()
    const ids = ['a', 'b', 'c', 'd', 'e']
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i] as string
      const doc = await repo.create('expenses', {
        id,
        data: { seq: i, amount_piastres: 1 },
        actor: 'u1',
      })
      if (i === 1 || i === 3) {
        await repo.softDelete('expenses', id, doc['rev'] as number, 'u1')
      }
    }

    const first = await repo.list('expenses', { ...LIST_ALL, sortField: 'seq', limit: 2 })
    expect(first.data.map((row) => row['id'])).toEqual(['a', 'c'])
    expect(first.next_cursor).not.toBeNull()

    const second = await repo.list('expenses', {
      ...LIST_ALL,
      sortField: 'seq',
      limit: 2,
      cursor: first.next_cursor,
    })
    expect(second.data.map((row) => row['id'])).toEqual(['e'])
    expect(second.next_cursor).toBeNull()
  })

  it('matches ==, in, >= and a stored null, and never treats a missing field as null', async () => {
    const { repo } = adapter()
    await repo.create('expenses', { id: 'a', data: { tier: 'A', qty: 10 }, actor: 'u1' })
    await repo.create('expenses', { id: 'b', data: { tier: 'B', qty: 20 }, actor: 'u1' })
    await repo.create('expenses', { id: 'c', data: { tier: null, qty: 30 }, actor: 'u1' })
    await repo.create('expenses', { id: 'd', data: { qty: 40 }, actor: 'u1' })

    const eq = await repo.list('expenses', {
      ...LIST_ALL,
      filters: [{ field: 'tier', op: '==', value: 'A' }],
    })
    expect(eq.data.map((r) => r['id'])).toEqual(['a'])

    const inSet = await repo.list('expenses', {
      ...LIST_ALL,
      filters: [{ field: 'tier', op: 'in', value: ['A', 'B'] }],
    })
    expect(inSet.data.map((r) => r['id'])).toEqual(['a', 'b'])

    const gte = await repo.list('expenses', {
      ...LIST_ALL,
      filters: [{ field: 'qty', op: '>=', value: 30 }],
    })
    expect(gte.data.map((r) => r['id'])).toEqual(['c', 'd'])

    const isNull = await repo.list('expenses', {
      ...LIST_ALL,
      filters: [{ field: 'tier', op: '==', value: null }],
    })
    expect(isNull.data.map((r) => r['id'])).toEqual(['c'])
  })

  it('pages forward and backward so every row is visited exactly once', async () => {
    const { repo } = adapter()
    for (let i = 0; i < 5; i += 1) {
      await repo.create('expenses', { id: `r${i}`, data: { seq: i }, actor: 'u1' })
    }
    const seen: string[] = []
    let cursor: string | null = null
    for (let guard = 0; guard < 10; guard += 1) {
      const page: ListResult<Record<string, unknown>> = await repo.list('expenses', {
        ...LIST_ALL,
        sortField: 'seq',
        limit: 2,
        cursor,
      })
      seen.push(...page.data.map((row) => String(row['id'])))
      cursor = page.next_cursor
      if (cursor === null) {
        break
      }
    }
    expect(seen).toEqual(['r0', 'r1', 'r2', 'r3', 'r4'])

    const backwards: string[] = []
    let descCursor: string | null = null
    for (let guard = 0; guard < 10; guard += 1) {
      const page: ListResult<Record<string, unknown>> = await repo.list('expenses', {
        ...LIST_ALL,
        sortField: 'seq',
        direction: 'desc',
        limit: 2,
        cursor: descCursor,
      })
      backwards.push(...page.data.map((row) => String(row['id'])))
      descCursor = page.next_cursor
      if (descCursor === null) {
        break
      }
    }
    expect(backwards).toEqual(['r4', 'r3', 'r2', 'r1', 'r0'])
  })

  it('discards every write of a transaction whose callback throws', async () => {
    const { repo, db } = adapter()
    await repo.create('expenses', { id: 'keep', data: { n: 1 }, actor: 'u1' })
    const err = await repo
      .transaction(async (tx) => {
        await tx.create('expenses', { id: 'drop', data: { n: 2 }, actor: 'u1' })
        await tx.update('expenses', 'keep', { n: 3 }, 1, 'u1')
        throw ApiError.make('CYCLE_CLOSED')
      })
      .catch((e) => e)
    expect(codeOf(err)).toBe('CYCLE_CLOSED')
    expect(db.peek('expenses', 'drop')).toBeNull()
    expect(db.peek('expenses', 'keep')?.['n']).toBe(1)
    expect(db.peek('expenses', 'keep')?.['rev']).toBe(1)
  })
})

describe('P0-1: the adapter never streams a Firestore read after a write', () => {
  it('serves a re-read of a document the transaction created from its own buffer', async () => {
    // The `POST /api/invoices` shape: read `meta/counters` (absent), create it, then read the new
    // value back (`api/routes/sales.ts:255-267`).
    const { repo, db } = adapter()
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
      return tx.create('invoices', { id: 'INV-2026-0001', data: { status: 'issued' }, actor: 'u1' })
    })
    expect(invoice['rev']).toBe(1)
    expect(db.peek('meta', 'counters')?.['counters']).toEqual({ invoice_seq_2026: 1 })
    expect(db.peek('invoices', 'INV-2026-0001')?.['status']).toBe('issued')
  })

  it('serves a re-read of a document the transaction updated from its own buffer', async () => {
    // `api/routes/sales.ts:267` re-reads `meta/counters` after writing it and `:300` reads each
    // cycle after the invoice row exists. Firestore refuses that ordering; `FirestoreTx` survives it
    // by buffering writes and flushing them only once the callback ends
    // (`api/lib/repo/firestore.ts:317-323`).
    const { repo } = adapter()
    await repo.create('meta', {
      id: 'counters',
      data: { counters: { invoice_seq_2026: 1 } },
      actor: 'system',
    })
    const seq = await repo.transaction(async (tx) => {
      const meta = await tx.get('meta', 'counters')
      const counters = (meta?.['counters'] as Record<string, number>) ?? {}
      const next = { ...counters, invoice_seq_2026: (counters['invoice_seq_2026'] ?? 0) + 1 }
      await tx.update('meta', 'counters', { counters: next }, meta?.['rev'] as number, 'system')
      const reread = await tx.get('meta', 'counters')
      return (reread?.['counters'] as Record<string, number>)['invoice_seq_2026']
    })
    expect(seq).toBe(2)
  })

  it('and the double really does reject a read after a write — the negative control', async () => {
    // Without this, the two tests above could be passing because nothing is enforced.
    const { db } = adapter()
    db.seed('meta', 'counters', { counters: {}, rev: 1 })
    await expect(
      db.runTransaction(async (tx: FakeTransaction) => {
        tx.set(db.collection('meta').doc('counters'), { counters: { a: 1 } })
        return tx.get(db.collection('meta').doc('counters'))
      }),
    ).rejects.toThrow(/read document .* after query/)
  })

  it('lets a document another writer changed be read before any write', async () => {
    const { db, repo } = adapter()
    db.seed('meta', 'counters', { counters: { a: 1 }, rev: 1 })
    const doc = await repo.transaction((tx) => tx.get('meta', 'counters'))
    expect(doc?.['counters']).toEqual({ a: 1 })
  })
})

describe('where Firestore genuinely differs from the doubles', () => {
  it('append() does not stamp rev/deleted_at, so an appended row can never be updated', async () => {
    // MemoryRepo makes `append` an alias of `create`; FirestoreRepo uses `ref.create()` and writes
    // only created_at/created_by (`api/lib/repo/firestore.ts:108-117`). Every current caller
    // (`audit.ts:61`, `auth.ts:96`, `cycles.ts:164,239,367,444`) targets an append-only collection
    // that is never read back for a revision — so the difference is harmless today and load-bearing
    // the day someone soft-deletes or edits an audit row: that write would succeed on the double and
    // fail forever on production, because `rev` is `undefined` and no `expectedRev` matches it.
    const { repo, db } = adapter()
    await repo.append('audit_log', { id: 'l1', data: { action: 'create' }, actor: 'u1' })
    expect(db.peek('audit_log', 'l1')).toEqual({
      action: 'create',
      created_at: FROZEN,
      created_by: 'u1',
    })
    const conflict = await repo.update('audit_log', 'l1', { action: 'x' }, 1, 'u1').catch((e) => e)
    expect(codeOf(conflict)).toBe('CONFLICT_VERSION')

    // In-transaction appends do get the full stamps, so the stored shape depends on whether the
    // caller opened a transaction.
    const viaTx = await repo.transaction((tx) =>
      tx.append('chamber_phase_history', { id: 'h1', data: { phase: 'casing' }, actor: 'u1' }),
    )
    expect(viaTx['rev']).toBe(1)
    expect(viaTx['deleted_at']).toBeNull()
  })

  it('sum() of a non-numeric field returns a number instead of throwing', async () => {
    // MemoryRepo and SqliteRepo both reject a non-integer operand rather than adding a float
    // (`p9/repo-parity.test.ts` pins that). Firestore's server-side aggregation quietly produces 0
    // for a field no document has as a number, so the money discipline lives in the callers, not here.
    const { repo } = adapter()
    await repo.create('expenses', { id: 'x', data: { amount_piastres: 'not-a-number' }, actor: 'u1' })
    expect(await repo.sum('expenses', 'amount_piastres', [])).toBe(0)
  })

  it('sum() skips a row whose deleted_at is missing, exactly as Firestore does', async () => {
    // `FirestoreRepo.sum` adds `deleted_at == null` (`api/lib/repo/firestore.ts:196-200`). In Firestore
    // a *missing* field never equals null, so an `append()`ed row (which stamps no `deleted_at`) drops
    // out of every total. The first version of the double matched missing as null and hid that.
    const { db } = adapter()
    db.seed('petty_cash_transfers', 'stamped', { amount_piastres: 4000, deleted_at: null })
    db.seed('petty_cash_transfers', 'appended', { amount_piastres: 96000 })
    expect(await db.peek('petty_cash_transfers', 'appended')).toEqual({ amount_piastres: 96000 })
    const repo = new FirestoreRepo({ db: db as unknown as Firestore, now: () => FROZEN })
    expect(await repo.sum('petty_cash_transfers', 'amount_piastres', [])).toBe(4000)
  })

  it('pages past a cursor whose anchor row has been deleted instead of failing', async () => {
    // The doubles answer a stale anchor with INVALID_CURSOR (`p9/repo-parity.test.ts` pins it).
    // Firestore's `startAfter` needs no anchor to exist, so paging simply continues — which is the
    // friendlier behaviour for a client replaying a cursor across a delete, and a difference a
    // route-level test must not assume away.
    const { repo, db } = adapter()
    await repo.create('expenses', { id: 'p1', data: { seq: 1 }, actor: 'u1' })
    await repo.create('expenses', { id: 'p2', data: { seq: 2 }, actor: 'u1' })
    const first = await repo.list('expenses', { ...LIST_ALL, sortField: 'seq', limit: 1 })
    const anchor = first.next_cursor as string
    db.bucket('expenses').delete('p1')
    const second = await repo.list('expenses', {
      ...LIST_ALL,
      sortField: 'seq',
      limit: 1,
      cursor: anchor,
    })
    expect(second.data.map((row) => row['id'])).toEqual(['p2'])
  })
})

/**
 * The index rule the deployed adapter is judged against.
 *
 * Quoted from firebase.google.com/docs/firestore/query-data/index-overview, read for this file:
 *
 * - "An index that allows the query to be executed most efficiently is defined by the following
 *   properties: Fields used in equality filters / Fields used in sort orders / Fields used in range
 *   and inequality filters (that are not already included in sort orders)".
 * - "For queries with multiple equality (==) clauses and, optionally, an orderBy clause, Cloud
 *   Firestore can re-use existing indexes … can merge the indexes for simple equality filters" — the
 *   restaurants example serves `where(category==).where(city==).orderBy(star_rating)` from
 *   `category, star_rating` plus `city, star_rating`, with no composite carrying both equalities.
 * - "If you need to run a compound query that uses a range comparison … or if you need to sort by a
 *   different field, you must create a manual index for that query."
 *
 * So merging is documented for equality clauses plus an orderBy, and never stated for a query that
 * also carries a range. `serveMode` keeps those two cases apart instead of calling both a gap.
 */
describe('composite index requirement', () => {
  const asc = (field: string) => ({ field, descending: false })
  const eq = (field: string, value: unknown) => ({ field, op: '==', value })

  it('requires no composite for equality-only filters, which Firestore serves by index merging', () => {
    expect(
      requiredIndexShape({ wheres: [eq('a', 1), eq('b', 2)], orders: [] }),
    ).toBeNull()
  })

  it('requires no index position for a field the query already pins with ==', () => {
    // `where(a == 1).orderBy(a)` runs off the plain single-field index on `a`; asking for [a, a]
    // would report a gap that does not exist.
    expect(requiredIndexShape({ wheres: [eq('a', 1)], orders: [asc('a')] })).toBeNull()
  })

  it('puts the sorted field after the equality fields, and records which part may be permuted', () => {
    expect(
      requiredIndexShape({
        wheres: [eq('cycle_id', 4), eq('status', 'approved')],
        orders: [asc('created_at')],
      }),
    ).toEqual({
      fields: ['cycle_id', 'status', 'created_at'],
      equalityCount: 2,
      equalities: ['cycle_id', 'status'],
      tail: ['created_at'],
      tailDirections: ['asc'],
      hasRange: false,
    })
  })

  it('treats an in filter as an equality filter, as Firestore does', () => {
    expect(
      requiredIndexShape({
        wheres: [{ field: 'type', op: 'in', value: ['issue', 'waste'] }, eq('cycle_id', 4)],
        orders: [asc('created_at')],
      }),
    ).toEqual({
      fields: ['type', 'cycle_id', 'created_at'],
      equalityCount: 2,
      equalities: ['type', 'cycle_id'],
      tail: ['created_at'],
      tailDirections: ['asc'],
      hasRange: false,
    })
  })

  it('records the direction each sorted field must be indexed in', () => {
    // The manifest declares the business-date sorts DESC; `listAll` pages them ASC. The need has to
    // carry the direction or the two would look like the same index.
    expect(
      requiredIndexShape({
        wheres: [eq('cycle_id', 4)],
        orders: [{ field: 'occurred_at', descending: true }],
      }),
    ).toMatchObject({ tail: ['occurred_at'], tailDirections: ['desc'] })
    // A range field that is not sorted on is indexed ascending by Firestore's own default.
    expect(
      requiredIndexShape({
        wheres: [eq('cycle_id', 4), { field: 'occurred_at', op: '>=', value: 1 }],
        orders: [],
      }),
    ).toMatchObject({ tail: ['occurred_at'], tailDirections: ['asc'], hasRange: true })
  })

  it('serves a DESC sort only from a DESCENDING declaration, and an ASC sort from either mode', () => {
    const descNeed = requiredIndexShape({
      wheres: [eq('cycle_id', 4)],
      orders: [{ field: 'occurred_at', descending: true }],
    }) as RequiredIndexShape
    const ascNeed = requiredIndexShape({ wheres: [eq('cycle_id', 4)], orders: [asc('occurred_at')] }) as RequiredIndexShape
    const declared = (order: 'ASCENDING' | 'DESCENDING'): DeclaredIndex => [
      { field: 'cycle_id' },
      { field: 'occurred_at', order },
    ]
    expect(indexCovers(declared('DESCENDING'), descNeed)).toBe(true)
    expect(indexCovers(declared('ASCENDING'), descNeed)).toBe(false)
    expect(indexCovers(declared('ASCENDING'), ascNeed)).toBe(true)
    expect(indexCovers(declared('DESCENDING'), ascNeed)).toBe(false)
    // The equality head may be either mode: "you can use an ascending or descending index mode for
    // this field" when the query uses `==` on it.
    expect(
      indexCovers([{ field: 'cycle_id', order: 'DESCENDING' }, { field: 'occurred_at', order: 'ASCENDING' }], ascNeed),
    ).toBe(true)
    // A bare string declaration states no direction, so it serves a sort in either one.
    const untyped: DeclaredIndex = ['cycle_id', 'occurred_at']
    expect(indexCovers(untyped, descNeed)).toBe(true)
    expect(indexCovers(untyped, ascNeed)).toBe(true)
    expect(serveMode([declared('DESCENDING')], descNeed)).toBe('direct')
    expect(serveMode([declared('DESCENDING')], ascNeed)).toBe('none')
  })

  it('serves a two-equality query from one index per equality, which is the documented merge', () => {
    const need = requiredIndexShape({
      wheres: [eq('cycle_id', 4), eq('status', 'approved')],
      orders: [asc('occurred_at')],
    }) as RequiredIndexShape
    const merged = [
      ['cycle_id', 'occurred_at'],
      ['status', 'occurred_at'],
    ]
    expect(serveMode(merged, need)).toBe('merged')
    // Neither index alone covers it, and nothing else declared can serve it either.
    expect(serveMode([merged[0] as string[]], need)).toBe('none')
    expect(serveMode([['status', 'created_at']], need)).toBe('none')
    expect(serveMode([['cycle_id', 'status', 'occurred_at']], need)).toBe('direct')
  })

  it('does not claim the merge covers a range clause, which the docs never state', () => {
    const need = requiredIndexShape({
      wheres: [eq('a', 1), eq('b', 2), { field: 'c', op: '>', value: 0 }],
      orders: [asc('c')],
    }) as RequiredIndexShape
    expect(need.hasRange).toBe(true)
    expect(
      serveMode(
        [
          ['a', 'c'],
          ['b', 'c'],
        ],
        need,
      ),
    ).toBe('merged-with-range')
  })

  it('accepts a declared index whose equality fields are in the other order', () => {
    const need = requiredIndexShape({
      wheres: [eq('cycle_id', 4), eq('status', 'approved')],
      orders: [asc('created_at')],
    }) as RequiredIndexShape
    expect(indexCovers(['status', 'cycle_id', 'created_at'], need)).toBe(true)
    // The sorted field must still come last: an index that interleaves it is a different index.
    expect(indexCovers(['cycle_id', 'created_at', 'status'], need)).toBe(false)
    expect(indexCovers(['cycle_id', 'status'], need)).toBe(false)
  })

  it('refuses a list whose equality filters plus created_at paging need an index nobody declared', async () => {
    const db = new FakeFirestore({ indexes: { expenses: [['cycle_id', 'occurred_at']] } })
    const repo = new FirestoreRepo({ db: db as unknown as Firestore, now: () => FROZEN })
    await expect(
      repo.list('expenses', {
        ...LIST_ALL,
        filters: [{ field: 'cycle_id', op: '==', value: 4 }],
      }),
    ).rejects.toThrow(/requires a composite index \[cycle_id, created_at\]/)
  })

  it('serves the same list once that composite is declared, and only with the sort last', async () => {
    const seeded = (db: FakeFirestore) =>
      db.seed('expenses', 'e1', { cycle_id: 4, created_at: '2026-07-01T00:00:00.000Z', deleted_at: null })
    const db = new FakeFirestore({ indexes: { expenses: [['cycle_id', 'created_at']] } })
    seeded(db)
    const repo = new FirestoreRepo({ db: db as unknown as Firestore, now: () => FROZEN })
    const page = await repo.list('expenses', {
      ...LIST_ALL,
      filters: [{ field: 'cycle_id', op: '==', value: 4 }],
    })
    expect(page.data.map((row) => row['id'])).toEqual(['e1'])
    // Swapping the two fields is a different index: with a single equality filter there is nothing to
    // permute, and `created_at` must stay in the sorted position.
    const swapped = new FakeFirestore({ indexes: { expenses: [['created_at', 'cycle_id']] } })
    seeded(swapped)
    const swappedRepo = new FirestoreRepo({ db: swapped as unknown as Firestore, now: () => FROZEN })
    await expect(
      swappedRepo.list('expenses', { ...LIST_ALL, filters: [{ field: 'cycle_id', op: '==', value: 4 }] }),
    ).rejects.toThrow(/requires a composite index/)
  })

  it('serves a two-equality list from the documented merge, without a composite carrying both', async () => {
    // The coverage gate would over-report badly if this were wrong: `firestore.indexes.json` declares
    // per-equality indexes, and Firestore merges them for exactly this query shape.
    const seedRows = (db: FakeFirestore): void => {
      db.seed('expenses', 'e1', { cycle_id: 4, status: 'approved', occurred_at: '2026-07-01T00:00:00.000Z' })
      db.seed('expenses', 'e2', { cycle_id: 4, status: 'pending_approval', occurred_at: '2026-07-02T00:00:00.000Z' })
    }
    const merged = new FakeFirestore({
      indexes: { expenses: [['cycle_id', 'occurred_at'], ['status', 'occurred_at']] },
    })
    seedRows(merged)
    const mergedRepo = new FirestoreRepo({ db: merged as unknown as Firestore, now: () => FROZEN })
    const page = await mergedRepo.list('expenses', {
      ...LIST_ALL,
      sortField: 'occurred_at',
      filters: [
        { field: 'cycle_id', op: '==', value: 4 },
        { field: 'status', op: '==', value: 'approved' },
      ],
    })
    expect(page.data.map((row) => row['id'])).toEqual(['e1'])

    // Half the merge is not a merge: drop one partner and the same query is refused.
    const half = new FakeFirestore({ indexes: { expenses: [['cycle_id', 'occurred_at']] } })
    seedRows(half)
    const halfRepo = new FirestoreRepo({ db: half as unknown as Firestore, now: () => FROZEN })
    await expect(
      halfRepo.list('expenses', {
        ...LIST_ALL,
        sortField: 'occurred_at',
        filters: [
          { field: 'cycle_id', op: '==', value: 4 },
          { field: 'status', op: '==', value: 'approved' },
        ],
      }),
    ).rejects.toThrow(/requires a composite index \[cycle_id, status, occurred_at\]/)
  })

  it('breaks a sort-key tie by document id in the query direction, so no row is served twice', async () => {
    // Every row written under the frozen clock shares `created_at`, and `orderedQuery` adds
    // `orderBy(__name__, direction)` with the same direction as the sort field (`api/lib/repo/firestore.ts:69-72`).
    // A tiebreak that ignores that direction contradicts `startAfter` and re-yields the row after the
    // anchor on the next page.
    const { repo } = adapter()
    for (const id of ['tie-a', 'tie-b', 'tie-c']) {
      await repo.create('expenses', { id, data: { seq: 1 }, actor: 'u1' })
    }
    const first = await repo.list('expenses', { ...LIST_ALL, sortField: 'created_at', limit: 2, direction: 'desc' })
    expect(first.data.map((row) => row['id'])).toEqual(['tie-c', 'tie-b'])
    const second = await repo.list('expenses', {
      ...LIST_ALL,
      sortField: 'created_at',
      limit: 2,
      direction: 'desc',
      cursor: first.next_cursor,
    })
    expect(second.data.map((row) => row['id'])).toEqual(['tie-a'])
    expect(second.next_cursor).toBeNull()
  })
})
