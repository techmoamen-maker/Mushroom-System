import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ApiError } from '../../../../api/lib/errors'
import { MemoryRepo } from '../../../../api/lib/repo/memory'
import { SqliteRepo } from '../../../../api/lib/repo/sqlite'
import type { ListOptions, RepoBackend } from '../../../../api/lib/repo/repo'

/**
 * `MemoryRepo` answers every route test in this repo, so its semantics are the de-facto contract
 * even though production has never run on it. `SqliteRepo` is the durable backend that replaces it
 * when no Firebase credentials exist, so the two must not disagree: this file drives one suite
 * through both and pins that they answer identically.
 *
 * The last block tests what only a real database can be tested on — that a write survives the
 * process that made it.
 */

function options() {
  let n = 0
  return {
    now: () => `2026-11-01T00:00:${String(n++).padStart(2, '0')}.000Z`,
    newId: () => `id-${n++}`,
  }
}

const BACKENDS: Array<[string, () => RepoBackend]> = [
  ['memory', () => new MemoryRepo(options())],
  ['sqlite', () => new SqliteRepo({ ...options(), path: ':memory:' })],
]

function list(backend: RepoBackend, overrides: Partial<ListOptions> = {}): Promise<{
  data: Array<Record<string, unknown>>
  next_cursor: string | null
}> {
  return backend.list('items', {
    limit: 10,
    cursor: null,
    sortField: 'n',
    direction: 'asc',
    filters: [],
    includeDeleted: false,
    ...overrides,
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

async function seed(backend: RepoBackend): Promise<void> {
  for (const [id, n, status] of [
    ['a', 10, 'open'],
    ['b', 20, 'open'],
    ['c', 30, 'closed'],
    ['d', 40, 'open'],
    ['e', 50, 'closed'],
  ] as Array<[string, number, string]>) {
    await backend.create('items', { id, data: { n, status, note: null }, actor: '1' })
  }
}

describe.each(BACKENDS)('the %s backend honours the same contract', (_label, make) => {
  it('stamps metadata and rev 1, and refuses a duplicate id', async () => {
    const backend = make()
    const doc = await backend.create('items', { id: '1', data: { n: 1 }, actor: '7' })
    expect(doc).toMatchObject({ n: 1, created_by: '7', updated_by: '7', rev: 1, deleted_at: null })

    expect(await errorCode(() => backend.create('items', { id: '1', data: { n: 2 }, actor: '7' }))).toBe(
      'CONFLICT_VERSION',
    )
  })

  it('applies optimistic concurrency to every write', async () => {
    const backend = make()
    await backend.create('items', { id: '1', data: { n: 1 }, actor: '1' })
    const updated = await backend.update('items', '1', { n: 5 }, 1, '2')
    expect(updated).toMatchObject({ n: 5, rev: 2, updated_by: '2' })

    expect(await errorCode(() => backend.update('items', '1', { n: 6 }, 1, '2'))).toBe(
      'CONFLICT_VERSION',
    )
    expect(await errorCode(() => backend.update('items', 'nope', {}, 1, '2'))).toBe('NOT_FOUND')
    expect(await errorCode(() => backend.softDelete('items', 'nope', 1, '2'))).toBe('NOT_FOUND')
  })

  it('hides a soft-deleted document from reads but keeps it on request', async () => {
    const backend = make()
    await backend.create('items', { id: '1', data: { n: 1 }, actor: '1' })
    await backend.softDelete('items', '1', 1, '1')

    expect((await list(backend)).data).toEqual([])
    expect((await list(backend, { includeDeleted: true })).data).toMatchObject([
      { id: '1', deleted_at: expect.any(String) },
    ])
    expect(await errorCode(() => backend.update('items', '1', { n: 2 }, 1, '1'))).toBe(
      'CONFLICT_VERSION',
    )
  })

  it('filters with the same operators and null rules', async () => {
    const backend = make()
    await seed(backend)

    const eq = await list(backend, { filters: [{ field: 'status', op: '==', value: 'closed' }] })
    expect(eq.data.map((row) => row['id'])).toEqual(['c', 'e'])

    const inSet = await list(backend, {
      filters: [{ field: 'n', op: 'in', value: [10, 40] }],
    })
    expect(inSet.data.map((row) => row['id'])).toEqual(['a', 'd'])

    const atLeast = await list(backend, { filters: [{ field: 'n', op: '>=', value: 30 }] })
    expect(atLeast.data.map((row) => row['id'])).toEqual(['c', 'd', 'e'])

    // A stored null matches; a field that was never written does not.
    const isNull = await list(backend, { filters: [{ field: 'note', op: '==', value: null }] })
    expect(isNull.data.map((row) => row['id'])).toEqual(['a', 'b', 'c', 'd', 'e'])
    const missing = await list(backend, { filters: [{ field: 'never_written', op: '==', value: null }] })
    expect(missing.data).toEqual([])

    const emptyIn = await list(backend, { filters: [{ field: 'n', op: 'in', value: [] }] })
    expect(emptyIn.data).toEqual([])
  })

  it('pages in both directions and visits every row exactly once', async () => {
    for (const direction of ['asc', 'desc'] as const) {
      const backend = make()
      await seed(backend)
      const seen: string[] = []
      let cursor: string | null = null
      for (let guard = 0; guard < 10; guard++) {
        const page = await list(backend, { limit: 2, cursor, direction })
        seen.push(...page.data.map((row) => String(row['id'])))
        cursor = page.next_cursor
        if (cursor === null) {
          break
        }
      }
      expect(seen).toEqual(direction === 'asc' ? ['a', 'b', 'c', 'd', 'e'] : ['e', 'd', 'c', 'b', 'a'])
    }

    const backend = make()
    await seed(backend)
    const page = await list(backend, { limit: 2 })
    expect(await errorCode(() => list(backend, { limit: 2, cursor: 'not-a-cursor' }))).toBe(
      'INVALID_CURSOR',
    )
    // A cursor whose anchor row has gone is stale, not an empty page.
    await backend.softDelete('items', 'b', (await backend.get('items', 'b'))?.['rev'] as number, '1')
    expect(await errorCode(() => list(backend, { limit: 2, cursor: page.next_cursor }))).toBe(
      'INVALID_CURSOR',
    )
  })

  it('sums only live documents matching the filters, and refuses non-integers', async () => {
    const backend = make()
    await seed(backend)
    expect(await backend.sum('items', 'n', [])).toBe(150)
    expect(await backend.sum('items', 'n', [{ field: 'status', op: '==', value: 'open' }])).toBe(70)
    await backend.softDelete('items', 'e', 1, '1')
    expect(await backend.sum('items', 'n', [])).toBe(100)

    await backend.create('items', { id: 'f', data: { n: 1.5 }, actor: '1' })
    await expect(backend.sum('items', 'n', [])).rejects.toThrow(/integer/)
  })

  it('leaves nothing behind when a transaction throws', async () => {
    const backend = make()
    await backend.create('items', { id: '1', data: { n: 1 }, actor: '1' })
    await expect(
      backend.transaction(async (tx) => {
        await tx.update('items', '1', { n: 99 }, 1, '1')
        await tx.create('items', { id: '2', data: { n: 2 }, actor: '1' })
        throw new Error('business rule said no')
      }),
    ).rejects.toThrow(/business rule/)

    expect(await backend.get('items', '1')).toMatchObject({ n: 1, rev: 1 })
    expect(await backend.get('items', '2')).toBeNull()
  })
})

describe('the sqlite backend is durable, which the memory one cannot be', () => {
  it('reads back a write made by a previous process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mushroom-sqlite-'))
    const file = join(dir, 'farm.sqlite')
    try {
      const first = new SqliteRepo({ path: file })
      await first.create('cycles', { id: '9', data: { n: 1234567, status: 'open' }, actor: '1' })
      first.close()

      const reopened = new SqliteRepo({ path: file })
      expect(await reopened.get('cycles', '9')).toMatchObject({ n: 1234567, rev: 1 })
      expect(await reopened.sum('cycles', 'n', [])).toBe(1234567)
      reopened.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rolls a nested transaction back with its parent', async () => {
    const backend = new SqliteRepo({ path: ':memory:' })
    await expect(
      backend.transaction(async () => {
        await backend.create('items', { id: '1', data: { n: 1 }, actor: '1' })
        throw new Error('outer failed')
      }),
    ).rejects.toThrow(/outer failed/)
    expect(await backend.get('items', '1')).toBeNull()
  })
})
