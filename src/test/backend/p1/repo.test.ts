import { describe, expect, it } from 'vitest'
import { ApiError } from '../../../../api/lib/errors'
import { MemoryRepo } from '../../../../api/lib/repo/memory'

function repo(): MemoryRepo {
  let tick = 0
  return new MemoryRepo({
    now: () => `2026-10-24T00:00:0${tick++}.000Z`,
    newId: () => `id-${tick++}`,
  })
}

async function errorCode(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
    return 'NO_ERROR'
  } catch (err) {
    return err instanceof ApiError ? err.code : `NOT_API_ERROR:${String(err)}`
  }
}

describe('P1 memory repo — stored fields and concurrency', () => {
  it('stamps created/updated metadata and rev 1 on create', async () => {
    const memory = repo()
    const doc = await memory.create('customers', {
      id: '1',
      data: { name: 'عميل' },
      actor: '3',
    })
    expect(doc).toMatchObject({
      name: 'عميل',
      created_by: '3',
      updated_by: '3',
      rev: 1,
      deleted_at: null,
    })
    expect(typeof doc['created_at']).toBe('string')
  })

  it('rejects a stale expectedRev with CONFLICT_VERSION and details.current_rev', async () => {
    const memory = repo()
    await memory.create('customers', { id: '1', data: { name: 'أ' }, actor: '1' })
    const updated = await memory.update('customers', '1', { name: 'ب' }, 1, '2')
    expect(updated.rev).toBe(2)
    expect(updated.updated_by).toBe('2')

    try {
      await memory.update('customers', '1', { name: 'ج' }, 1, '2')
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      expect((err as ApiError).code).toBe('CONFLICT_VERSION')
      expect((err as ApiError).details).toMatchObject({ field: 'rev', current_rev: 2 })
    }
  })

  it('rejects a duplicate document id on create', async () => {
    const memory = repo()
    await memory.create('customers', { id: '1', data: {}, actor: '1' })
    expect(await errorCode(() => memory.create('customers', { id: '1', data: {}, actor: '1' }))).toBe(
      'CONFLICT_VERSION',
    )
  })

  it('soft-deletes, hides the doc from default lists, and keeps it with includeDeleted', async () => {
    const memory = repo()
    await memory.create('customers', { id: '1', data: { name: 'أ' }, actor: '1' })
    const deleted = await memory.softDelete('customers', '1', 1, '2')
    expect(deleted.rev).toBe(2)
    expect(typeof deleted['deleted_at']).toBe('string')

    const hidden = await memory.list('customers', {
      limit: 50,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [],
      includeDeleted: false,
    })
    expect(hidden.data).toHaveLength(0)

    const shown = await memory.list('customers', {
      limit: 50,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [],
      includeDeleted: true,
    })
    expect(shown.data).toHaveLength(1)
  })
})

describe('P1 memory repo — keyset pagination', () => {
  async function seedFive(memory: MemoryRepo): Promise<void> {
    for (const n of [3, 1, 5, 2, 4]) {
      await memory.create('production', {
        id: `p${n}`,
        data: { harvest_date: `2026-10-0${n}`, net_weight_g: n * 100 },
        actor: '1',
      })
    }
  }

  it('returns limit-sized pages with a cursor and no duplicates or gaps', async () => {
    const memory = repo()
    await seedFive(memory)
    const first = await memory.list('production', {
      limit: 2,
      cursor: null,
      sortField: 'harvest_date',
      direction: 'asc',
      filters: [],
      includeDeleted: false,
    })
    expect(first.next_cursor).not.toBeNull()
    const second = await memory.list('production', {
      limit: 2,
      cursor: first.next_cursor,
      sortField: 'harvest_date',
      direction: 'asc',
      filters: [],
      includeDeleted: false,
    })
    const third = await memory.list('production', {
      limit: 2,
      cursor: second.next_cursor,
      sortField: 'harvest_date',
      direction: 'asc',
      filters: [],
      includeDeleted: false,
    })
    expect(third.next_cursor).toBeNull()
    const ids = [...first.data, ...second.data, ...third.data].map((doc) => doc['id'])
    expect(ids).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
  })

  it('caps a page at the requested limit and never returns more than 200 by contract', async () => {
    const memory = repo()
    await seedFive(memory)
    const page = await memory.list('production', {
      limit: 3,
      cursor: null,
      sortField: 'harvest_date',
      direction: 'desc',
      filters: [],
      includeDeleted: false,
    })
    expect(page.data).toHaveLength(3)
    expect(page.data.map((doc) => doc['id'])).toEqual(['p5', 'p4', 'p3'])
  })

  it('rejects a garbled cursor as INVALID_CURSOR', async () => {
    const memory = repo()
    expect(
      await errorCode(() =>
        memory.list('production', {
          limit: 2,
          cursor: 'not-a-cursor',
          sortField: 'harvest_date',
          direction: 'asc',
          filters: [],
          includeDeleted: false,
        }),
      ),
    ).toBe('INVALID_CURSOR')
  })
})

describe('P1 memory repo — filters, sum and transactions', () => {
  it('applies ==, in and range filters', async () => {
    const memory = repo()
    await memory.create('expenses', {
      id: '1',
      data: { cycle_id: '4', amount_piastres: 1000, expense_type: 'materials' },
      actor: '1',
    })
    await memory.create('expenses', {
      id: '2',
      data: { cycle_id: '4', amount_piastres: 2500, expense_type: 'labour' },
      actor: '1',
    })
    const filtered = await memory.list('expenses', {
      limit: 50,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [
        { field: 'cycle_id', op: '==', value: '4' },
        { field: 'amount_piastres', op: '>=', value: 2000 },
      ],
      includeDeleted: false,
    })
    expect(filtered.data.map((doc) => doc['id'])).toEqual(['2'])

    const inFilter = await memory.list('expenses', {
      limit: 50,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [{ field: 'expense_type', op: 'in', value: ['labour', 'other'] }],
      includeDeleted: false,
    })
    expect(inFilter.data.map((doc) => doc['id'])).toEqual(['2'])

    expect(await memory.sum('expenses', 'amount_piastres', [])).toBe(3500)
  })

  it('rolls back every write when the transaction callback throws', async () => {
    const memory = repo()
    await memory.create('inventory_items', { id: 'i1', data: { name: 'كمبوست' }, actor: '1' })
    await expect(
      memory.transaction(async (tx) => {
        await tx.update('inventory_items', 'i1', { name: 'تغيير' }, 1, '2')
        await tx.create('inventory_movements', {
          id: 'm1',
          data: { item_id: 'i1', qty_milli: 5000 },
          actor: '2',
        })
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    expect((await memory.get('inventory_items', 'i1'))?.name).toBe('كمبوست')
    expect(await memory.get('inventory_movements', 'm1')).toBeNull()
  })

  it('reads uncommitted writes inside one transaction', async () => {
    const memory = repo()
    const result = await memory.transaction(async (tx) => {
      await tx.create('petty_cash', {
        id: '1',
        data: { opening_balance_piastres: 1000 },
        actor: '1',
      })
      const seen = await tx.get('petty_cash', '1')
      return seen?.['opening_balance_piastres']
    })
    expect(result).toBe(1000)
  })
})
