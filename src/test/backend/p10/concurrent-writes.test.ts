import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import {
  data,
  describeResult,
  errorCode,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * Replayed and concurrent writes: one intent, one record. Ported from
 * `src/test/backend/p8/concurrent-writes.test.ts` to the final Convex backend.
 *
 * The machinery is `convex/lib/idempotency.ts` (reserve at `:63`, replay at `:40-46`, mismatch at `:38`,
 * in-flight conflict at `:47`, release on failure at `:73`, stamp done at `:76-80`) and
 * `convex/lib/crud.ts:126` for the `rev`/`if-match` optimistic concurrency.
 *
 * WHAT THE PORT CHANGED, and why every change is a tightening:
 *
 * 1. **The read-outside-the-transaction window is gone, so the assertions got exact.** The p8 twin had
 *    to settle for `toBeLessThanOrEqual(1)` and recorded the double-booking risk as UNVERIFIED, because
 *    `api/routes/sales.ts:398-408` read the invoice totals *before* the payment transaction opened and
 *    only `MemoryRepo`'s accident hid it. Here `convex/sales_ops.ts:624` reads `invoiceTotals` inside
 *    the same mutation that inserts the payment, and `convex/lib/idempotency.ts:63` reserves inside that
 *    same transaction. The guarantee is the route's, not the adapter's, so the racing payment case
 *    asserts exactly one `201` and exactly one `OVERPAYMENT`, and the racing create asserts exactly one
 *    `201` plus one replayed `200`.
 * 2. **How the races actually run here, stated plainly.** `convex-test` holds a single top-level
 *    transaction lock (`node_modules/convex-test/dist/index.js:2105-2125`; a mutation started from an
 *    HTTP action is not nested, so it takes that lock), so two unresolved `farm.request` promises are
 *    serialised — the loser starts after the winner committed. A real deployment reaches the same
 *    observable answer a different way: the conflicting transaction aborts and is retried, and after the
 *    retry it reads the committed key and the committed totals. What is UNVERIFIED here is the
 *    abort/retry path itself, not the invariant — no in-memory harness exercises it. The row-count and
 *    money assertions are the ones that hold in both worlds, and they are the ones that would catch a
 *    duplicate booking.
 * 3. **No cost rows, because nothing here reads them.** The p8 fixture called `addCycle4Costs` for every
 *    suite; no assertion in this file touches a cost or a margin, and an invoice line's value comes from
 *    `qty_milli × unit_price_piastres` (`convex/sales_ops.ts:340`). The `cycle_id: '4'` the lines use is
 *    the seeded active cycle (`convex/seed.ts:90`), and the seeded `meta` counters
 *    (`convex/seed.ts:221`) hold no `invoices` key, so the first invoice of each farm is id `'1'`.
 * 4. **Every test owns its farm.** The p8 file shared one farm across a `beforeAll` and let test 2 reuse
 *    test 1's spent key and test 5 expire it, so the suite had an order dependency. Each case below
 *    starts a fresh in-memory deployment, which is also what lets the counts be absolute.
 */

const LINE_VALUE = 2_000_000 // divRound(1 000 000 × 2 000, 1 000)

/** Mirrors `stableStringify` at `convex/lib/crypto.ts:98-110`; re-derived, not imported — see note 5. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`
}

/**
 * Key row id derivation, mirroring `convex/lib/idempotency.ts:31`: `sha256(endpoint:userId:key)`.
 * Every key this file expires belongs to an invoice posted as the owner (user `1`), whose scope
 * endpoint is `sales:createInvoice` — the only caller `expireKey` needs to find.
 */
function keyIdOf(key: string): string {
  return createHash('sha256').update(`sales:createInvoice:1:${key}`).digest('hex')
}

/**
 * 5. `hashOf`/`keyIdOf` re-implement the product's derivation with `node:crypto` instead of importing
 * `sha256Hex`/`stableStringify` from `convex/lib/crypto.ts`, so a fixture assertion like
 * `request_hash === hashOf(body)` cannot pass by agreeing with a broken implementation. It is the same
 * choice the p8 twin makes against `api/lib/idempotency.ts`.
 */
function hashOf(body: unknown): string {
  return createHash('sha256').update(canonical(body)).digest('hex')
}

function invoiceBody(notes: string): Record<string, unknown> {
  return {
    customer_id: '1',
    issued_at: '2026-07-18T12:00:00.001Z',
    notes,
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  }
}

/** The same invoice with one leg changed — a different intent under the same key. */
function otherIntentBody(notes: string): Record<string, unknown> {
  return {
    customer_id: '1',
    issued_at: '2026-07-18T12:00:00.001Z',
    notes,
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2001 }],
  }
}

interface ListPage {
  data: Array<Record<string, unknown>>
  next_cursor: string | null
}

async function listRows(farm: Farm, path: string): Promise<Array<Record<string, unknown>>> {
  const res = await farm.get(path)
  if (res.status !== 200) {
    throw new Error(`list ${path} failed: ${describeResult(res)}`)
  }
  return (res.body as unknown as ListPage).data
}

async function countRows(farm: Farm, path: string): Promise<number> {
  return (await listRows(farm, path)).length
}

/**
 * Key rows read straight off the in-memory database, because `idempotency_keys` is server state with no
 * read route: `convex/data.ts` serves only the resources in `convex/lib/resources.ts`, and
 * `/sync/idempotency_keys` is refused with `SYNC_NOT_SUPPORTED`. Reads only — no row is written here.
 */
async function keyRowsFor(farm: Farm, key: string): Promise<Array<Record<string, unknown>>> {
  return await farm.t.query(async (ctx: QueryCtx): Promise<Array<Record<string, unknown>>> => {
    const rows = await ctx.db
      .query('idempotency_keys')
      .withIndex('by_key', (q) => q.eq('key', key))
      .collect()
    return rows.map((row) => ({
      id: row.id,
      key: row.key,
      status: row.status,
      request_hash: row.request_hash,
      response_status: row.response_status,
      expires_at: row.expires_at,
    }))
  })
}

/**
 * Moves one key's expiry into the past so the 24 h TTL (`convex/lib/idempotency.ts:12`) can be crossed
 * without waiting. A clock fixture on a row the API itself created, not a business row seeded around a
 * validator — the p8 twin does the same with `farm.repo.update`
 * (`p8/concurrent-writes.test.ts:167-173`).
 */
async function expireKey(farm: Farm, key: string): Promise<void> {
  const docId = keyIdOf(key)
  await farm.t.run(async (ctx: MutationCtx): Promise<void> => {
    const row = await ctx.db
      .query('idempotency_keys')
      .withIndex('by_app_id', (q) => q.eq('id', docId))
      .first()
    if (row === null) {
      throw new Error(`missing idempotency fixture for ${key}`)
    }
    await ctx.db.patch(row._id, { expires_at: '2000-01-01T00:00:00.001Z' })
  })
}

/** `p8/farm-harness.ts:188 addWholesaleCustomer`, created over `POST /api/customers`. */
async function addWholesaleCustomer(farm: Farm): Promise<void> {
  const res = await farm.post('/customers', {
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: null,
    credit_limit_piastres: 0,
    payment_terms_days: 30,
    is_active: true,
    notes: null,
  })
  if (res.status !== 201) {
    throw new Error(`customer create failed: ${describeResult(res)}`)
  }
}

async function makeInvoice(farm: Farm, key: string, notes: string): Promise<string> {
  const res = await farm.request('POST', '/invoices', {
    body: invoiceBody(notes),
    headers: { 'idempotency-key': key },
  })
  if (res.status !== 201) {
    throw new Error(`invoice fixture failed: ${describeResult(res)}`)
  }
  return String(data<Record<string, unknown>>(res)['id'])
}

function paymentBody(farm: Farm, key: string, invoiceId: string, amountPiastres: number) {
  return farm.request('POST', `/invoices/${invoiceId}/payments`, {
    body: {
      amount_piastres: amountPiastres,
      method: 'cash',
      occurred_at: '2026-07-18T13:00:00.001Z',
    },
    headers: { 'idempotency-key': key },
  })
}

function invoiceOf(farm: Farm, invoiceId: string): Promise<ApiResult> {
  return farm.get(`/invoices/${invoiceId}`)
}

describe('one idempotency key creates one record', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startConvexFarm()
    await addWholesaleCustomer(farm)
  })

  afterEach(async () => {
    await farm.close()
  })

  it('answers a replayed key with the stored response and creates nothing new', async () => {
    const first = await farm.request('POST', '/invoices', {
      body: invoiceBody('seq'),
      headers: { 'idempotency-key': 'p10-seq-key' },
    })
    expect(first.status, describeResult(first)).toBe(201)

    const second = await farm.request('POST', '/invoices', {
      body: invoiceBody('seq'),
      headers: { 'idempotency-key': 'p10-seq-key' },
    })
    expect(second.headers.get('idempotent-replay')).toBe('true')
    expect(second.status, describeResult(second)).toBe(200)
    expect(second.body).toEqual(first.body)
    expect(await countRows(farm, '/invoices?limit=200')).toBe(1)
    const rows = await keyRowsFor(farm, 'p10-seq-key')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['status']).toBe('done')
    expect(rows[0]?.['request_hash']).toBe(hashOf(invoiceBody('seq')))
  })

  it('refuses the same key carrying a different body', async () => {
    await makeInvoice(farm, 'p10-mismatch-key', 'the first intent')
    const changed = await farm.request('POST', '/invoices', {
      body: otherIntentBody('a different intent under a reused key'),
      headers: { 'idempotency-key': 'p10-mismatch-key' },
    })
    expect(changed.status, describeResult(changed)).toBe(409)
    expect(errorCode(changed)).toBe('IDEMPOTENCY_MISMATCH')
    expect(changed.headers.get('idempotent-replay')).toBeNull()
    expect(await countRows(farm, '/invoices?limit=200')).toBe(1)
    // The refusal left the original reservation exactly as the first request stored it.
    const rows = await keyRowsFor(farm, 'p10-mismatch-key')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['status']).toBe('done')
    expect(rows[0]?.['request_hash']).toBe(hashOf(invoiceBody('the first intent')))
  })

  it('creates exactly one invoice when two identical requests share one key', async () => {
    const post = () =>
      farm.request('POST', '/invoices', {
        body: invoiceBody('race'),
        headers: { 'idempotency-key': 'p10-race-key' },
      })
    // Two unresolved promises, fired together — see note 2 in the header for what serialises them.
    const [a, b] = await Promise.all([post(), post()])

    expect(await countRows(farm, '/invoices?limit=200')).toBe(1)
    expect([a.status, b.status].sort(), `${describeResult(a)} | ${describeResult(b)}`).toEqual([
      200, 201,
    ])
    const winner = a.status === 201 ? a : b
    const loser = a.status === 201 ? b : a
    expect(loser.headers.get('idempotent-replay')).toBe('true')
    // The loser is handed the winner's answer, not a re-read of the row: same id, same invoice_no.
    expect(loser.body).toEqual(winner.body)
    expect(data<Record<string, unknown>>(loser)['id']).toBe(
      data<Record<string, unknown>>(winner)['id'],
    )
    expect(data<Record<string, unknown>>(loser)['invoice_no']).toBe(
      data<Record<string, unknown>>(winner)['invoice_no'],
    )
    expect(await keyRowsFor(farm, 'p10-race-key')).toHaveLength(1)
  })

  it('leaves no tombstone key behind a failed create', async () => {
    const failing = await farm.request('POST', '/invoices', {
      body: {
        customer_id: '1',
        issued_at: '2026-07-18T12:00:00.001Z',
        lines: [{ cycle_id: '99', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
      },
      headers: { 'idempotency-key': 'p10-failed-key' },
    })
    // p8 could only assert ">= 400". On this backend the missing cycle is found inside the reservation's
    // own `run` closure (`convex/sales_ops.ts:359-362`), so the code is pinned rather than bounded.
    expect(failing.status, describeResult(failing)).toBe(404)
    expect(errorCode(failing)).toBe('NOT_FOUND')
    expect(await keyRowsFor(farm, 'p10-failed-key')).toHaveLength(0)
    expect(await countRows(farm, '/invoices?limit=200')).toBe(0)

    const retry = await farm.request('POST', '/invoices', {
      body: invoiceBody('after a failed attempt'),
      headers: { 'idempotency-key': 'p10-failed-key' },
    })
    // INV-4: a swallowed failure must not haunt the retry. If the error response had been stored under
    // the key, every later attempt would replay the 4xx and the sale would be unrecordable for 24 h.
    expect(retry.status, describeResult(retry)).toBe(201)
    expect(retry.headers.get('idempotent-replay')).toBeNull()
    expect(await keyRowsFor(farm, 'p10-failed-key')).toHaveLength(1)
  })

  it('stops replaying a key once it has expired', async () => {
    const firstInvoiceId = await makeInvoice(farm, 'p10-expiring-key', 'seq')
    expect(await keyRowsFor(farm, 'p10-expiring-key')).toHaveLength(1)
    await expireKey(farm, 'p10-expiring-key')

    const res = await farm.request('POST', '/invoices', {
      body: invoiceBody('seq'),
      headers: { 'idempotency-key': 'p10-expiring-key' },
    })
    // PLAN-backend.md: TTL 24 h — after it, the same key is a new request, not a replay.
    expect(res.status, describeResult(res)).toBe(201)
    expect(res.headers.get('idempotent-replay')).toBeNull()
    expect(String(data<Record<string, unknown>>(res)['id'])).not.toBe(firstInvoiceId)
    expect(await countRows(farm, '/invoices?limit=200')).toBe(2)
    // The expired row was reused, not duplicated: one row for the key, and it answers the new intent.
    const after = await keyRowsFor(farm, 'p10-expiring-key')
    expect(after).toHaveLength(1)
    expect(after[0]?.['status']).toBe('done')
  })
})

describe('an invoice cannot be paid twice over', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startConvexFarm()
    await addWholesaleCustomer(farm)
  })

  afterEach(async () => {
    await farm.close()
  })

  it('lets one payment settle the whole outstanding balance', async () => {
    const invoiceId = await makeInvoice(farm, 'p10-invoice-settled', 'settled')
    const res = await paymentBody(farm, 'p10-pay-seq', invoiceId, LINE_VALUE)
    expect(res.status, describeResult(res)).toBe(201)
    const invoice = data<Record<string, unknown>>(res)['invoice'] as Record<string, unknown>
    expect(invoice['outstanding_piastres']).toBe(0)
    expect(invoice['status']).toBe('paid')
    expect(await countRows(farm, `/payments?limit=200&invoice_id=${invoiceId}`)).toBe(1)
  })

  it('refuses a payment larger than the balance', async () => {
    const invoiceId = await makeInvoice(farm, 'p10-invoice-over', 'over')
    const res = await paymentBody(farm, 'p10-pay-over', invoiceId, LINE_VALUE + 1)
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('OVERPAYMENT')
    expect(await countRows(farm, `/payments?limit=200&invoice_id=${invoiceId}`)).toBe(0)
  })

  it('books the balance exactly once when two payments for it arrive together', async () => {
    const invoiceId = await makeInvoice(farm, 'p10-invoice-raced', 'raced')
    const results = await Promise.all([
      paymentBody(farm, 'p10-race-pay-a', invoiceId, LINE_VALUE),
      paymentBody(farm, 'p10-race-pay-b', invoiceId, LINE_VALUE),
    ])
    const bookedRows = await listRows(farm, `/payments?limit=200&invoice_id=${invoiceId}`)
    const booked = bookedRows.reduce((sum, row) => sum + Number(row['amount_piastres']), 0)

    // INV-7 / PRD §5: the money the farmer is shown can never exceed the document it settles. The p8
    // twin wrote these as `<= 1` bounds and flagged the guarantee as adapter-dependent; on this backend
    // they are exact, because the totals read and the insert share one mutation.
    const [first, second] = results
    expect([first.status, second.status].sort(), describeResult(first)).toEqual([201, 409])
    const winner = first.status === 201 ? first : second
    const refused = first.status === 201 ? second : first
    expect(errorCode(refused)).toBe('OVERPAYMENT')
    expect(winner.headers.get('idempotent-replay')).toBeNull()
    expect(bookedRows).toHaveLength(1)
    expect(booked).toBe(LINE_VALUE)

    // The invoice itself moved once: paid, and its rev advanced by exactly one write.
    const finalInvoice = data<Record<string, unknown>>(await invoiceOf(farm, invoiceId))
    expect(finalInvoice['status']).toBe('paid')
    expect(finalInvoice['rev']).toBe(2)
    // And the loser spent no key: its reservation was released with its failure.
    expect(await keyRowsFor(farm, refused === first ? 'p10-race-pay-a' : 'p10-race-pay-b')).toHaveLength(
      0,
    )
    expect(await keyRowsFor(farm, winner === first ? 'p10-race-pay-a' : 'p10-race-pay-b')).toHaveLength(
      1,
    )
  })

  it('replays a payment answer under its own key without booking it again', async () => {
    // The p8 file proved the replay arm for invoices only. A replayed payment is the case the offline
    // outbox actually produces — a phone re-sending a money write it believes was lost — and the answer
    // must be the same stored body, not a second booking.
    const invoiceId = await makeInvoice(farm, 'p10-invoice-repaid', 'repaid')
    const first = await paymentBody(farm, 'p10-pay-replay', invoiceId, LINE_VALUE)
    expect(first.status, describeResult(first)).toBe(201)

    const replay = await paymentBody(farm, 'p10-pay-replay', invoiceId, LINE_VALUE)
    expect(replay.status, describeResult(replay)).toBe(200)
    expect(replay.headers.get('idempotent-replay')).toBe('true')
    expect(replay.body).toEqual(first.body)
    expect(await countRows(farm, `/payments?limit=200&invoice_id=${invoiceId}`)).toBe(1)
    // Had the replay re-run the write instead of answering it, these two are the numbers that move.
    const invoice = data<Record<string, unknown>>(await invoiceOf(farm, invoiceId))
    expect(invoice['status']).toBe('paid')
    expect(invoice['rev']).toBe(2)
  })

  it('keeps a partially paid balance honest across three separate intents', async () => {
    const invoiceId = await makeInvoice(farm, 'p10-invoice-half', 'half')
    const firstHalf = await paymentBody(farm, 'p10-pay-half-a', invoiceId, 1_000_000)
    expect(firstHalf.status, describeResult(firstHalf)).toBe(201)

    const tooMuch = await paymentBody(farm, 'p10-pay-half-b', invoiceId, 1_000_001)
    expect(tooMuch.status, describeResult(tooMuch)).toBe(409)
    expect(errorCode(tooMuch)).toBe('OVERPAYMENT')

    const afterRefusal = data<Record<string, unknown>>(await invoiceOf(farm, invoiceId))
    expect(afterRefusal['status']).toBe('partially_paid')
    expect(afterRefusal['rev']).toBe(2)

    const exact = await paymentBody(farm, 'p10-pay-half-c', invoiceId, 1_000_000)
    expect(exact.status, describeResult(exact)).toBe(201)
    const settled = data<Record<string, unknown>>(await invoiceOf(farm, invoiceId))
    expect(settled['status']).toBe('paid')
    expect(settled['rev']).toBe(3)
    expect(await countRows(farm, `/payments?limit=200&invoice_id=${invoiceId}`)).toBe(2)
  })
})
