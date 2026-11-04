import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isIsoUtc } from '../../../../convex/lib/validate'
import { farmInstant } from '../../../../src/lib/format'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The timestamp contract, ported from `src/test/backend/p8/iso-instant-contract.test.ts` to the final
 * Convex backend.
 *
 * `convex/lib/validate.ts:isIsoUtc` (the same rule `api/lib/validate.ts:7-16` carried) compares
 * `Date#toISOString()` against the input with `.000Z` replaced by `Z`, so a stamp whose milliseconds are
 * exactly zero can never equal itself: `2026-07-18T08:00:00.000Z` is REJECTED and only a non-zero
 * millisecond value passes. The client compensates with `farmInstant` (`src/lib/format.ts:106`, which
 * hard-codes `.001Z`), so the pair works — but nothing proved that the value the client produces is the
 * value the *Convex* router admits. That is the contract pinned here.
 *
 * Two things change on this backend, both of them strengthening rather than loosening:
 * 1. `convex/lib/fields.ts:parseFieldValue` is what enforces the rule on a write (`{t:'iso'}` for
 *    `expenses.occurred_at`, `convex/lib/resources.ts:558`), so a rejected stamp never reaches
 *    `withIdempotency` at all — `convex/data.ts:161` parses the body before line 163 reserves the key.
 *    A bad stamp therefore spends no idempotency key, which is asserted below.
 * 2. The rejection carries the offending field in `error.details`. The Express answer was a bare
 *    `VALIDATION_FAILED`; the Convex validators name the field, so the port asserts the field too.
 *
 * The clock here is REAL (`convex-test` pins `Date` to the wall clock inside a transaction), so nothing
 * below asserts a server-generated stamp as an absolute value.
 */

const BUSINESS_DATES = ['2026-07-18', '2028-02-29', '2027-01-01', '2026-12-31']

/**
 * The p8 fixture body, with one deliberate difference: `allocated_from` is sent explicitly because
 * `convex/lib/db.ts:completeDoc` would also default it, and this file wants the row to say exactly what
 * the API was handed. `note: null` is legal here (`textOrNull`, `convex/lib/resources.ts:563`), unlike
 * the legs `convex/inventory_ops.ts` reads with a plain `optionalStr`.
 */
function expenseBody(occurredAt: string): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    allocated_from: 'direct',
    amount_piastres: 5000,
    occurred_at: occurredAt,
    payment_method: 'cash',
    status: 'draft',
    note: null,
  }
}

interface ExpenseRow extends Record<string, unknown> {
  id: string
  occurred_at: string
}

describe('the instant the client emits is the instant the Convex server admits', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('accepts every farmInstant the screens can build', () => {
    for (const date of BUSINESS_DATES) {
      const emitted = farmInstant(date)
      expect(isIsoUtc(emitted), emitted).toBe(true)
    }
  })

  it('stores an expense whose instant came from farmInstant and reads it back byte for byte', async () => {
    const stamp = farmInstant('2026-07-18')
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(stamp),
      headers: { 'idempotency-key': 'p10-instant-ok' },
    })
    expect(res.status, describeResult(res)).toBe(201)
    const created = data<ExpenseRow>(res)
    expect(created['occurred_at']).toBe(stamp)

    // The round trip is the half of the contract the p8 twin could not check: the Express repo stored
    // what it was handed verbatim, so "accepted" already implied "unchanged". On Convex the document
    // passes through a schema validator and a `sanitizeDoc` projection, so the stored bytes are read
    // back over GET to prove the instant the client minted is the instant the server kept.
    const readBack = await farm.get(`/expenses/${created['id']}`)
    expect(readBack.status, describeResult(readBack)).toBe(200)
    expect(data<ExpenseRow>(readBack)['occurred_at']).toBe(stamp)
  })

  it('rejects the canonical Date#toISOString stamp', async () => {
    const stamp = new Date(Date.parse('2026-07-18T08:00:00.000Z')).toISOString()
    expect(stamp).toBe('2026-07-18T08:00:00.000Z')
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(stamp),
      headers: { 'idempotency-key': 'p10-instant-zero-ms' },
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)).toEqual({ field: 'occurred_at' })
  })

  it('spends no idempotency key on the stamp it refused', async () => {
    // `convex/data.ts:161` parses before `:163` reserves, so the refused key must still be usable for a
    // valid body. Replayed here with the SAME key and a legal instant: had the reservation been written
    // first, this second attempt would answer IDEMPOTENCY_MISMATCH (different body) or CONFLICT_VERSION
    // (same body) instead of creating the row.
    const refused = await farm.request('POST', '/expenses', {
      body: expenseBody('2026-07-18T08:00:00.000Z'),
      headers: { 'idempotency-key': 'p10-instant-key-not-spent' },
    })
    expect(refused.status, describeResult(refused)).toBe(400)

    const retried = await farm.request('POST', '/expenses', {
      body: expenseBody(farmInstant('2026-07-18')),
      headers: { 'idempotency-key': 'p10-instant-key-not-spent' },
    })
    expect(retried.status, describeResult(retried)).toBe(201)
    expect(errorCode(retried)).toBeUndefined()
  })

  it('rejects a whole-second stamp and a non-UTC offset, not just a bare date', () => {
    expect(isIsoUtc('2026-07-18T08:00:00Z')).toBe(false)
    expect(isIsoUtc('2026-07-18T08:00:00+02:00')).toBe(false)
    expect(isIsoUtc('2026-07-18')).toBe(false)
    expect(isIsoUtc('2026-07-18T08:00:00.500Z')).toBe(true)
  })

  for (const stamp of ['2026-07-18T08:00:00Z', '2026-07-18T08:00:00+02:00', '2026-07-18']) {
    it(`refuses ${stamp} over the router as well, not only in the validator`, async () => {
      const res = await farm.request('POST', '/expenses', {
        body: expenseBody(stamp),
        headers: { 'idempotency-key': `p10-instant-refused-${stamp.replace(/\D/g, '')}` },
      })
      expect(res.status, describeResult(res)).toBe(400)
      expect(errorCode(res)).toBe('VALIDATION_FAILED')
      expect(errorDetails(res)).toEqual({ field: 'occurred_at' })
    })
  }

  it('admits a legal instant whose milliseconds are not the client-side .001', async () => {
    // `isIsoUtc` is a *format* rule, not a `farmInstant` rule: a non-zero millisecond value of any
    // magnitude is legal.
    // Pinned over the router so a future "fix" that hard-codes .001 in the validator is caught here.
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody('2026-07-18T08:00:00.500Z'),
      headers: { 'idempotency-key': 'p10-instant-500ms' },
    })
    expect(res.status, describeResult(res)).toBe(201)
    expect(data<ExpenseRow>(res)['occurred_at']).toBe('2026-07-18T08:00:00.500Z')
  })

  it('refuses a legal instant with the wrong shape on a leg the validator does not call iso', async () => {
    // The same rule, on a field the route validates by hand: `convex/sales_ops.ts:77` (`isoOrThrow`)
    // guards `invoices.issued_at`. A bare date there must answer 400 VALIDATION_FAILED, proving the
    // contract is one rule enforced in both places rather than one field's quirk.
    const res = await farm.request('POST', '/invoices', {
      body: {
        customer_id: '1',
        issued_at: '2026-07-18',
        lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1000, unit_price_piastres: 2000 }],
      },
      headers: { 'idempotency-key': 'p10-instant-invoice-issued-at' },
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
  })
})
