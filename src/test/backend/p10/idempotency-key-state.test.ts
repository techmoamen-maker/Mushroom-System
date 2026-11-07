import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The idempotency key state machine on the final Convex backend, ported from
 * `src/test/backend/p8/idempotency-key-state.test.ts`.
 *
 * `convex/lib/idempotency.ts:withIdempotency` has four reachable verdicts, and this file pins all four:
 *  - no key row → the request runs and the key is reserved (`:62-67`) then marked `done` (`:76-80`);
 *  - a live key row, same hash, `status: 'done'` → the stored answer is replayed (`:40-46`);
 *  - a live key row, different hash → `IDEMPOTENCY_MISMATCH` (`:37-39`);
 *  - a live key row, same hash, `status: 'pending'` → `CONFLICT_VERSION` with `field: 'Idempotency-Key'`
 *    (`:47`) — the in-flight branch, which is the one the p8 twin was written to cover.
 *
 * The doc id is `sha256(endpoint:userId:key)` (`convex/lib/idempotency.ts:31` scopes the key to the
 * caller and the route, so two users' identical client keys never share a row) and the collision
 * guard is `sha256(canonical(body))`. Both are re-derived below (`keyIdOf`/`hashOf`) rather than imported
 * does with `api/lib/idempotency.ts`: if the product's canonicalisation or id derivation ever changes,
 * a planted fixture stops matching and these cases fail loudly as `IDEMPOTENCY_MISMATCH` instead of
 * passing by accident.
 *
 * THREE porting notes, none of them a weakening:
 *
 * 1. **The `pending` row is planted at the storage layer, and nothing about that is hidden.** No write
 *    this backend can reach leaves a `pending` key row: the reservation (`:63`) and the answer
 *    (`:76`) are inside the one mutation transaction, so an outside caller never observes `pending`.
 *    The row still exists in deployed collections until its `expires_at`, which is why the read branch
 *    must stay correct — and it is why the fixture is inserted with `farm.t.run`, the same thing the p8
 *    twin does with `farm.repo.create` (`p8/idempotency-key-state.test.ts:96`). No business row is
 *    seeded that way anywhere in this file: customers, cycles, invoices and closed cycles all arrive
 *    over the API.
 * 2. **The TTL fixture is relative to the real clock.** `convex-test` pins `Date` to the wall clock, so
 *    the hard-coded `2026-07-19` the frozen Express farm could use would be in the past here.
 *    `insideTtl()` is `Date.now()` plus an hour, which is inside the 24 h TTL whenever the test runs.
 * 3. **`CONFLICT_VERSION` is asserted as a code, not as a number.** `convex/lib/errors.ts:19` maps it to
 *    HTTP 409 and `convex/gateway.ts:errorResponse` puts `details` on the wire, so the same three
 *    assertions the Express suite makes hold here unchanged.
 */

/** Mirrors `stableStringify` at `convex/lib/crypto.ts:98-110`. */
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
 * Key row id derivation, mirroring `convex/lib/idempotency.ts:31`:
 * `sha256(endpoint:userId:key)`. This file posts as the owner (user `1`) to `/invoices`, which runs
 * `sales_ops.createInvoice` with scope endpoint `sales:createInvoice`.
 */
function keyIdOf(key: string): string {
  return createHash('sha256').update(`sales:createInvoice:1:${key}`).digest('hex')
}

function hashOf(body: unknown): string {
  return createHash('sha256').update(canonical(body)).digest('hex')
}

/** Inside the 24 h TTL of `convex/lib/idempotency.ts:12` whenever the suite runs. */
function insideTtl(): string {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString()
}

interface KeyRow {
  id: string
  key: string
  status: string
  request_hash: string
  response_status: number | null
  correlation_id: string
  created_at: string
  expires_at: string
}

/**
 * `idempotency_keys` as `convex/schema.ts:172-185` declares it, in the shape the generated document type
 * hands over: the `enumOf` / `nullable` helpers at `convex/schema.ts:5-10` build a `v.union`, and a union
 * of literals/number arrives widened and optional, so the two fields this file asserts on are narrowed
 * below instead of trusted.
 */
interface StoredKeyRow {
  id: string
  key: string
  status?: string
  request_hash: string
  response_status?: number | null
  correlation_id: string
  created_at: string
  expires_at: string
}

function shapeKeyRow(row: StoredKeyRow): KeyRow {
  return {
    id: row.id,
    key: row.key,
    status: row.status ?? '',
    request_hash: row.request_hash,
    response_status: row.response_status ?? null,
    correlation_id: row.correlation_id,
    created_at: row.created_at,
    expires_at: row.expires_at,
  }
}

/** The key document the backend holds for `key`, or null. Read straight off the in-memory database. */
async function keyDoc(farm: Farm, key: string): Promise<KeyRow | null> {
  const docId = keyIdOf(key)
  return await farm.t.query(async (ctx: QueryCtx): Promise<KeyRow | null> => {
    const row = await ctx.db
      .query('idempotency_keys')
      .withIndex('by_app_id', (q) => q.eq('id', docId))
      .first()
    return row === null ? null : shapeKeyRow(row)
  })
}

/** Every key row carrying this `key` value — the duplicate-reservation guard, counted not traced. */
async function keyRowsFor(farm: Farm, key: string): Promise<KeyRow[]> {
  return await farm.t.query(async (ctx: QueryCtx): Promise<KeyRow[]> => {
    const rows = await ctx.db
      .query('idempotency_keys')
      .withIndex('by_key', (q) => q.eq('key', key))
      .collect()
    return rows.map((row) => shapeKeyRow(row))
  })
}

/** `POST /api/invoices` with a key the caller chose; the harness would otherwise mint one per call. */
function postInvoice(farm: Farm, key: string, body: Record<string, unknown>) {
  return farm.request('POST', '/invoices', { body, headers: { 'idempotency-key': key } })
}

/** Row count through the read route, the way a client sees it. */
async function countInvoices(farm: Farm): Promise<number> {
  const res = await farm.get('/invoices?limit=200')
  if (res.status !== 200) {
    throw new Error(`invoice list failed: ${describeResult(res)}`)
  }
  const page = res.body as unknown as { data: Array<Record<string, unknown>> }
  return page.data.length
}

function invoiceBody(customerId: string, cycleId: string, notes: string): Record<string, unknown> {
  return {
    customer_id: customerId,
    issued_at: '2026-07-18T12:00:00.001Z',
    notes,
    lines: [{ cycle_id: cycleId, grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  }
}

/** `p8/farm-harness.ts:188 addWholesaleCustomer`, over the API instead of through a repo back door. */
async function addWholesaleCustomer(farm: Farm): Promise<string> {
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
  return String(data<Record<string, unknown>>(res)['id'])
}

/**
 * A cycle the backend will refuse to sell against, built the way a farmer builds one: chamber → cycle →
 * close. `convex/sales_ops.ts:363-365` is the `CYCLE_CLOSED` branch this file needs, and it is reached
 * from inside the idempotency reservation (`:353`), which is the only shape that can strand a key.
 */
async function addClosedCycle(farm: Farm, code: string): Promise<string> {
  const greenhouse = await farm.post('/greenhouses', {
    code,
    name: `صوبة ${code}`,
    shelf_area_cm2: 10000,
    rent_amount_piastres: 100000,
    rent_period: 'monthly',
    is_owned: true,
  })
  if (greenhouse.status !== 201) {
    throw new Error(`greenhouse create failed: ${describeResult(greenhouse)}`)
  }
  const cycle = await farm.post('/cycles', {
    greenhouse_id: String(data<Record<string, unknown>>(greenhouse)['id']),
    variety_id: '1',
    start_date: '2026-07-18',
    cycle_number: `دورة ${code}`,
    setup_mode: 'new',
  })
  if (cycle.status !== 201) {
    throw new Error(`cycle create failed: ${describeResult(cycle)}`)
  }
  const cycleId = String(data<Record<string, unknown>>(cycle)['id'])
  const closed = await farm.post(`/cycles/${cycleId}/close`, { close_note: 'مغلقة للاختبار' })
  if (closed.status !== 200) {
    throw new Error(`cycle close failed: ${describeResult(closed)}`)
  }
  return cycleId
}

/**
 * The one storage-layer write in this file, and the reason it exists is in note 1 above: this row is a
 * reservation the current build never writes, but deployments still carry it until `expires_at`, and
 * `convex/lib/idempotency.ts:47` is the branch that has to answer it.
 */
async function plantPendingKey(farm: Farm, key: string, body: unknown): Promise<void> {
  const docId = keyIdOf(key)
  const requestHash = hashOf(body)
  const expiresAt = insideTtl()
  await farm.t.run(async (ctx: MutationCtx): Promise<void> => {
    await ctx.db.insert('idempotency_keys', {
      id: docId,
      key,
      request_hash: requestHash,
      status: 'pending',
      response_status: null,
      response_body: null,
      correlation_id: 'seeded-reservation',
      created_at: new Date().toISOString(),
      expires_at: expiresAt,
    })
  })
}

describe('a key reserved by a request that is still in flight', () => {
  let farm: Farm
  let customerId = ''

  beforeEach(async () => {
    farm = await startConvexFarm()
    customerId = await addWholesaleCustomer(farm)
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses the replay as CONFLICT_VERSION and creates no second document', async () => {
    const body = invoiceBody(customerId, '4', 'في انتظار الرد')
    await plantPendingKey(farm, 'in-flight-key', body)
    expect(await countInvoices(farm)).toBe(0)

    const replay = await postInvoice(farm, 'in-flight-key', body)

    expect(replay.status, describeResult(replay)).toBe(409)
    expect(errorCode(replay)).toBe('CONFLICT_VERSION')
    expect(errorDetails(replay)?.['field']).toBe('Idempotency-Key')
    // The row count, not just the code: a 409 that had still booked the sale would be the worst
    // possible outcome, and it is the outcome a "return the stored response anyway" fix would give.
    expect(await countInvoices(farm)).toBe(0)
    // And the reservation was neither overwritten nor duplicated: the first request still owns it.
    const stored = await keyDoc(farm, 'in-flight-key')
    expect(stored?.['status']).toBe('pending')
    expect(stored?.['response_status']).toBeNull()
    expect(await keyRowsFor(farm, 'in-flight-key')).toHaveLength(1)
  })

  it('does not answer the replay with the empty response the pending row carries', async () => {
    // A pending row has `response_status: null`, and the replay arm of `withIdempotency`
    // (`convex/lib/idempotency.ts:40-46`) falls back to `200` when it is read as a finished response.
    // Deleting the pending branch turns this into a silent `200` with a `null` body — the client
    // believes the sale was recorded. That is what this test exists for.
    const body = invoiceBody(customerId, '4', 'رد فارغ')
    await plantPendingKey(farm, 'empty-replay-key', body)
    const replay = await postInvoice(farm, 'empty-replay-key', body)
    expect(replay.headers.get('idempotent-replay')).toBeNull()
    expect(replay.status).not.toBe(200)
    expect(replay.body['data']).toBeUndefined()
    // Positive pin the p8 twin could not make (its harness answered the same 409 anyway): the refusal
    // is the documented in-flight conflict code with the documented field, not some other 4xx.
    expect(errorCode(replay), describeResult(replay)).toBe('CONFLICT_VERSION')
    expect(errorDetails(replay)?.['field']).toBe('Idempotency-Key')
  })

  it('refuses a different body under the same in-flight key as IDEMPOTENCY_MISMATCH', async () => {
    // The order of the two guards is load-bearing: `convex/lib/idempotency.ts:37` checks the hash before
    // `:40` checks `done` and before `:47` answers the conflict. A second intent under a live key is a
    // different error than a retry of the same intent in flight, and the client can only tell them
    // apart if the codes stay distinct.
    const body = invoiceBody(customerId, '4', 'الحجز الأصلي')
    await plantPendingKey(farm, 'in-flight-other-body', body)

    const changed = await postInvoice(
      farm,
      'in-flight-other-body',
      invoiceBody(customerId, '4', 'نية مختلفة تحت نفس المفتاح'),
    )

    expect(changed.status, describeResult(changed)).toBe(409)
    expect(errorCode(changed)).toBe('IDEMPOTENCY_MISMATCH')
    expect(await countInvoices(farm)).toBe(0)
    const stored = await keyDoc(farm, 'in-flight-other-body')
    expect(stored?.['status']).toBe('pending')
    expect(stored?.['request_hash']).toBe(hashOf(body))
  })
})

describe('a key whose request failed', () => {
  let farm: Farm
  let customerId = ''
  let closedCycleId = ''

  beforeEach(async () => {
    farm = await startConvexFarm()
    customerId = await addWholesaleCustomer(farm)
    closedCycleId = await addClosedCycle(farm, 'GH-B9')
  })

  afterEach(async () => {
    await farm.close()
  })

  it('leaves no key behind when the business write fails, so a corrected retry can land', async () => {
    // `convex/sales_ops.ts:363` throws inside the `run` closure handed to `withIdempotency` at `:353`,
    // so the reservation written at `convex/lib/idempotency.ts:63` is released by the catch at `:73`.
    // `p8/concurrent-writes.test.ts:133` probes the same shape with a non-existent cycle; this pins the
    // closed-cycle branch and the retry.
    const broken = invoiceBody(customerId, closedCycleId, 'دورة مقفولة')
    const attempt = await postInvoice(farm, 'retry-key', broken)
    expect(attempt.status, describeResult(attempt)).toBe(409)
    expect(errorCode(attempt)).toBe('CYCLE_CLOSED')
    expect(await countInvoices(farm)).toBe(0)
    expect(await keyDoc(farm, 'retry-key')).toBeNull()

    const corrected = await postInvoice(farm, 'retry-key', invoiceBody(customerId, '4', 'بعد التصحيح'))
    expect(corrected.status, describeResult(corrected)).toBe(201)
    expect(await countInvoices(farm)).toBe(1)
  })

  it('stores the created response and replays it verbatim, byte for byte', async () => {
    const body = invoiceBody(customerId, '4', 'أول مرة')
    const first = await postInvoice(farm, 'stored-key', body)
    expect(first.status, describeResult(first)).toBe(201)
    const stored = await keyDoc(farm, 'stored-key')
    expect(stored?.['status']).toBe('done')
    // The p8 twin only checked `status: 'done'`; the stored answer is what a replay hands back, so the
    // status it carries is part of the contract.
    expect(stored?.['response_status']).toBe(201)

    const replay = await postInvoice(farm, 'stored-key', body)
    expect(replay.status, describeResult(replay)).toBe(200)
    expect(replay.headers.get('idempotent-replay')).toBe('true')
    expect(await countInvoices(farm)).toBe(1)
    // One step past `p8/concurrent-writes.test.ts:87-100`, which stops at the status and the header:
    // the replayed document must be the *same* document — same id, same invoice_no, same totals.
    // A replay that re-reads the row would hand back a body that drifted since the first answer.
    expect(replay.body).toEqual(first.body)
    expect(data<Record<string, unknown>>(replay)['id']).toBe(data<Record<string, unknown>>(first)['id'])
    expect(data<Record<string, unknown>>(replay)['invoice_no']).toBe(
      data<Record<string, unknown>>(first)['invoice_no'],
    )
    // Exactly one key row for the key, still `done`: the replay neither duplicated nor re-reserved it.
    expect(await keyRowsFor(farm, 'stored-key')).toHaveLength(1)
    expect((await keyDoc(farm, 'stored-key'))?.['status']).toBe('done')
  })

  it('refuses a different body under a spent key and keeps the original document whole', async () => {
    const body = invoiceBody(customerId, '4', 'الفاتورة الأصلية')
    const first = await postInvoice(farm, 'spent-key', body)
    expect(first.status, describeResult(first)).toBe(201)

    const changed = await postInvoice(
      farm,
      'spent-key',
      invoiceBody(customerId, '4', 'نية مختلفة بعد النجاح'),
    )
    expect(changed.status, describeResult(changed)).toBe(409)
    expect(errorCode(changed)).toBe('IDEMPOTENCY_MISMATCH')
    expect(await countInvoices(farm)).toBe(1)
    expect(changed.headers.get('idempotent-replay')).toBeNull()
    // The stored answer survives the refusal, so the original intent is still replayable.
    const replay = await postInvoice(farm, 'spent-key', body)
    expect(replay.status, describeResult(replay)).toBe(200)
    expect(replay.headers.get('idempotent-replay')).toBe('true')
    expect(replay.body).toEqual(first.body)
    expect(await countInvoices(farm)).toBe(1)
  })
})

describe('a key whose first attempt failed, where the release must not be a second write', () => {
  let farm: Farm
  let customerId = ''
  let closedCycleId = ''

  beforeEach(async () => {
    farm = await startConvexFarm()
    customerId = await addWholesaleCustomer(farm)
    closedCycleId = await addClosedCycle(farm, 'GH-B9')
  })

  afterEach(async () => {
    await farm.close()
  })

  // The case the Express two-write design could not survive. `withIdempotency` there committed a
  // reservation as its own write and released it with a *second, separate* `hardDelete` whose error was
  // swallowed; losing that release left the row `pending` for the full 24 h TTL, so the corrected retry
  // was refused as IDEMPOTENCY_MISMATCH and the original body as CONFLICT_VERSION. INV-4 and
  // REVIEW-REPORT §10 item 14 (P1-9) require the opposite: a failed attempt must not spend a key.
  //
  // WHAT CHANGED IN THE PORT, and why the injected fault is gone:
  // `p8/idempotency-key-state.test.ts:278-283` breaks the release by replacing
  // `farm.repo.hardDelete`. There is no such seam on this backend to break — the caller holds a
  // `convex-test` fetch surface (`convex-farm-harness.ts:113`) and no repo object, and `withIdempotency`
  // runs inside the same transaction as the business write (`convex/sales_ops.ts:353` is where the
  // closure starts), so the release at `convex/lib/idempotency.ts:73` cannot be lost separately from the
  // failure that triggers it. Breaking it would mean editing `convex/`, which this suite must not do.
  // So the fault is replaced by the state the fault used to produce, asserted directly: after a failed
  // attempt the key must be *free* (no row at all, not a `pending` one) and must answer neither of the
  // two lockout codes, for the identical body as well as for a corrected one.
  it('lets the owner retry under the same key after a failed attempt, twice over', async () => {
    const key = 'lost-release-key'
    const broken = invoiceBody(customerId, closedCycleId, 'دورة مقفولة')

    const attempt = await postInvoice(farm, key, broken)
    expect(attempt.status, describeResult(attempt)).toBe(409)
    expect(errorCode(attempt)).toBe('CYCLE_CLOSED')

    // Proven state, asserted first so a red run below means "locked out" and not "never tried": the
    // attempt really failed inside the create (not on a 400 from field validation), and it left the key
    // free — no row at all, not a `pending` one.
    expect(await keyDoc(farm, key)).toBeNull()

    // (a) The identical body retried. Had the failure been *stored* as the answer under the key, this
    // call would replay a 409 as a finished response and the sale would be unrecordable for 24 h.
    const sameAgain = await postInvoice(farm, key, broken)
    expect(errorCode(sameAgain)).not.toBe('CONFLICT_VERSION')
    expect(errorCode(sameAgain)).not.toBe('IDEMPOTENCY_MISMATCH')
    expect(sameAgain.status, describeResult(sameAgain)).toBe(409)
    expect(errorCode(sameAgain)).toBe('CYCLE_CLOSED')
    expect(sameAgain.headers.get('idempotent-replay')).toBeNull()
    expect(await keyDoc(farm, key)).toBeNull()

    // (b) A corrected document must not be read as a second intent under a key its own owner spent.
    const retry = await postInvoice(farm, key, invoiceBody(customerId, '4', 'بعد التصحيح'))
    expect(errorCode(retry)).not.toBe('IDEMPOTENCY_MISMATCH')
    expect(errorCode(retry)).not.toBe('CONFLICT_VERSION')
    expect(retry.status, describeResult(retry)).toBe(201)
    expect(await countInvoices(farm)).toBe(1)

    // And the only key row that exists is the successful one, marked done with its own answer.
    const rows = await keyRowsFor(farm, key)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['status']).toBe('done')
    expect(rows[0]?.['response_status']).toBe(201)
    expect(rows[0]?.['request_hash']).toBe(hashOf(invoiceBody(customerId, '4', 'بعد التصحيح')))
  })
})
