import { beforeEach, describe, expect, it } from 'vitest'
import { ClientError } from '../../../src/lib/errors'
import { formatEgp, lineValuePiastres, parseEgpToPiastres } from '../../../src/lib/money'
import { ApiClient } from '../../../src/lib/data/api-client'
import {
  backoffMs,
  enqueueWrite,
  flushOutbox,
  pathFor,
  type OutboxClient,
} from '../../../src/lib/data/outbox'
import { MushroomDb, getMeta, readRecord, SERVER_TIME_KEY } from '../../../src/lib/data/db'
import { pullCollection, syncAll } from '../../../src/lib/data/sync'

interface CallRecord {
  method: string
  path: string
  body?: unknown
  options?: Record<string, unknown>
}

class FakeClient implements OutboxClient {
  calls: CallRecord[] = []
  store = new Map<string, Record<string, unknown>>()
  failNext: ClientError | null = null
  serverErrors: ClientError[] = []

  private nextError(): ClientError | null {
    const error = this.serverErrors.shift() ?? this.failNext
    this.failNext = null
    return error ?? null
  }

  async post<T>(path: string, body: unknown, options?: Record<string, unknown>): Promise<T> {
    this.calls.push({ method: 'POST', path, body, options })
    const error = this.nextError()
    if (error !== null) {
      throw error
    }
    const record = { ...(body as Record<string, unknown>), id: '1', rev: 1 }
    this.store.set(`${path}/1`, record)
    return { data: record } as T
  }

  async patch<T>(path: string, body: unknown, options?: Record<string, unknown>): Promise<T> {
    this.calls.push({ method: 'PATCH', path, body, options })
    const error = this.nextError()
    if (error !== null) {
      throw error
    }
    const record = { ...(body as Record<string, unknown>), id: path.split('/').pop(), rev: 2 }
    return { data: record } as T
  }

  async delete<T>(path: string, options?: Record<string, unknown>): Promise<T> {
    this.calls.push({ method: 'DELETE', path, options })
    const error = this.nextError()
    if (error !== null) {
      throw error
    }
    return undefined as T
  }

  async get<T>(path: string): Promise<T> {
    this.calls.push({ method: 'GET', path })
    return { data: [], next_cursor: null, server_time: '2026-10-24T10:00:00.000Z' } as T
  }
}

let db: MushroomDb
let client: FakeClient
let clock: number

beforeEach(() => {
  db = new MushroomDb(`test-${Math.random().toString(36).slice(2)}`)
  client = new FakeClient()
  clock = Date.parse('2026-10-24T09:00:00.000Z')
})

describe('P4 — api client', () => {
  it('maps a server error envelope to ClientError with the Arabic message', async () => {
    const api = new ApiClient({
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'AUTH_INVALID_PIN',
              message: 'الرقم السري غلط',
              retryable: false,
              correlation_id: 'corr-1',
            },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    })
    await expect(api.login('1', '0000')).rejects.toMatchObject({
      code: 'AUTH_INVALID_PIN',
      message: 'الرقم السري غلط',
      retryable: false,
      correlationId: 'corr-1',
      status: 401,
    })
  })

  it('maps a transport failure to a retryable NETWORK_UNAVAILABLE', async () => {
    const api = new ApiClient({
      fetchImpl: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch,
    })
    const error = await api.get('/greenhouses').catch((err: unknown) => err)
    expect(error).toBeInstanceOf(ClientError)
    expect(error).toMatchObject({ code: 'NETWORK_UNAVAILABLE', retryable: true })
  })
})

describe('P4 — money helpers', () => {
  it('formats and parses piastres without float drift', () => {
    expect(formatEgp(45400)).toBe('454.00')
    expect(formatEgp(-5)).toBe('-0.05')
    expect(parseEgpToPiastres('454')).toBe(45400)
    expect(parseEgpToPiastres('454.5')).toBe(45450)
    expect(lineValuePiastres(1500, 1250)).toBe(1875)
    expect(() => parseEgpToPiastres('1.234')).toThrow()
  })
})

describe('P4 — outbox', () => {
  it('rolls a 4xx back to the previous cached state and surfaces the Arabic message', async () => {
    await db.docs.put({
      key: 'suppliers/1',
      collection: 'suppliers',
      id: '1',
      data: { name: 'قديم', type: 'compost' },
      rev: 1,
      updated_at: null,
      deleted_at: null,
    })
    await enqueueWrite(db, {
      collection: 'suppliers',
      op: 'update',
      docId: '1',
      payload: { name: 'جديد' },
      ifMatch: 1,
    })
    expect((await readRecord(db, 'suppliers', '1'))?.['name']).toBe('جديد')

    client.failNext = new ClientError({
      code: 'VALIDATION_FAILED',
      message: 'البيانات المدخلة غير صحيحة',
      status: 400,
      retryable: false,
    })
    const result = await flushOutbox(db, client, { now: () => clock })
    expect(result.stopped).toBe(true)
    expect(result.error?.code).toBe('VALIDATION_FAILED')
    expect(result.error?.message).toBe('البيانات المدخلة غير صحيحة')
    expect((await readRecord(db, 'suppliers', '1'))?.['name']).toBe('قديم')

    const failed = await db.outbox.toArray()
    expect(failed[0]).toMatchObject({ state: 'failed', error_code: 'VALIDATION_FAILED' })
  })

  it('retries a 5xx with backoff and creates the record exactly once', async () => {
    await enqueueWrite(db, {
      collection: 'suppliers',
      op: 'create',
      docId: '1',
      payload: { name: 'مورد', type: 'compost', payment_terms_days: 30, is_active: true },
    })
    client.serverErrors.push(
      new ClientError({
        code: 'INTERNAL',
        message: 'حصل خطأ غير متوقع، جرّب تاني',
        status: 500,
        retryable: true,
      }),
    )
    const first = await flushOutbox(db, client, { now: () => clock })
    expect(first.stopped).toBe(true)
    const pending = await db.outbox.toArray()
    expect(pending[0]).toMatchObject({ state: 'pending', attempts: 1 })
    expect(pending[0]?.next_retry_at).toBe(clock + backoffMs(1))

    const tooEarly = await flushOutbox(db, client, { now: () => clock })
    expect(tooEarly.sent).toBe(0)

    clock += backoffMs(1) + 1
    const second = await flushOutbox(db, client, { now: () => clock })
    expect(second.sent).toBe(1)
    expect(await db.outbox.count()).toBe(0)
    expect(client.store.size).toBe(1)

    // A duplicate flush has nothing left to send.
    const third = await flushOutbox(db, client, { now: () => clock })
    expect(third.sent).toBe(0)
    expect(client.calls.filter((call) => call.method === 'POST')).toHaveLength(2)
  })

  it('presents both versions on a 409 conflict', async () => {
    await db.docs.put({
      key: 'cycles/4',
      collection: 'cycles',
      id: '4',
      data: { current_phase: 'harvesting' },
      rev: 1,
      updated_at: null,
      deleted_at: null,
    })
    await enqueueWrite(db, {
      collection: 'cycles',
      op: 'update',
      docId: '4',
      payload: { current_phase: 'rest' },
      ifMatch: 1,
    })
    client.failNext = new ClientError({
      code: 'CONFLICT_VERSION',
      message: 'البيانات اتعدلت على جهاز تاني',
      status: 409,
      retryable: false,
      details: { current_rev: 5 },
    })
    const result = await flushOutbox(db, client, { now: () => clock })
    expect(result.error?.code).toBe('CONFLICT_VERSION')
    expect(result.error?.details).toMatchObject({
      local: { current_phase: 'harvesting' },
      current_rev: 5,
    })
    expect((await readRecord(db, 'cycles', '4'))?.['current_phase']).toBe('harvesting')
  })

  it('keeps the cached rev on an optimistic update so a later delete can send If-Match', async () => {
    await db.docs.put({
      key: 'inventory_items/1',
      collection: 'inventory_items',
      id: '1',
      data: { name: 'صنف', category: 'other' },
      rev: 3,
      updated_at: null,
      deleted_at: null,
    })
    await enqueueWrite(db, {
      collection: 'inventory_items',
      op: 'update',
      docId: '1',
      payload: { name: 'صنف معدّل' },
      ifMatch: 3,
    })
    const cached = await db.docs.get('inventory_items/1')
    expect(cached?.rev).toBe(3)
  })

  it('edit-then-delete before flush sends only one DELETE with the original rev', async () => {
    await db.docs.put({
      key: 'inventory_items/1',
      collection: 'inventory_items',
      id: '1',
      data: { name: 'صنف', category: 'other' },
      rev: 1,
      updated_at: null,
      deleted_at: null,
    })
    await enqueueWrite(db, {
      collection: 'inventory_items',
      op: 'update',
      docId: '1',
      payload: { name: 'صنف معدّل' },
      ifMatch: 1,
    })
    // The screen reads `row.rev` after the edit — now preserved (3rd arg null
    // simulates a screen that captured no rev at all).
    await enqueueWrite(db, {
      collection: 'inventory_items',
      op: 'delete',
      docId: '1',
      payload: null,
      ifMatch: null,
    })
    const result = await flushOutbox(db, client, { now: () => clock })
    expect(result.sent).toBe(1)
    expect(client.calls.filter((call) => call.method === 'PATCH')).toHaveLength(0)
    const deletes = client.calls.filter((call) => call.method === 'DELETE')
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.options?.['ifMatch']).toBe(1)
    expect(await db.outbox.count()).toBe(0)
    expect((await readRecord(db, 'inventory_items', '1'))?.['deleted_at']).not.toBeNull()
  })

  it('update+update coalesces to a single PATCH with the latest payload and original ifMatch', async () => {
    await db.docs.put({
      key: 'customers/1',
      collection: 'customers',
      id: '1',
      data: { name: 'عميل', credit_limit_piastres: 500000 },
      rev: 2,
      updated_at: null,
      deleted_at: null,
    })
    await enqueueWrite(db, {
      collection: 'customers',
      op: 'update',
      docId: '1',
      payload: { credit_limit_piastres: 700000 },
      ifMatch: 2,
    })
    await enqueueWrite(db, {
      collection: 'customers',
      op: 'update',
      docId: '1',
      payload: { credit_limit_piastres: 900000 },
      ifMatch: null,
    })
    await flushOutbox(db, client, { now: () => clock })
    const patches = client.calls.filter((call) => call.method === 'PATCH')
    expect(patches).toHaveLength(1)
    expect(patches[0]?.options?.['ifMatch']).toBe(2)
    expect((patches[0]?.body as Record<string, unknown>)?.['credit_limit_piastres']).toBe(900000)
  })

  it('create+delete cancels the create with no server traffic', async () => {
    await enqueueWrite(db, {
      collection: 'customers',
      op: 'create',
      docId: '1',
      payload: { name: 'عميل مؤقت' },
      ifMatch: null,
    })
    await enqueueWrite(db, {
      collection: 'customers',
      op: 'delete',
      docId: '1',
      payload: null,
      ifMatch: null,
    })
    const result = await flushOutbox(db, client, { now: () => clock })
    expect(result.sent).toBe(0)
    expect(client.calls).toHaveLength(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await db.docs.get('customers/1')).toBeUndefined()
  })

  it('drains in order and maps collections to their API paths', async () => {
    expect(pathFor('price_list_items')).toBe('/price-list-items')
    expect(pathFor('petty_cash_transfers')).toBe('/petty-cash/transfers')
    await enqueueWrite(db, {
      collection: 'suppliers',
      op: 'create',
      docId: '1',
      payload: { name: 'أ' },
      idempotencyKey: 'key-1',
    })
    await enqueueWrite(db, {
      collection: 'customers',
      op: 'create',
      docId: '1',
      payload: { name: 'ب' },
      idempotencyKey: 'key-2',
    })
    const result = await flushOutbox(db, client, { now: () => clock })
    expect(result.sent).toBe(2)
    expect(client.calls.map((call) => call.path)).toEqual(['/suppliers', '/customers'])
    expect(client.calls[0]?.options?.['idempotencyKey']).toBe('key-1')
    expect(client.calls[1]?.options?.['idempotencyKey']).toBe('key-2')
  })
})

describe('P4 — sync', () => {
  it('applies a delta, stores server_time, and uses it as the next since', async () => {
    const calls: string[] = []
    const syncClient = {
      async get<T>(path: string): Promise<T> {
        calls.push(path)
        return {
          data: [
            { id: '1', name: 'صوبة 1', updated_at: '2026-10-24T09:59:00.000Z', rev: 1 },
          ],
          next_cursor: null,
          server_time: '2026-10-24T10:00:00.000Z',
        } as T
      },
    }
    const result = await pullCollection(db, syncClient, 'greenhouses')
    expect(result.records).toBe(1)
    expect((await readRecord(db, 'greenhouses', '1'))?.['name']).toBe('صوبة 1')

    const all = await syncAll(db, syncClient, ['greenhouses'])
    expect(all.serverTime).toBe('2026-10-24T10:00:00.000Z')
    expect(await getMeta(db, SERVER_TIME_KEY)).toBe('2026-10-24T10:00:00.000Z')
    expect(calls[1]).toContain('since=2026-10-24T10%3A00%3A00.000Z')
  })

  it('does not clobber a record with an unsent local write', async () => {
    await enqueueWrite(db, {
      collection: 'greenhouses',
      op: 'update',
      docId: '1',
      payload: { name: 'محلي' },
      ifMatch: 1,
    })
    const syncClient = {
      async get<T>(): Promise<T> {
        return {
          data: [{ id: '1', name: 'من السيرفر', updated_at: '2026-10-24T09:59:00.000Z' }],
          next_cursor: null,
          server_time: '2026-10-24T10:00:00.000Z',
        } as T
      },
    }
    const result = await pullCollection(db, syncClient, 'greenhouses')
    expect(result.records).toBe(0)
    expect((await readRecord(db, 'greenhouses', '1'))?.['name']).toBe('محلي')
  })
})
