import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  addWholesaleCustomer,
  data,
  errorCode,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * Replayed writes: one intent, one record.
 *
 * `api/lib/idempotency.ts:48-90` reads `idempotency_keys` and stores the response *around* the
 * create transaction, not inside it; `api/routes/sales.ts:398-408` reads the invoice and its
 * totals before the payment transaction opens.
 *
 * Concurrency caveat established by measurement in this file (see the `Promise.all` case):
 * with `MemoryRepo` every await resolves on a microtask, so two HTTP requests fired together
 * still run one after the other. That means the read-outside-the-transaction window cannot be
 * opened from the test suite, and a green case here is a guard against losing the contract, not
 * proof that a real adapter honours it. Recorded as UNVERIFIED in the phase report.
 */

const LINE_VALUE = 2_000_000 // divRound(1 000 000 × 2 000, 1 000)

function invoiceBody(notes: string) {
  return {
    customer_id: '1',
    issued_at: '2026-07-18T12:00:00.001Z',
    notes,
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  }
}

async function countRows(
  farm: Farm,
  collection: string,
  filters: Array<{ field: string; op: '=='; value: unknown }> = [],
): Promise<number> {
  const all = await farm.repo.list(collection, {
    limit: 200,
    cursor: null,
    sortField: 'created_at',
    direction: 'asc',
    filters,
    includeDeleted: false,
  })
  return all.data.length
}

async function makeInvoice(farm: Farm, key: string, notes: string): Promise<string> {
  const res = await farm.request('POST', '/invoices', {
    body: invoiceBody(notes),
    headers: { 'idempotency-key': key },
  })
  if (res.status !== 201) {
    throw new Error(`invoice fixture failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
  return (data<Record<string, unknown>>(res).id as string) ?? ''
}

function paymentBody(key: string, farm: Farm, invoiceId: string) {
  return farm.request('POST', `/invoices/${invoiceId}/payments`, {
    body: {
      amount_piastres: LINE_VALUE,
      method: 'cash',
      occurred_at: '2026-07-18T13:00:00.001Z',
    },
    headers: { 'idempotency-key': key },
  })
}

describe('one idempotency key creates one record', () => {
  const farm: { value: Farm } = { value: undefined as unknown as Farm }

  beforeAll(async () => {
    farm.value = await startFarm()
    await addCycle4Costs(farm.value)
    await addWholesaleCustomer(farm.value)
  })

  afterAll(async () => {
    await farm.value.close()
  })

  it('answers a replayed key with the stored response and creates nothing new', async () => {
    const first = await farm.value.request('POST', '/invoices', {
      body: invoiceBody('seq'),
      headers: { 'idempotency-key': 'seq-key' },
    })
    expect(first.status).toBe(201)
    const second = await farm.value.request('POST', '/invoices', {
      body: invoiceBody('seq'),
      headers: { 'idempotency-key': 'seq-key' },
    })
    expect(second.headers.get('idempotent-replay')).toBe('true')
    expect(second.status).toBe(200)
    expect(await countRows(farm.value, 'invoices')).toBe(1)
  })

  it('refuses the same key carrying a different body', async () => {
    const changed = await farm.value.request('POST', '/invoices', {
      body: invoiceBody('a different intent under a reused key'),
      headers: { 'idempotency-key': 'seq-key' },
    })
    expect(changed.status).toBe(409)
    expect(errorCode(changed)).toBe('IDEMPOTENCY_MISMATCH')
    expect(await countRows(farm.value, 'invoices')).toBe(1)
  })

  it('creates exactly one invoice when two identical requests share one key', async () => {
    const before = await countRows(farm.value, 'invoices')
    const post = () =>
      farm.value.request('POST', '/invoices', {
        body: invoiceBody('race'),
        headers: { 'idempotency-key': 'race-key' },
      })
    const [a, b] = await Promise.all([post(), post()])
    const after = await countRows(farm.value, 'invoices')
    // One intent, one record — asserted on the row count, which is the route contract and not
    // adapter behaviour. NOTE (measured, not assumed): the two handlers do **not** interleave
    // here. Every await in this route resolves on a MemoryRepo microtask, so request A runs to
    // its commit before the socket event for request B is delivered: the log shows `201` then a
    // replayed `200`, and the real overlap never happens. `Promise.all` over `fetch` therefore
    // cannot exercise `api/lib/idempotency.ts:48-90`'s read-outside-the-transaction window on
    // this harness. R14's duplicate-money risk stays UNVERIFIED (TEST-PLAN §11, O-7): the
    // deployed adapter is the one with real I/O and it has no test.
    expect(after - before).toBe(1)
    expect([a, b].filter((res) => res.status === 201).length).toBe(1)
  })

  it('leaves no tombstone key behind a failed create', async () => {
    const failing = await farm.value.request('POST', '/invoices', {
      body: {
        customer_id: '1',
        issued_at: '2026-07-18T12:00:00.001Z',
        lines: [{ cycle_id: '99', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
      },
      headers: { 'idempotency-key': 'failed-key' },
    })
    expect(failing.status).toBeGreaterThanOrEqual(400)
    expect(await countRows(farm.value, 'idempotency_keys', [{ field: 'key', op: '==', value: 'failed-key' }])).toBe(0)
    const retry = await farm.value.request('POST', '/invoices', {
      body: invoiceBody('after a failed attempt'),
      headers: { 'idempotency-key': 'failed-key' },
    })
    // INV-4: a swallowed failure must not haunt the retry. If the error response had been
    // stored under the key, every later attempt would replay the 4xx and the sale would be
    // unrecordable for 24 hours.
    expect(retry.status).toBe(201)
  })

  it('stops replaying a key once it has expired', async () => {
    const stored = await farm.value.repo.list('idempotency_keys', {
      limit: 200,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [{ field: 'key', op: '==', value: 'seq-key' }],
      includeDeleted: false,
    })
    const row = stored.data[0]
    if (row === undefined) {
      throw new Error('missing idempotency fixture')
    }
    await farm.value.repo.update(
      'idempotency_keys',
      row['id'] as string,
      { expires_at: '2000-01-01T00:00:00.001Z' },
      row['rev'] as number,
      'seed',
    )
    const res = await farm.value.request('POST', '/invoices', {
      body: invoiceBody('seq'),
      headers: { 'idempotency-key': 'seq-key' },
    })
    // PLAN-backend.md: TTL 24 h — after it, the same key is a new request, not a replay.
    expect(res.headers.get('idempotent-replay')).not.toBe('true')
    expect(res.status).toBe(201)
  })
})

describe('an invoice cannot be paid twice over', () => {
  const farm: { value: Farm } = { value: undefined as unknown as Farm }
  const ids: { settled: string; raced: string } = { settled: '', raced: '' }

  beforeAll(async () => {
    farm.value = await startFarm()
    await addCycle4Costs(farm.value)
    await addWholesaleCustomer(farm.value)
    ids.settled = await makeInvoice(farm.value, 'invoice-settled', 'settled')
    ids.raced = await makeInvoice(farm.value, 'invoice-raced', 'raced')
  })

  afterAll(async () => {
    await farm.value.close()
  })

  it('lets one payment settle the whole outstanding balance', async () => {
    const res = await paymentBody('pay-seq', farm.value, ids.settled)
    expect(res.status).toBe(201)
    const invoice = data<Record<string, unknown>>(res).invoice as Record<string, unknown>
    expect(invoice.outstanding_piastres).toBe(0)
    expect(invoice.status).toBe('paid')
  })

  it('refuses a payment larger than the balance', async () => {
    const res = await farm.value.request('POST', `/invoices/${ids.raced}/payments`, {
      body: {
        amount_piastres: LINE_VALUE + 1,
        method: 'cash',
        occurred_at: '2026-07-18T13:00:00.001Z',
      },
      headers: { 'idempotency-key': 'pay-over' },
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('OVERPAYMENT')
  })

  it('never books more against an invoice than it is owed', async () => {
    const before = await countRows(farm.value, 'payments')
    const results = await Promise.all([
      paymentBody('race-pay-a', farm.value, ids.raced),
      paymentBody('race-pay-b', farm.value, ids.raced),
    ])
    const rows = await farm.value.repo.list('payments', {
      limit: 200,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [{ field: 'invoice_id', op: '==', value: ids.raced }],
      includeDeleted: false,
    })
    const booked = rows.data.reduce((sum, row) => sum + (row['amount_piastres'] as number), 0)
    // INV-7 / PRD §5: the money the farmer is shown can never exceed the document it settles.
    // This case is GREEN, and green here does not mean safe. `MemoryRepo.transaction` is a
    // buffered write set committed whole, so the second request's `invoiceTotals` read lands
    // after the first commit and correctly returns OVERPAYMENT. The route still reads the
    // totals *outside* the transaction (api/routes/sales.ts:398-408) — that is the defect, and
    // only the adapter hides it. The adapter that ships has no test (TEST-PLAN §11, O-7).
    // Ask: move the totals read inside the transaction so the guarantee is the route's.
    //   Owner: backend lead.
    expect(rows.data.length).toBeLessThanOrEqual(1)
    expect((await countRows(farm.value, 'payments')) - before).toBeLessThanOrEqual(1)
    expect(booked).toBeLessThanOrEqual(LINE_VALUE)
    expect(results.filter((res) => res.status === 201).length).toBeLessThanOrEqual(1)
  })
})
