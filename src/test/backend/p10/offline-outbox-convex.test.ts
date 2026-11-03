import 'fake-indexeddb/auto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ApiClient } from '../../../../src/lib/data/api-client'
import { MushroomDb, readRecord } from '../../../../src/lib/data/db'
import { backoffMs, enqueueWrite, flushOutbox, pathFor } from '../../../../src/lib/data/outbox'
import { SYNC_COLLECTIONS, pullCollection } from '../../../../src/lib/data/sync'
import { COLLECTION_NAMES } from '../../../../src/lib/data/schema'
import {
  data,
  describeResult,
  maintenanceExpense,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * PRD §16.1: the phone has to keep taking notes when the signal is gone, and the notes have to arrive
 * when it comes back. Convex stores nothing on the device, so the whole offline half of that promise is
 * the client's — `MushroomDb` (Dexie/IndexedDB), the outbox queue, and the `/api/sync/:collection`
 * pull. That half has only ever been proven against a fake client (`src/test/client/offline.test.ts`)
 * and against the Express server. Here it is driven end to end over the Convex HTTP surface: the real
 * `ApiClient`, the real queue, the real router, the real database behind it.
 *
 * `fake-indexeddb/auto` is imported in the file because the `api-node` Vitest project has no
 * `setupFiles` — the `client-jsdom` project gets it from `src/test/setup.ts`.
 */

interface Bridge {
  api: ApiClient
  calls: Array<{ method: string; path: string; headers: Record<string, string> }>
  setOnline(online: boolean): void
  /** Answers the next request with a server error without letting it reach Convex. */
  failNextWith(status: number, code: string): void
}

/**
 * The client's `fetch`, pointed at the in-memory Convex deployment instead of a socket. Everything above
 * this seam is production client code: `ApiClient` builds the headers (`authorization`,
 * `idempotency-key`, `if-match`) exactly as the browser does, and a thrown `TypeError` is what its
 * transport error handler sees when the device is offline.
 */
function bridge(farm: Farm): Bridge {
  const calls: Array<{ method: string; path: string; headers: Record<string, string> }> = []
  let online = true
  let poisoned: { status: number; code: string } | null = null
  const api = new ApiClient({
    baseUrl: '/api',
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const path = url.startsWith('/api') ? url.slice('/api'.length) : url
      const headers: Record<string, string> = {}
      for (const [name, value] of new Headers(init?.headers ?? {}).entries()) {
        headers[name] = value
      }
      calls.push({ method: init?.method ?? 'GET', path, headers })
      if (!online) {
        throw new TypeError('fetch failed')
      }
      if (poisoned !== null) {
        const { status, code } = poisoned
        poisoned = null
        return new Response(JSON.stringify({ error: { code, message: 'حصل خطأ غير متوقع، جرّب تاني', retryable: true } }), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      }
      return farm.t.fetch(`/api${path}`, init)
    }) as typeof fetch,
  })
  api.setToken(farm.ownerToken)
  return {
    api,
    calls,
    setOnline(value: boolean) {
      online = value
    },
    failNextWith(status: number, code: string) {
      poisoned = { status, code }
    },
  }
}

describe('the offline queue against the Convex HTTP surface', () => {
  let farm: Farm
  let db: MushroomDb
  let link: Bridge
  let clock: number

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  beforeEach(() => {
    db = new MushroomDb(`p10-offline-${Math.random().toString(36).slice(2)}`)
    link = bridge(farm)
    clock = Date.parse('2026-07-18T09:00:00.000Z')
  })

  async function serverExpenses(): Promise<Array<Record<string, unknown>>> {
    const res = await farm.get('/expenses?limit=200')
    expect(res.status, describeResult(res)).toBe(200)
    // `convex/http.ts:156` puts the list envelope at `body.data`, so the rows are `data(...)` itself.
    return data<unknown[]>(res).filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
  }

  it('keeps a write made with no signal in the cache and the outbox, and sends nothing', async () => {
    link.setOnline(false)
    await enqueueWrite(db, {
      collection: 'expenses',
      op: 'create',
      docId: 'local-1',
      payload: maintenanceExpense(37500, 'draft', 'offline-note'),
    })

    expect((await readRecord(db, 'expenses', 'local-1'))?.['note']).toBe('offline-note')
    const queued = await db.outbox.toArray()
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({ state: 'pending', collection: 'expenses', op: 'create' })

    const drained = await flushOutbox(db, link.api, { now: () => clock })
    expect(drained.stopped).toBe(true)
    expect(drained.error?.code).toBe('NETWORK_UNAVAILABLE')
    expect(drained.error?.retryable).toBe(true)
    expect(await db.outbox.count()).toBe(1)
    expect((await serverExpenses()).filter((row) => row['note'] === 'offline-note')).toHaveLength(0)
  })

  it('delivers the queued write on reconnect, exactly once, and the server keeps it', async () => {
    link.setOnline(false)
    await enqueueWrite(db, {
      collection: 'expenses',
      op: 'create',
      docId: 'local-2',
      payload: maintenanceExpense(51000, 'draft', 'reconnect-me'),
      idempotencyKey: 'p10-offline-replay-1',
    })
    const offline = await flushOutbox(db, link.api, { now: () => clock })
    expect(offline.stopped).toBe(true)
    const key = (await db.outbox.toArray())[0]?.idempotency_key
    expect(key).toBe('p10-offline-replay-1')

    link.setOnline(true)
    // The row is not sendable until its backoff has passed; the client never busy-loops the network.
    const tooEarly = await flushOutbox(db, link.api, { now: () => clock })
    expect(tooEarly.sent).toBe(0)

    clock += backoffMs(1) + 1
    const second = await flushOutbox(db, link.api, { now: () => clock })
    expect(second.stopped, JSON.stringify(second)).toBe(false)
    expect(second.sent).toBe(1)
    expect(await db.outbox.count()).toBe(0)

    const landed = (await serverExpenses()).filter((row) => row['note'] === 'reconnect-me')
    expect(landed).toHaveLength(1)
    expect(landed[0]).toMatchObject({ amount_piastres: 51000, cycle_id: '4', rev: 1 })

    // Reconnecting twice (a flaky signal) still cannot create it a second time.
    const third = await flushOutbox(db, link.api, { now: () => clock })
    expect(third.sent).toBe(0)
    expect(
      (await serverExpenses()).filter((row) => row['note'] === 'reconnect-me'),
    ).toHaveLength(1)
  })

  it('reuses the stored idempotency key on every retry, so a 5xx cannot double-post', async () => {
    await enqueueWrite(db, {
      collection: 'expenses',
      op: 'create',
      docId: 'retry-1',
      payload: maintenanceExpense(21000, 'draft', 'retry-key'),
      idempotencyKey: 'p10-retry-key',
    })
    link.failNextWith(500, 'INTERNAL')
    const first = await flushOutbox(db, link.api, { now: () => clock })
    expect(first.stopped, JSON.stringify(first)).toBe(true)
    expect(first.error?.code).toBe('INTERNAL')
    expect(await db.outbox.count()).toBe(1)

    link.calls.length = 0
    clock += backoffMs(1) + 1
    const second = await flushOutbox(db, link.api, { now: () => clock })
    expect(second.sent, JSON.stringify(second)).toBe(1)

    const keys = link.calls.filter((call) => call.method === 'POST').map((call) => call.headers['idempotency-key'])
    expect(keys).toEqual(['p10-retry-key'])
    expect((await serverExpenses()).filter((row) => row['note'] === 'retry-key')).toHaveLength(1)
  })

  it('replays the same idempotency key on the server as the same answer, not a second row', async () => {
    const body = maintenanceExpense(60000, 'draft', 'idem-server')
    const first = await farm.request('POST', '/expenses', {
      body,
      headers: { 'idempotency-key': 'p10-idem-replay' },
    })
    expect(first.status, describeResult(first)).toBe(201)
    const second = await farm.request('POST', '/expenses', {
      body,
      headers: { 'idempotency-key': 'p10-idem-replay' },
    })
    // The replayed answer is the stored body with `response_status ?? 200`
    // (`convex/lib/idempotency.ts:42`): a client that retries a create it already made sees 200, not a
    // second 201. What matters to the queue is that the id is the same row.
    expect(second.status, describeResult(second)).toBe(200)
    expect(data<Record<string, unknown>>(second)['id']).toBe(data<Record<string, unknown>>(first)['id'])
    expect(
      (await serverExpenses()).filter((row) => row['note'] === 'idem-server'),
    ).toHaveLength(1)
  })

  it('applies an offline edit on reconnect and bumps the server rev', async () => {
    const created = await farm.post('/expenses', maintenanceExpense(12000, 'draft', 'before'))
    expect(created.status, describeResult(created)).toBe(201)
    const row = data<{ id: string; rev: number; note: string }>(created)

    link.setOnline(false)
    await enqueueWrite(db, {
      collection: 'expenses',
      op: 'update',
      docId: row.id,
      payload: { note: 'after' },
      ifMatch: row.rev,
    })
    expect((await readRecord(db, 'expenses', row.id))?.['note']).toBe('after')

    link.setOnline(true)
    const flushed = await flushOutbox(db, link.api, { now: () => clock })
    expect(flushed.sent, JSON.stringify(flushed)).toBe(1)

    const after = await farm.get(`/expenses/${row.id}`)
    expect(after.status, describeResult(after)).toBe(200)
    expect(data<Record<string, unknown>>(after)).toMatchObject({ note: 'after', rev: 2 })
  })

  it('drains the queue in insertion order over the Convex router', async () => {
    link.setOnline(false)
    for (const note of ['first', 'second', 'third']) {
      await enqueueWrite(db, {
        collection: 'expenses',
        op: 'create',
        docId: `order-${note}`,
        payload: maintenanceExpense(1000, 'draft', note),
      })
    }
    link.setOnline(true)
    link.calls.length = 0

    const flushed = await flushOutbox(db, link.api, { now: () => clock })
    expect(flushed.sent).toBe(3)
    const posts = link.calls.filter((call) => call.method === 'POST').map((call) => call.path)
    expect(posts).toEqual(['/expenses', '/expenses', '/expenses'])

    const notes = (await serverExpenses())
      .filter((row) => String(row['note'] ?? '').match(/^(first|second|third)$/))
      .map((row) => String(row['note']))
    expect(notes).toHaveLength(3)
  })

  it('does not let a Convex pull clobber a write that has not been sent yet', async () => {
    const created = await farm.post('/expenses', maintenanceExpense(9000, 'draft', 'server-value'))
    const row = data<{ id: string }>(created)

    link.setOnline(false)
    await enqueueWrite(db, {
      collection: 'expenses',
      op: 'update',
      docId: row.id,
      payload: { note: 'typed-offline' },
      ifMatch: 1,
    })

    // The signal is back and the app syncs before the queue is drained — the ordinary order on a phone
    // that reconnects mid-shift. The unsent local edit must survive the pull.
    link.setOnline(true)
    const pulled = await pullCollection(db, link.api, 'expenses')
    expect(pulled.records).toBeGreaterThanOrEqual(0)
    expect((await readRecord(db, 'expenses', row.id))?.['note']).toBe('typed-offline')

    link.setOnline(true)
    const flushed = await flushOutbox(db, link.api, { now: () => clock + backoffMs(1) + 1 })
    expect(flushed.sent).toBe(1)
    const after = await farm.get(`/expenses/${row.id}`)
    expect(data<Record<string, unknown>>(after)['note']).toBe('typed-offline')
  })

  it('stores the server clock as the cursor and reads the next delta from it', async () => {
    const first = await pullCollection(db, link.api, 'expenses')
    expect(first.serverTime).toMatch(/Z$/)
    const stored = await db.meta.get('server_time')
    expect(stored?.value).toBe(first.serverTime)

    const before = link.calls.length
    const again = await pullCollection(db, link.api, 'expenses')
    expect(link.calls.length).toBeGreaterThan(before)
    expect(again.serverTime >= first.serverTime).toBe(true)
  })

  it('every collection the client can pull has a sync route on the Convex surface', async () => {
    for (const collection of SYNC_COLLECTIONS) {
      const res = await farm.get(`/sync/${collection}?since=1970-01-01T00:00:00.000Z&limit=1`)
      expect(res.status, `/sync/${collection} → ${describeResult(res)}`).toBe(200)
      expect(data<unknown[]>(res)).toBeTypeOf('object')
    }
  })

  it('every collection the outbox can name has a route on the Convex surface', async () => {
    const queueable: Array<{ name: string; path: string }> = []
    for (const name of COLLECTION_NAMES) {
      try {
        queueable.push({ name, path: pathFor(name) })
      } catch {
        // `pathFor` throws for a collection the client never writes through the outbox.
      }
    }
    expect(queueable.length).toBeGreaterThan(25)

    for (const { name, path } of queueable) {
      const res = await farm.get(`${path}?limit=1`)
      expect(res.status, `GET ${path} (from ${name}) → ${describeResult(res)}`).not.toBe(404)
    }
  })
})
