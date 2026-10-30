import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addRow,
  addWholesaleCustomer,
  data,
  errorCode,
  errorDetails,
  startFarm,
  type ApiResult,
  type Farm,
} from './farm-harness'

/**
 * The idempotency key state machine (`api/lib/idempotency.ts`).
 *
 * `concurrent-writes.test.ts` covers two of the four reachable states: `done` (replay) and "the
 * key is gone". It never mentions `pending`, and its `Promise.all` case is a sequential replay — the
 * file itself says the handlers never interleave. So the `pending` branch at `:70-74` had no test
 * that could fail, and deleting it left the whole `api-node` suite green.
 *
 * The doc id is `sha256(key)` and the collision guard is `sha256(canonical(body))`. Both are
 * re-derived below rather than imported, because `keyId`/`requestHash` are module-private. If the
 * product's canonicalisation ever changes, these fixtures stop matching and the tests fail loudly
 * as `IDEMPOTENCY_MISMATCH` — they cannot pass by accident.
 */

/** Mirrors `stableStringify` at `api/lib/idempotency.ts:22-34`. */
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

function keyIdOf(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

function hashOf(body: unknown): string {
  return createHash('sha256').update(canonical(body)).digest('hex')
}

const FROZEN = '2026-07-18T08:00:00.000Z'
/** The harness clock is frozen at `FROZEN`; this is inside the 24 h TTL, so the key is still live. */
const INSIDE_TTL = '2026-07-19T07:00:00.000Z'

function invoiceBody(cycleId: string, notes: string): Record<string, unknown> {
  return {
    customer_id: '1',
    issued_at: '2026-07-18T12:00:00.001Z',
    notes,
    lines: [{ cycle_id: cycleId, grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  }
}

async function postInvoice(
  farm: Farm,
  key: string,
  body: Record<string, unknown>,
): Promise<ApiResult> {
  return farm.request('POST', '/invoices', { body, headers: { 'idempotency-key': key } })
}

async function countInvoices(farm: Farm): Promise<number> {
  const page = await farm.repo.list('invoices', {
    limit: 200,
    cursor: null,
    sortField: 'created_at',
    direction: 'asc',
    filters: [],
    includeDeleted: false,
  })
  return page.data.length
}

async function keyDoc(farm: Farm, key: string): Promise<Record<string, unknown> | null> {
  return farm.repo.get('idempotency_keys', keyIdOf(key))
}

/** The exact row shape `withIdempotency` writes at reservation time (`pendingData`, `:126-143`). */
async function seedPendingKey(farm: Farm, key: string, body: unknown): Promise<void> {
  await addRow(farm, 'idempotency_keys', keyIdOf(key), {
    key,
    request_hash: hashOf(body),
    status: 'pending',
    response_status: null,
    response_body: null,
    correlation_id: 'seeded-reservation',
    expires_at: INSIDE_TTL,
  })
}

describe('a key reserved by a request that is still in flight', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addWholesaleCustomer(farm)
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses the replay as CONFLICT_VERSION and creates no second document', async () => {
    const body = invoiceBody('4', 'في انتظار الرد')
    await seedPendingKey(farm, 'in-flight-key', body)
    expect(await countInvoices(farm)).toBe(0)

    const replay = await postInvoice(farm, 'in-flight-key', body)

    expect(replay.status).toBe(409)
    expect(errorCode(replay)).toBe('CONFLICT_VERSION')
    expect(errorDetails(replay)?.['field']).toBe('Idempotency-Key')
    // The row count, not just the code: a 409 that had still booked the sale would be the worst
    // possible outcome, and it is the outcome a "return the stored response anyway" fix would give.
    expect(await countInvoices(farm)).toBe(0)
    // And the reservation was neither overwritten nor duplicated: the first request still owns it.
    const stored = await keyDoc(farm, 'in-flight-key')
    expect(stored?.['status']).toBe('pending')
    expect(stored?.['response_status']).toBeNull()
    const all = await farm.repo.list('idempotency_keys', {
      limit: 200,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [],
      includeDeleted: false,
    })
    expect(all.data).toHaveLength(1)
  })

  it('does not answer the replay with the empty response the pending row carries', async () => {
    // A pending row has `response_status: null`, and `:76-79` falls back to `200` when it is read
    // as a finished response. Deleting the pending branch turns this into a silent `200` with a
    // `null` body — the client believes the sale was recorded. That is what this test exists for.
    const body = invoiceBody('4', 'رد فارغ')
    await seedPendingKey(farm, 'empty-replay-key', body)
    const replay = await postInvoice(farm, 'empty-replay-key', body)
    expect(replay.headers.get('idempotent-replay')).toBeNull()
    expect(replay.status).not.toBe(200)
    expect(replay.body['data']).toBeUndefined()
  })
})

describe('a key whose request failed', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addWholesaleCustomer(farm)
    await addRow(farm, 'cycles', '9', {
      batch_id: 'GH-B9',
      cycle_number: 'دورة 9',
      variety_id: '1',
      greenhouse_id: '1',
      start_date: '2026-07-18',
      setup_mode: 'migrated',
      current_phase: 'closed',
      phase_start_date: '2026-07-18',
      active_flush: 1,
      initial_investment_piastres: 0,
      status: 'closed',
      closed_at: FROZEN,
      closed_by: '1',
      close_note: null,
      amended_after_close: false,
    })
  })

  afterEach(async () => {
    await farm.close()
  })

  it('releases the key when the business write fails, so a corrected retry can land', async () => {
    // `assertCycleOpen` throws at `api/routes/sales.ts:294`, i.e. *after* the reservation at
    // `api/lib/idempotency.ts:90` has committed. This is the same `hardDelete`-on-failure path
    // concurrent-writes probes with a non-existent cycle; here it also pins the rollback.
    const broken = invoiceBody('9', 'دورة مقفولة')
    const attempt = await postInvoice(farm, 'retry-key', broken)
    expect(attempt.status).toBe(409)
    expect(errorCode(attempt)).toBe('CYCLE_CLOSED')
    expect(await countInvoices(farm)).toBe(0)
    expect(await keyDoc(farm, 'retry-key')).toBeNull()

    const corrected = await postInvoice(farm, 'retry-key', invoiceBody('4', 'بعد التصحيح'))
    expect(corrected.status).toBe(201)
    expect(await countInvoices(farm)).toBe(1)
  })

  it('stores the created response and replays it verbatim, byte for byte', async () => {
    const body = invoiceBody('4', 'أول مرة')
    const first = await postInvoice(farm, 'stored-key', body)
    expect(first.status).toBe(201)
    expect((await keyDoc(farm, 'stored-key'))?.['status']).toBe('done')

    const replay = await postInvoice(farm, 'stored-key', body)
    expect(replay.status).toBe(200)
    expect(replay.headers.get('idempotent-replay')).toBe('true')
    expect(await countInvoices(farm)).toBe(1)
    // One step past `concurrent-writes.test.ts:87-100`, which stops at the status and the header:
    // the replayed document must be the *same* document — same id, same invoice_no, same totals.
    // A replay that re-reads the row would hand back a body that drifted since the first answer.
    expect(replay.body).toEqual(first.body)
    expect(data<Record<string, unknown>>(replay)['id']).toBe(data<Record<string, unknown>>(first)['id'])
    expect(data<Record<string, unknown>>(replay)['invoice_no']).toBe(
      data<Record<string, unknown>>(first)['invoice_no'],
    )
  })
})

describe('a key left reserved by a failure whose release was lost', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addWholesaleCustomer(farm)
    await addRow(farm, 'cycles', '9', {
      batch_id: 'GH-B9',
      cycle_number: 'دورة 9',
      variety_id: '1',
      greenhouse_id: '1',
      start_date: '2026-07-18',
      setup_mode: 'migrated',
      current_phase: 'closed',
      phase_start_date: '2026-07-18',
      active_flush: 1,
      initial_investment_piastres: 0,
      status: 'closed',
      closed_at: FROZEN,
      closed_by: '1',
      close_note: null,
      amended_after_close: false,
    })
  })

  afterEach(async () => {
    await farm.close()
  })

  // DEFECT: api/lib/idempotency.ts:90-116 — the reservation is committed as its own write (the
  // `idempotency_keys` create at :90) and the release on failure is a *second, separate* write
  // (`hardDelete` at :109) whose error is swallowed by `.catch(() => undefined)`. If that release
  // write is lost — the adapter rejects it, or the request dies after the reserve commits — the key
  // row survives as `pending` for the full 24 h TTL and its owner can never use the key again: the
  // corrected retry is refused as IDEMPOTENCY_MISMATCH, the original body as CONFLICT_VERSION.
  // INV-4 and REVIEW-REPORT §10 item 14 (P1-9) require the opposite: a failed attempt must not lock
  // a key against its owner. Fix: write the key document inside the business transaction, so the
  // reservation and the sale commit or roll back together and there is no release write to lose.
  // This stays red until then. Owner: backend lead.
  //
  // The fault below is injected at the storage boundary — the only way to make "the release write
  // did not land" deterministic from a test. It asserts observable behaviour only (the retry's
  // status, its error code and the invoice count), never which functions ran.
  it('still lets the owner retry under the same key when the release write is lost', async () => {
    const key = 'lost-release-key'
    // The repo instance belongs to this test's farm alone (see `beforeEach`), so the injected fault
    // cannot escape into a neighbouring test even if the request below throws.
    const original = farm.repo.hardDelete.bind(farm.repo)
    farm.repo.hardDelete = async () => {
      throw new Error('injected: the release write never reached storage')
    }
    const attempt = await postInvoice(farm, key, invoiceBody('9', 'دورة مقفولة'))
    farm.repo.hardDelete = original

    // Proven state, asserted first so a red run below means "locked out" and not "never tried":
    // the attempt really failed, and failed inside the create — not on a 400 from schema
    // validation, which would happen before the reservation at all.
    expect(attempt.status).toBe(409)
    expect(errorCode(attempt)).toBe('CYCLE_CLOSED')
    expect(await keyDoc(farm, key)).not.toBeNull()

    const retry = await postInvoice(farm, key, invoiceBody('4', 'بعد التصحيح'))

    // A corrected document must not be read as a second intent under a key its own owner spent.
    expect(errorCode(retry)).not.toBe('IDEMPOTENCY_MISMATCH')
    expect(errorCode(retry)).not.toBe('CONFLICT_VERSION')
    expect(retry.status).toBe(201)
    expect(await countInvoices(farm)).toBe(1)
  })
})
