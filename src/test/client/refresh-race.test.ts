import { describe, expect, it, vi } from 'vitest'
import { Runtime } from '@/src/hooks/runtime'
import { createDb, readRecord } from '@/src/lib/data/db'

/**
 * A write path asks the runtime for a fresh copy of the collection it touched
 * (`src/hooks/useWrites.ts:106`). If a full pull happens to be running at that instant, the request
 * is discarded outright — `refresh()` returns on `if (this.pulling)` and nothing re-runs it — so the
 * screen keeps the pre-write copy until the next periodic pull, up to a minute later, with no error
 * shown. The farmer sees «تم الدفع» and a total that has not moved.
 *
 * This is the deterministic half of the intermittent `ui/sales.test.tsx` failure seen under load: the
 * payment test sometimes reads the pre-payment invoice out of the cache. The test below is written
 * against the rule the plan states (a request for fresh data is never silently dropped), not against
 * the implementation, so it stays red until the runtime queues or re-runs the request.
 */

const SERVER_TIME = '2026-10-24T10:00:00.000Z'
const PAYMENT = {
  id: '95',
  invoice_id: '70',
  amount_piastres: 760_000,
  method: 'cash',
  occurred_at: '2026-10-24T10:00:00.000Z',
  rev: 1,
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function page(data: Array<Record<string, unknown>>): Response {
  return new Response(JSON.stringify({ data, next_cursor: null, server_time: SERVER_TIME }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('a collection refresh requested while a full pull is running', () => {
  it('still delivers the row the server has by the time it is asked', async () => {
    const db = createDb('refresh-race')
    const gate = deferred()
    let paymentsFetches = 0
    // What the server would answer right now. Captured when the request arrives, so the in-flight
    // pull carries the pre-payment answer even though it resolves after the payment exists.
    let paymentsRows: Array<Record<string, unknown>> = []

    const fetchImpl: typeof fetch = (input) => {
      const url = String(input)
      if (url.includes('/sync/payments')) {
        paymentsFetches += 1
        const answer = paymentsRows
        return gate.promise.then(() => page(answer))
      }
      return Promise.resolve(page([]))
    }

    const runtime = new Runtime({
      db,
      fetchImpl,
      collections: ['customers', 'payments'],
      now: () => Date.parse(SERVER_TIME),
      flushIntervalMs: 60_000,
      pullIntervalMs: 60_000,
    })
    runtime.api.setToken('not-a-deployed-token')

    // A full pull is under way, stuck on the payments page.
    const full = runtime.refresh()
    await vi.waitFor(() => {
      expect(paymentsFetches).toBe(1)
    })

    // The payment lands on the server, and the write path asks for the collection it touched.
    paymentsRows = [PAYMENT]
    const targeted = runtime.refresh({ collection: 'payments' })

    gate.resolve()
    await Promise.all([full, targeted])

    // Guards the fix at src/hooks/runtime.ts:287-299: a `refresh` that arrives during a pull queues
    //   (`deferredFullPull` / `deferredCollections`) and hands the caller a waiter promise instead of
    //   returning early, so the row lands.
    await expect(readRecord(db, 'payments', '95')).resolves.not.toBeNull()
  })
})
