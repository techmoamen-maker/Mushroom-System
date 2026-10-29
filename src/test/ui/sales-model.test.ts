import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { farmDateAdd, farmInstant, isoDateToday } from '@/src/lib/format'
import {
  INVOICE_MAX_LINES,
  customerBalance,
  customerBody,
  dedupeCustomers,
  dedupeInvoices,
  duplicateName,
  emptyInvoiceLine,
  invoiceLineViews,
  invoiceRows,
  invoiceWrite,
  linePreview,
  linesOf,
  paymentBody,
  paymentsOf,
  priceFor,
  returnBody,
  serverMoney,
  type CustomerRow,
  type InvoiceDraft,
  type InvoiceRow,
  type PriceRow,
} from '@/src/lib/salesModel'
import { isIsoUtc } from '@/api/lib/validate'
import { customerRow, invoiceRow, paymentRow, priceRow, transactionRow } from './farm'

/**
 * PLAN §4.15–4.18 against the real contract (`api/routes/sales.ts:20-45`). Two things the
 * screens may not invent, and both are decided here rather than in a component: the money
 * (the server totals an invoice; the device only echoes a preview) and the date an instant
 * must carry (the server's `isIsoUtc` is the gate every `*_at` field passes).
 */

const ISSUED = '2026-10-24'

function draft(overrides: Partial<InvoiceDraft> = {}): InvoiceDraft {
  return {
    customerId: '60',
    issuedDate: ISSUED,
    dueDate: '',
    dispatchNote: '',
    notes: '',
    lines: [{ ...emptyInvoiceLine(), cycleId: '41', qty: '12.50' }],
    ...overrides,
  }
}

const PRICES: PriceRow[] = [priceRow()]
const CUSTOMER: CustomerRow = customerRow()

describe('invoiceWrite (§4.16)', () => {
  it('sends what `POST /invoices` reads and leaves the server the number, the status and the price', () => {
    const built = invoiceWrite(draft(), PRICES, CUSTOMER)
    expect(built.errors).toEqual({})
    expect(built.lineErrors).toEqual([{}])
    expect(built.payload).toMatchObject({
      customer_id: '60',
      lines: [{ cycle_id: '41', grade: 'A', qty_milli: 12_500 }],
      issued_at: '2026-10-24T12:00:00.001Z',
      // The customer's own terms, added to the issue date: 24 Oct + 15 → 8 Nov.
      due_date: '2026-11-08',
      payment_terms_days: 15,
      invoice_no: null,
      status: 'draft',
      dispatch_note_no: null,
      notes: null,
    })
    // An untyped price is not a zero price: the field is absent so `POST /invoices` resolves
    // it from the price list (`sales.ts:158-176`), which is the only authority for it.
    const lines = built.payload?.['lines'] as Array<Record<string, unknown>>
    expect(Object.keys(lines[0] ?? {})).toEqual(['cycle_id', 'grade', 'qty_milli'])
  })

  it('keeps a typed price, a hand-picked due date and the optional texts', () => {
    const built = invoiceWrite(
      draft({
        dueDate: '2026-12-01',
        dispatchNote: ' DX-7 ',
        notes: 'تسليم صباحي',
        lines: [{ cycleId: '41', grade: 'B', qty: '3', price: '48.25' }],
      }),
      PRICES,
      CUSTOMER,
    )
    expect(built.payload).toMatchObject({
      lines: [{ grade: 'B', qty_milli: 3_000, unit_price_piastres: 4_825 }],
      due_date: '2026-12-01',
      dispatch_note_no: 'DX-7',
      notes: 'تسليم صباحي',
    })
  })

  it('names the customer, the date and the lines it is missing, and posts nothing', () => {
    const built = invoiceWrite(
      draft({ customerId: '', issuedDate: '', lines: [] }),
      PRICES,
      CUSTOMER,
    )
    expect(built.payload).toBeNull()
    expect(built.errors).toEqual({
      customerId: COPY.sales.pickCustomer,
      issuedDate: COPY.fields.errIncomplete,
      lines: COPY.sales.linesEmpty,
    })
  })

  it('refuses a line with no quantity, and one whose grade has no price anywhere', () => {
    const noQty = invoiceWrite(draft({ lines: [{ ...emptyInvoiceLine(), cycleId: '41', qty: '0' }] }), PRICES, CUSTOMER)
    expect(noQty.payload).toBeNull()
    expect(noQty.lineErrors).toEqual([{ qty: COPY.sales.errQty }])

    // Grade C is not on the list, and nothing was typed: the device will not guess a price.
    const noPrice = invoiceWrite(draft({ lines: [{ ...emptyInvoiceLine(), grade: 'C', cycleId: '41', qty: '2' }] }), PRICES, CUSTOMER)
    expect(noPrice.payload).toBeNull()
    expect(noPrice.lineErrors).toEqual([{ price: COPY.sales.priceMissing }])

    const noCycle = invoiceWrite(draft({ lines: [{ ...emptyInvoiceLine(), qty: '2' }] }), PRICES, CUSTOMER)
    expect(noCycle.lineErrors).toEqual([{ cycleId: COPY.sales.pickCycle }])
  })

  it('holds the 50-line ceiling the route itself enforces', () => {
    const lines = Array.from({ length: INVOICE_MAX_LINES + 1 }, () => ({ ...emptyInvoiceLine(), cycleId: '41', qty: '1' }))
    expect(invoiceWrite(draft({ lines }), PRICES, CUSTOMER).errors.lines).toBe(COPY.sales.tooManyLines)
  })

  it('sends no terms at all when the customer is unknown, so the server keeps its default', () => {
    const built = invoiceWrite(draft(), PRICES, null)
    expect(built.payload).toMatchObject({ payment_terms_days: 0, due_date: ISSUED })
  })
})

describe('business dates on the wire (§4.16)', () => {
  it('adds calendar days, crossing a month and a year without a float', () => {
    expect(farmDateAdd('2026-10-24', 15)).toBe('2026-11-08')
    expect(farmDateAdd('2026-12-30', 3)).toBe('2027-01-02')
    expect(farmDateAdd('2026-02-27', 3)).toBe('2026-03-02')
    expect(farmDateAdd('2026-10-24', 0)).toBe('2026-10-24')
    expect(farmDateAdd('ليست تاريخًا', 5)).toBeNull()
  })

  it('emits the instant the server accepts, and says why an ordinary ISO stamp does not', () => {
    // `isIsoUtc` (`api/lib/validate.ts:7`) compares `toISOString()` against the text with any
    // `.000` stripped, so a whole-second stamp and a `.000Z` stamp both fail. The client is the
    // one that has to speak that dialect today — Backend ask: accept the two common shapes.
    expect(isIsoUtc('2026-10-24T12:00:00Z')).toBe(false)
    expect(isIsoUtc('2026-10-24T12:00:00.000Z')).toBe(false)
    expect(isIsoUtc(farmInstant(ISSUED))).toBe(true)
    expect(isIsoUtc(farmInstant(isoDateToday()))).toBe(true)
    // An invoice body is refused whole, so the pin is worth keeping for every field at once.
    const built = invoiceWrite(draft(), PRICES, CUSTOMER)
    const issued = built.payload?.['issued_at']
    expect(typeof issued).toBe('string')
    expect(isIsoUtc(String(issued))).toBe(true)
  })
})

describe('priceFor (§4.16)', () => {
  const rows = [
    priceRow({ id: '1', price_piastres: 50_000, valid_from: '2026-09-01' }),
    priceRow({ id: '2', price_piastres: 55_000, valid_from: '2026-10-01' }),
    priceRow({ id: '3', price_piastres: 60_000, valid_from: '2026-11-01' }),
    priceRow({ id: '4', price_piastres: 99_000, grade: 'B', valid_from: '2026-10-01' }),
    priceRow({ id: '5', price_piastres: 88_000, customer_id: '77', valid_from: '2026-10-01' }),
    priceRow({ id: '6', price_piastres: 77_000, is_active: false, valid_from: '2026-10-05' }),
  ]

  it('takes the newest active row for that customer and grade, on or before the invoice date', () => {
    expect(priceFor(rows, '60', 'A', '2026-10-24')).toBe(55_000)
    expect(priceFor(rows, '60', 'A', '2026-10-01')).toBe(55_000)
    expect(priceFor(rows, '60', 'A', '2026-09-15')).toBe(50_000)
    // The row dated 01/11 is only in force from 01/11, so a November invoice reads it.
    expect(priceFor(rows, '60', 'A', '2026-11-15')).toBe(60_000)
    // Before the oldest row, and for a grade nobody priced, there is no number to claim.
    expect(priceFor(rows, '60', 'A', '2026-08-01')).toBeNull()
    expect(priceFor(rows, '60', 'C', '2026-10-24')).toBeNull()
    expect(priceFor(rows, '60', 'B', '2026-10-24')).toBe(99_000)
    // Another customer's list is not this one's, and a deactivated row never answers.
    expect(priceFor(rows, '77', 'A', '2026-10-24')).toBe(88_000)
    expect(priceFor(rows, '60', 'A', '2026-10-06')).toBe(55_000)
  })
})

describe('the twin the outbox leaves behind (§FE-3)', () => {
  it('collapses the local draft once the server copy with the same number is cached', () => {
    const local = invoiceRow({ id: 'local-1', invoice_no: 'INV-2026-0142' })
    const server = invoiceRow({ id: '70' })
    expect(dedupeInvoices([local, server])).toEqual([server])
    // Until the pull lands, the local row is the only copy of the number — it stays.
    expect(dedupeInvoices([local])).toEqual([local])
    // A draft the server never numbered (no answer yet) is not a twin of anything.
    const blank = invoiceRow({ id: 'local-2', invoice_no: null })
    expect(dedupeInvoices([blank, server])).toEqual([blank, server])
  })

  it('collapses a queued customer on the pair the farmer typed, name and phone', () => {
    const local = customerRow({ id: 'local-9', name: 'تاجر الجملة', phone: '01000000001' })
    const server = customerRow({ id: '60' })
    expect(dedupeCustomers([local, server])).toEqual([server])
    expect(dedupeCustomers([local])).toEqual([local])
    // A second customer who happens to share the name but not the phone is a different row.
    const other = customerRow({ id: 'local-10', phone: '01000000002' })
    expect(dedupeCustomers([other, server])).toEqual([other, server])
  })

  it('warns on a repeated name before it is saved, without blocking the submit', () => {
    const rows = [customerRow()]
    // The warning survives stray spacing, because that is how a farmer retypes the name.
    expect(duplicateName(rows, ' تاجر الجملة  ')).toBe(true)
    expect(duplicateName(rows, 'سوبر ماركت الهرم')).toBe(false)
    expect(duplicateName(rows, '')).toBe(false)
  })
})

describe('invoice and payment ordering (§4.15, §4.17)', () => {
  it('shows the newest business date first and the newest payment first', () => {
    const rows: InvoiceRow[] = [
      invoiceRow({ id: '1', issued_at: '2026-10-01T12:00:00.001Z' }),
      invoiceRow({ id: '2', issued_at: '2026-10-24T12:00:00.001Z' }),
    ]
    expect(invoiceRows(rows).map((row) => row.id)).toEqual(['2', '1'])

    const lines = [transactionRow({ id: '2' }), transactionRow({ id: '1' }), transactionRow({ id: '3', invoice_id: '71' })]
    expect(linesOf(lines, '70').map((line) => line.id)).toEqual(['1', '2'])

    const pays = [
      paymentRow({ id: 'a', occurred_at: '2026-10-25T12:00:00.001Z' }),
      paymentRow({ id: 'b', occurred_at: '2026-10-26T12:00:00.001Z' }),
      paymentRow({ id: 'c', invoice_id: '71' }),
    ]
    expect(paymentsOf(pays, '70').map((payment) => payment.id)).toEqual(['b', 'a'])
  })
})

describe('paymentBody (§4.17)', () => {
  it('takes an amount, a method and a date, and nothing else', () => {
    expect(paymentBody({ amountEgp: '150.00', method: 'bank', date: ISSUED, reference: ' CHQ-3 ' }).body).toEqual({
      amount_piastres: 15_000,
      method: 'bank',
      occurred_at: '2026-10-24T12:00:00.001Z',
      reference: 'CHQ-3',
    })
    const empty = paymentBody({ amountEgp: '', method: '', date: '', reference: '' })
    expect(empty.body).toBeNull()
    expect(empty.errors).toEqual({
      amount: COPY.sales.errAmount,
      method: COPY.sales.pickMethod,
      date: COPY.fields.errIncomplete,
    })
    // A zero payment is a no-op the ledger should never see.
    expect(paymentBody({ amountEgp: '0', method: 'cash', date: ISSUED, reference: '' }).errors.amount).toBe(COPY.sales.errAmount)
    // A blank reference is absent, not an empty string the server would store.
    expect(paymentBody({ amountEgp: '1', method: 'cash', date: ISSUED, reference: '  ' }).body).not.toHaveProperty('reference')
  })
})

describe('returnBody (§4.17)', () => {
  it('requires a positive quantity and a reason the server can audit', () => {
    expect(returnBody({ qty: '2.500', reason: 'تعفن' }).body).toEqual({ qty_milli: 2_500, return_reason: 'تعفن' })
    const bad = returnBody({ qty: '0', reason: '' })
    expect(bad.body).toBeNull()
    expect(bad.errors).toEqual({ qty: COPY.sales.errQty, reason: COPY.sales.returnReason })
  })
})

describe('customerBody (§4.18)', () => {
  it('sends exactly the fields `customerConfig.required` names', () => {
    const built = customerBody({ name: 'محل الفراهيدي ', phone: '', type: 'supermarket', creditLimitEgp: '2500.00', termsDays: '30' })
    expect(built.body).toEqual({
      name: 'محل الفراهيدي',
      type: 'supermarket',
      phone: null,
      credit_limit_piastres: 250_000,
      payment_terms_days: 30,
      is_active: true,
    })
    const bad = customerBody({ name: ' ', phone: '', type: '', creditLimitEgp: 'x', termsDays: '400' })
    expect(bad.body).toBeNull()
    expect(bad.errors).toEqual({
      name: COPY.sales.errCustomerName,
      type: COPY.sales.errCustomerType,
      creditLimit: COPY.fields.errMoney,
      terms: COPY.sales.errTerms,
    })
    // A zero limit and same-day terms are legal, not missing values.
    expect(customerBody({ name: 'كشك', phone: '', type: 'factory', creditLimitEgp: '0', termsDays: '0' }).errors).toEqual({})
  })
})

describe('money the server published, and the echo the device may show (FE-5, FE-6)', () => {
  it('renders a published figure and says nothing where the server said nothing', () => {
    expect(serverMoney(1_234_567)).toBe('12,345.67 EGP')
    expect(serverMoney(null)).toBeNull()
    expect(serverMoney(undefined)).toBeNull()
    // `/sync/invoices` carries the raw document, so a cached list row has no balance to show.
    expect(customerBalance(customerRow())).toBeNull()
    expect(customerBalance(customerRow({ outstanding_piastres: 500 }))).toBe('5.00 EGP')
    expect(customerBalance(null)).toBeNull()
  })

  it('maps a line from whichever source the cache or the fetch supplied, and never totals it', () => {
    const cached = invoiceLineViews(null, [transactionRow()])
    expect(cached).toEqual([
      {
        id: '71',
        cycle_id: '41',
        grade: 'A',
        qty_milli: 10_000,
        unit_price_piastres: 55_000,
        is_return: false,
        line_total_piastres: null,
      },
    ])
    const remote = invoiceLineViews(
      [
        {
          id: '71',
          line_no: 1,
          cycle_id: '41',
          grade: 'A',
          qty_milli: 10_000,
          unit_price_piastres: 55_000,
          line_total_piastres: 550_000,
          is_return: false,
        },
      ],
      [transactionRow()],
    )
    // The fetched answer is the one shown, and the cache rows are not added to it.
    expect(remote).toHaveLength(1)
    expect(remote[0]?.line_total_piastres).toBe(550_000)
  })

  it('echoes a line total only when both factors are on screen', () => {
    expect(linePreview(12_500, 55_000)).toBe('6,875.00')
    expect(linePreview(null, 55_000)).toBeNull()
    expect(linePreview(12_500, null)).toBeNull()
    expect(linePreview(0, 55_000)).toBeNull()
    expect(linePreview(1_000, 0)).toBe('0.00')
  })
})
