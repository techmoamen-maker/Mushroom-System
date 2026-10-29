import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DERIVED_FIELDS } from '../../../../src/lib/data/schema'
import { addRow, addWholesaleCustomer, errorCode, readRev, startFarm, type Farm } from './farm-harness'

/**
 * INV-3: every field is either stored (S) or derived (D), and a client may never write a D.
 * `rejectDerivedFields` (api/lib/guards.ts:38-48) runs before the required-field loop inside
 * `parseWriteBody`, so a body carrying only the derived key is the shortest honest probe.
 * Invoices are the exception: `api/routes/sales.ts` uses its own allow-list on PATCH and a
 * zod object on POST, so the POST probe must be a complete, valid invoice.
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

describe('a client cannot write a derived field through its own collection', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addWholesaleCustomer(farm)
    await addRow(farm, 'invoices', 'inv1', {
      customer_id: '1',
      issued_at: '2026-07-18T12:00:00.001Z',
      due_date: '2026-08-18',
      payment_terms_days: 30,
      dispatch_note_no: null,
      notes: null,
      status: 'issued',
    })
  })

  afterAll(async () => {
    await farm.close()
  })

  for (const probe of CRUD_PROBES) {
    it(`refuses ${probe.collection}.${probe.field} on ${probe.method} ${probe.path}`, async () => {
      const options: Parameters<Farm['request']>[2] = { body: probe.body }
      if (probe.method === 'PATCH') {
        options.ifMatch = await readRev(farm, probe.collection, probe.path.split('/').pop() as string)
      } else {
        options.headers = { 'idempotency-key': `${probe.collection}-${probe.field}` }
      }
      const res = await farm.request(probe.method, probe.path, options)
      expect(res.status).toBe(409)
      expect(errorCode(res)).toBe('FIELD_DERIVED')
    })
  }

  it('refuses a client-asserted invoice total on PATCH /invoices/:id', async () => {
    for (const field of DERIVED_FIELDS['invoices'] ?? []) {
      const res = await farm.request('PATCH', '/invoices/inv1', {
        body: { [field]: SENTINEL },
        ifMatch: await readRev(farm, 'invoices', 'inv1'),
      })
      expect(res.status).toBe(409)
      expect(errorCode(res)).toBe('FIELD_DERIVED')
    }
  })

  it('never stores a client-supplied invoice total on POST /invoices', async () => {
    const res = await farm.request('POST', '/invoices', {
      body: {
        customer_id: '1',
        issued_at: '2026-07-18T12:00:00.001Z',
        total_piastres: SENTINEL,
        paid_piastres: SENTINEL,
        outstanding_piastres: SENTINEL,
        lines: [
          {
            cycle_id: '4',
            grade: 'A',
            qty_milli: 1000000,
            unit_price_piastres: 2000,
            line_total_piastres: SENTINEL,
          },
        ],
      },
      headers: { 'idempotency-key': 'invoice-derived' },
    })
    // POST /invoices answers 409 nowhere: `invoiceSchema` (api/routes/sales.ts:26-34) strips
    // unknown keys instead of rejecting them like every other collection does. Stripping is the
    // safe half of the contract, so the assertion is on storage, not on the status code.
    expect([201, 409]).toContain(res.status)
    const created = (res.body['data'] ?? {}) as { id?: string }
    if (created.id === undefined) {
      return
    }
    const invoice = await farm.repo.get('invoices', created.id)
    for (const field of DERIVED_FIELDS['invoices'] ?? []) {
      expect(invoice?.[field]).not.toBe(SENTINEL)
    }
    const lines = await farm.repo.list('transactions', {
      limit: 50,
      cursor: null,
      sortField: 'created_at',
      direction: 'asc',
      filters: [{ field: 'invoice_id', op: '==', value: created.id }],
      includeDeleted: false,
    })
    for (const line of lines.data) {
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
