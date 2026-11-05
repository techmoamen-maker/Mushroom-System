import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DERIVED_FIELDS } from '../../../../src/lib/data/schema'
import {
  data,
  describeResult,
  errorCode,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/derived-fields.test.ts`, case for case.
 *
 * INV-3: every field is either stored (S) or derived (D), and a client may never write a D.
 * `convex/lib/fields.ts:176-187` (`rejectDerivedFields`, twin of `api/lib/guards.ts:38-48`) runs
 * first inside `parseWriteBody` (`:189-221`), before the required-field and unknown-field loops,
 * so a body carrying only a derived key is the shortest honest probe and answers FIELD_DERIVED.
 * Invoices are the exception: `convex/sales_ops.ts:443-511` (`patchInvoice`) uses its own
 * allow-list on PATCH, and `convex/special_routes.ts:437-446` routes POST /invoices to
 * `sales_ops.createInvoice` (`:244-441`), which stores only its own fields and ignores derived
 * keys — so the POST probe is a complete, valid invoice and the assertion is on storage, not the
 * status code.
 *
 * The `DERIVED_FIELDS` map is shared with Express (`src/lib/data/schema/index.ts:50-67`), byte for
 * byte, so the probe list below is identical to p8's `CRUD_PROBES`.
 */

const SENTINEL = 12345

interface Probe {
  collection: keyof typeof DERIVED_FIELDS
  field: string
  method: 'POST' | 'PATCH'
  path: string
  body: Record<string, unknown>
}

const CRUD_PROBES: Probe[] = (
  [
    ['greenhouses', 'status', 'PATCH', '/greenhouses/1'],
    ['greenhouses', 'annual_rent_piastres', 'PATCH', '/greenhouses/1'],
    ['greenhouses', 'utilization_rate_bp', 'PATCH', '/greenhouses/1'],
    ['greenhouses', 'current_phase', 'PATCH', '/greenhouses/1'],
    ['cycles', 'elapsed_days', 'POST', '/cycles'],
    ['cycles', 'total_harvest_g', 'POST', '/cycles'],
    ['cycles', 'be_bp', 'POST', '/cycles'],
    ['cycles', 'net_profit_piastres', 'POST', '/cycles'],
    ['cycles', 'cost_per_kg_piastres', 'POST', '/cycles'],
    ['cycles', 'schedule', 'POST', '/cycles'],
    ['petty_cash', 'current_balance_piastres', 'POST', '/petty-cash'],
    ['inventory_items', 'qty_on_hand', 'POST', '/inventory-items'],
    ['inventory_items', 'below_safety', 'POST', '/inventory-items'],
    ['customers', 'outstanding_piastres', 'POST', '/customers'],
    ['customers', 'credit_available_piastres', 'POST', '/customers'],
    ['partners', 'profit_share_piastres', 'POST', '/partners'],
    ['assets', 'monthly_depreciation_piastres', 'POST', '/assets'],
    ['assets', 'book_value_piastres', 'POST', '/assets'],
    ['assets', 'next_maintenance_date', 'POST', '/assets'],
  ] as Array<[Probe['collection'], string, Probe['method'], string]>
).map(([collection, field, method, path]) => ({
  collection,
  field,
  method,
  path,
  body: { [field]: SENTINEL },
}))

/** Creates a wholesale customer with no credit ceiling and returns its server-allocated id. */
async function addCustomer(farm: Farm): Promise<string> {
  const created = await farm.post('/customers', {
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: null,
    credit_limit_piastres: 0,
    payment_terms_days: 30,
    is_active: true,
    notes: null,
  })
  expect(created.status, describeResult(created)).toBe(201)
  return data<{ id: string }>(created).id
}

/** Sells one grade-A line of 2 000 000 piastres over the real invoice path. */
async function sell(farm: Farm, customerId: string): Promise<string> {
  const res = await farm.post('/invoices', {
    customer_id: customerId,
    issued_at: '2026-07-18T12:00:00.001Z',
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  })
  expect(res.status, describeResult(res)).toBe(201)
  return data<{ id: string }>(res).id
}

describe('a client cannot write a derived field through its own collection', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  for (const probe of CRUD_PROBES) {
    it(`refuses ${probe.collection}.${probe.field} on ${probe.method} ${probe.path}`, async () => {
      if (probe.method === 'PATCH') {
        // p8 reads the rev through `farm.repo.get`; here the rev comes from GET over the router,
        // and PATCH requires a valid `If-Match` (`convex/http.ts:335-338`). `parseWriteBody`
        // rejects derived fields before it ever reads the row (`convex/data.ts:202`), so the rev
        // value does not affect the FIELD_DERIVED answer — it only satisfies the header gate.
        const read = await farm.get(probe.path)
        expect(read.status, describeResult(read)).toBe(200)
        const rev = Number((data<Record<string, unknown>>(read) as { rev: number }).rev)
        const res = await farm.request('PATCH', probe.path, {
          body: probe.body,
          ifMatch: rev,
        })
        expect(res.status, describeResult(res)).toBe(409)
        expect(errorCode(res)).toBe('FIELD_DERIVED')
      } else {
        const res = await farm.request('POST', probe.path, {
          body: probe.body,
          headers: { 'idempotency-key': `${probe.collection}-${probe.field}` },
        })
        expect(res.status, describeResult(res)).toBe(409)
        expect(errorCode(res)).toBe('FIELD_DERIVED')
      }
    })
  }

  it('refuses a client-asserted invoice total on PATCH /invoices/:id', async () => {
    const customerId = await addCustomer(farm)
    const invoiceId = await sell(farm, customerId)
    const read = await farm.get(`/invoices/${invoiceId}`)
    expect(read.status, describeResult(read)).toBe(200)
    const rev = Number((data<Record<string, unknown>>(read) as { rev: number }).rev)
    // `patchInvoice` checks its allow-list before anything else (`convex/sales_ops.ts:457-469`),
    // so every derived field answers FIELD_DERIVED even though the invoice is `issued`, not
    // `draft` — the same order Express uses (`api/routes/sales.ts` allow-list before status).
    for (const field of DERIVED_FIELDS['invoices'] ?? []) {
      const res = await farm.request('PATCH', `/invoices/${invoiceId}`, {
        body: { [field]: SENTINEL },
        ifMatch: rev,
      })
      expect(res.status, describeResult(res)).toBe(409)
      expect(errorCode(res)).toBe('FIELD_DERIVED')
    }
  })

  it('never stores a client-supplied invoice total on POST /invoices', async () => {
    const customerId = await addCustomer(farm)
    const res = await farm.request('POST', '/invoices', {
      body: {
        customer_id: customerId,
        issued_at: '2026-07-18T12:00:00.001Z',
        total_piastres: SENTINEL,
        paid_piastres: SENTINEL,
        outstanding_piastres: SENTINEL,
        lines: [
          {
            cycle_id: '4',
            grade: 'A',
            qty_milli: 1_000_000,
            unit_price_piastres: 2000,
            line_total_piastres: SENTINEL,
          },
        ],
      },
      headers: { 'idempotency-key': 'invoice-derived' },
    })
    // `createInvoice` stores only its own fields and ignores derived keys (`convex/sales_ops.ts:380-423`);
    // stripping is the safe half of the contract, so the assertion is on storage, not on the
    // status code (`api/routes/sales.ts:26-34` twins this behaviour).
    expect(res.status, describeResult(res)).toBe(201)
    const created = data<{ id: string }>(res)
    const invoice = await farm.get(`/invoices/${created.id}`)
    expect(invoice.status, describeResult(invoice)).toBe(200)
    const stored = data<Record<string, unknown>>(invoice)
    for (const field of DERIVED_FIELDS['invoices'] ?? []) {
      expect(stored[field]).not.toBe(SENTINEL)
    }
    const lines = await farm.get(`/transactions?invoice_id=${created.id}`)
    expect(lines.status, describeResult(lines)).toBe(200)
    for (const line of data<Array<Record<string, unknown>>>(lines)) {
      expect(line['line_total_piastres']).not.toBe(SENTINEL)
    }
  })

  it('covers every derived field the schema declares, through the endpoint that owns it', () => {
    // Guards this file itself against drifting from the schema: a new D field must get a probe.
    const probed = new Set(CRUD_PROBES.map((probe) => `${probe.collection}.${probe.field}`))
    for (const [collection, fields] of Object.entries(DERIVED_FIELDS)) {
      for (const field of fields ?? []) {
        if (collection === 'invoices' || collection === 'transactions') {
          continue
        }
        expect(probed.has(`${collection}.${field}`)).toBe(true)
      }
    }
  })
})
