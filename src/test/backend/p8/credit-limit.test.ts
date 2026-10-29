import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  addRow,
  data,
  errorCode,
  errorDetails,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * P2-3: the ceiling used to compare *lifetime signed sales* to the credit limit, so a customer
 * who had already paid in full stayed blocked forever. The guard must compare what is still
 * owed — invoiced, non-void lines less cash received — which is the same figure
 * `/invoices/:id/payments` calls `outstanding`.
 */

const LINE_VALUE = 2_000_000 // divRound(1 000 000 × 2 000, 1 000)
const CREDIT_LIMIT = 2_500_000

function invoiceBody(notes: string) {
  return {
    customer_id: '1',
    issued_at: '2026-07-18T12:00:00.001Z',
    notes,
    lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
  }
}

describe('the credit ceiling counts what the customer still owes', () => {
  let farm: Farm
  let firstInvoice: string
  let sequence = 0

  beforeAll(async () => {
    farm = await startFarm()
    await addCycle4Costs(farm)
    await addRow(farm, 'customers', '1', {
      name: 'تاجر الجملة',
      type: 'wholesale',
      phone: null,
      credit_limit_piastres: CREDIT_LIMIT,
      payment_terms_days: 30,
      is_active: true,
      notes: null,
    })
  })

  afterAll(async () => {
    await farm.close()
  })

  it('accepts the first invoice and refuses the next one at the ceiling', async () => {
    sequence += 1
    const first = await farm.request('POST', '/invoices', {
      body: invoiceBody('first'),
      headers: { 'idempotency-key': `credit-${String(sequence)}` },
    })
    expect(first.status).toBe(201)
    firstInvoice = data<{ id: string }>(first).id

    sequence += 1
    const second = await farm.request('POST', '/invoices', {
      body: invoiceBody('second'),
      headers: { 'idempotency-key': `credit-${String(sequence)}` },
    })
    expect(second.status).toBe(409)
    expect(errorCode(second)).toBe('CREDIT_LIMIT_EXCEEDED')
    expect(errorDetails(second)?.['outstanding_piastres']).toBe(LINE_VALUE)
  })

  it('lets the customer buy again once the first invoice is paid in full', async () => {
    const paid = await farm.request('POST', `/invoices/${firstInvoice}/payments`, {
      body: {
        amount_piastres: LINE_VALUE,
        method: 'cash',
        occurred_at: '2026-07-18T13:00:00.001Z',
      },
      headers: { 'idempotency-key': 'credit-payment-1' },
    })
    expect(paid.status).toBe(201)

    sequence += 1
    const second = await farm.request('POST', '/invoices', {
      body: invoiceBody('second attempt after payment'),
      headers: { 'idempotency-key': `credit-${String(sequence)}` },
    })
    expect(second.status).toBe(201)
  })

  it('blocks the third invoice while the second is still unpaid', async () => {
    sequence += 1
    const third = await farm.request('POST', '/invoices', {
      body: invoiceBody('third'),
      headers: { 'idempotency-key': `credit-${String(sequence)}` },
    })
    expect(third.status).toBe(409)
    expect(errorCode(third)).toBe('CREDIT_LIMIT_EXCEEDED')
    expect(errorDetails(third)?.['outstanding_piastres']).toBe(LINE_VALUE)
  })
})
