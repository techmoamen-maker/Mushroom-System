import { beforeEach, describe, expect, it } from 'vitest'
import { MushroomDb } from '../../../src/lib/data/db'
import { enqueueWrite } from '../../../src/lib/data/outbox'
import { Runtime } from '../../../src/hooks/runtime'

/**
 * A cold open lands on `/lock`: the queue is durable in IndexedDB, the session token is not. The pull side
 * of the runtime already refuses to run without a token (`src/hooks/runtime.ts:321`); these cases pin that
 * the drain does too, because a 401 is a permanent failure (`src/lib/errors.ts:63`) and would roll a
 * farmer's offline write back and park it before they ever signed in.
 */

interface Call {
  method: string
  url: string
  authorization: string | null
}

let calls: Call[]
let fetchImpl: typeof fetch

beforeEach(() => {
  calls = []
  fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init?.headers)
    const method = init?.method ?? 'GET'
    calls.push({ method, url, authorization: headers.get('authorization') })
    if (method === 'POST' && url === '/api/customers') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(
        JSON.stringify({ data: { ...body, id: '7', rev: 1 } }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify({ data: [], next_cursor: null, server_time: '2026-11-04T10:00:00.000Z' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
})

function newRuntime(db: MushroomDb): Runtime {
  return new Runtime({ db, fetchImpl, baseUrl: '/api', collections: [] })
}

async function queueOneCustomer(db: MushroomDb): Promise<void> {
  await enqueueWrite(db, {
    collection: 'customers',
    op: 'create',
    docId: 'local-1',
    payload: {
      name: 'عميل بلا اتصال',
      type: 'wholesale',
      phone: null,
      credit_limit_piastres: 0,
      payment_terms_days: 30,
      is_active: true,
    },
    ifMatch: null,
  })
}

describe('the outbox waits for a session', () => {
  it('sends nothing and keeps the row pending while there is no token', async () => {
    const db = new MushroomDb(`no-session-pending-${String(Date.now())}`)
    await queueOneCustomer(db)
    const runtime = newRuntime(db)
    await runtime.countRows()

    await runtime.pump()

    expect(calls).toEqual([])
    expect(await db.outbox.where('state').equals('pending').count()).toBe(1)
    expect(await db.outbox.where('state').equals('failed').count()).toBe(0)
    // The optimistic cache row is still what the farmer typed, not rolled back.
    expect(await db.docs.get('customers/local-1')).toBeDefined()
    expect(runtime.sync.get().pendingCount).toBe(1)
  })

  it('drains the same row once the session exists, and the write carries the token', async () => {
    const db = new MushroomDb(`no-session-drain-${String(Date.now())}`)
    await queueOneCustomer(db)
    const runtime = newRuntime(db)
    await runtime.countRows()

    await runtime.pump()
    expect(calls).toEqual([])

    runtime.setToken('session-token')
    await runtime.pump()

    const posts = calls.filter((call) => call.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0]?.url).toBe('/api/customers')
    expect(posts[0]?.authorization).toBe('Bearer session-token')
    expect(await db.outbox.count()).toBe(0)
    expect(await db.docs.get('customers/local-1')).toMatchObject({ id: 'local-1' })
  })

  it('stops draining again when the session expires', async () => {
    const db = new MushroomDb(`no-session-expire-${String(Date.now())}`)
    await queueOneCustomer(db)
    const runtime = newRuntime(db)
    runtime.setToken('session-token')

    await runtime.pump()
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)

    // A second queued row, then the lock: the queue must not be flushed into a 401.
    await enqueueWrite(db, {
      collection: 'customers',
      op: 'create',
      docId: 'local-2',
      payload: {
        name: 'عميل ثانٍ',
        type: 'wholesale',
        phone: null,
        credit_limit_piastres: 0,
        payment_terms_days: 0,
        is_active: true,
      },
      ifMatch: null,
    })
    runtime.setToken(null)
    const before = calls.length

    await runtime.pump()

    expect(calls).toHaveLength(before)
    expect(await db.outbox.where('state').equals('pending').count()).toBe(1)
  })
})
