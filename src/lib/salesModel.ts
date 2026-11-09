import { parseNumberField } from '@/src/components/primitives/NumberField'
import { COPY } from '@/src/lib/i18n'
import { farmDateAdd, farmInstant, isoDateParts, moneyEgp, moneyPiastres } from '@/src/lib/format'
import { lineValuePiastres, signedQty } from '@/src/lib/money'
import { LOCAL_ID_PREFIX } from '@/src/lib/cycleRules'
import type { Grade } from '@/src/lib/data/schema/conventions'
import type { InvoiceDoc, InvoiceStatus, PaymentDoc, TransactionDoc } from '@/src/lib/data/schema/group-finance'
import type { CustomerDoc, CustomerType, PriceListItemDoc } from '@/src/lib/data/schema/group-farm'
import type { InvoiceWithTotals } from '@/src/hooks/api'

/**
 * The sales view and the invoice/payment/return/customer bodies (PLAN §4.15–4.18),
 * typed against `api/routes/sales.ts:19-47` and `api/lib/resources.ts:165-200`.
 *
 * Two rules decide the whole module:
 *
 * - Money is the server's. `GET /invoices/:id` publishes `total/paid/outstanding_piastres`
 *   (`invoiceReadConfig.derivedExtra`), but `GET /sync/invoices` stores the raw document,
 *   so a cached row has a number only where the server wrote one. An invoice the list has
 *   no total for shows «—» — the lines are never summed here (FE-5).
 * - `POST /invoices` is the only way in. `invoiceReadConfig` sets `create: null`
 *   (`resources.ts:798`), so the generic CRUD route refuses an invoice; the hand-written
 *   action route at the same path takes exactly the body built below, and the durable
 *   outbox posts to that path (`src/lib/data/outbox.ts:38`), which is what lets an offline
 *   draft queue. Its `invoice_no` and totals arrive with the server's answer.
 */

export type InvoiceRow = InvoiceDoc & {
  id: string
} & Partial<Pick<InvoiceWithTotals, 'total_piastres' | 'paid_piastres' | 'outstanding_piastres'>>
export type InvoiceLineRow = TransactionDoc & { id: string }
export type PaymentRow = PaymentDoc & { id: string }
/**
 * `customerConfig` publishes no derived fields (`api/lib/resources.ts:165`), so a cached
 * customer has no balance today. The two optional fields are the names the schema registry
 * already reserves for them (`src/lib/data/schema/index.ts:64`): the screen reads «—» until
 * the server fills them — Backend ask: add them to `customerConfig.derivedExtra`.
 */
export type CustomerRow = CustomerDoc & {
  id: string
  outstanding_piastres?: number
  credit_available_piastres?: number
}
export type PriceRow = PriceListItemDoc & { id: string }

/** `z.array(lineSchema).min(1).max(50)` (`sales.ts:28`). */
export const INVOICE_MAX_LINES = 50

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = COPY.invoiceStatus

export const INVOICE_STATUS_TONE: Record<InvoiceStatus, 'neutral' | 'success' | 'warning' | 'danger'> = {
  draft: 'neutral',
  issued: 'warning',
  partially_paid: 'warning',
  paid: 'success',
  void: 'danger',
}

/** Every status the server can put on an invoice, in the order the filter chips show. */
export const INVOICE_STATUSES: readonly InvoiceStatus[] = ['draft', 'issued', 'partially_paid', 'paid', 'void']

/** The list filter: one server status, or everything. */
export type InvoiceStatusFilter = 'all' | InvoiceStatus

export const CUSTOMER_TYPES: readonly CustomerType[] = ['wholesale', 'supermarket', 'restaurant', 'factory']

export const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = COPY.customerTypes

export const PAYMENT_METHODS: readonly PaymentDoc['method'][] = ['cash', 'bank', 'cheque', 'wallet']

export const PAYMENT_METHOD_LABELS: Record<PaymentDoc['method'], string> = COPY.paymentMethods

function isLocal(id: string): boolean {
  return id.startsWith(LOCAL_ID_PREFIX)
}

/** A row this device minted and the server has never seen — no server action applies to it. */
export function isLocalId(id: string): boolean {
  return isLocal(id)
}

/**
 * The twin `flushOutbox` leaves behind: the outbox stores the server's answer under the
 * device's own `doc_id`, then the delta pull brings the same invoice again under the id the
 * server minted. `invoice_no` is the server's own natural key, so the local row goes once the
 * server copy is in the cache — and stays while it is the only copy there (which is how a
 * flushed-but-not-yet-pulled invoice still shows its number).
 */
export function dedupeInvoices(rows: readonly InvoiceRow[]): InvoiceRow[] {
  const serverNumbers = new Set<string>()
  for (const row of rows) {
    if (!isLocal(row.id) && row.invoice_no !== null) {
      serverNumbers.add(row.invoice_no)
    }
  }
  return rows.filter((row) => {
    if (!isLocal(row.id) || row.invoice_no === null) {
      return true
    }
    return !serverNumbers.has(row.invoice_no)
  })
}

/** Newest business date first; a queued draft carries the date the farmer picked. */
export function invoiceRows(rows: readonly InvoiceRow[]): InvoiceRow[] {
  return dedupeInvoices(rows).sort((left, right) => (left.issued_at < right.issued_at ? 1 : left.issued_at > right.issued_at ? -1 : 0))
}

export function linesOf(rows: readonly InvoiceLineRow[], invoiceId: string): InvoiceLineRow[] {
  return rows
    .filter((row) => row.invoice_id === invoiceId)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
}

/** One line as the detail shows it, whichever source it came from. */
export interface InvoiceLineView {
  id: string
  cycle_id: string
  grade: Grade
  qty_milli: number
  unit_price_piastres: number
  is_return: boolean
  /** `GET /invoices/:id` publishes it; a cached `transactions` row does not (`null` → «—»). */
  line_total_piastres: number | null
}

export function invoiceLineViews(
  remote: InvoiceWithTotals['lines'] | null,
  cached: readonly InvoiceLineRow[],
): InvoiceLineView[] {
  if (remote !== null) {
    return remote.map((line) => ({
      id: line.id,
      cycle_id: line.cycle_id,
      grade: line.grade,
      qty_milli: line.qty_milli,
      unit_price_piastres: line.unit_price_piastres,
      is_return: line.is_return,
      line_total_piastres: line.line_total_piastres,
    }))
  }
  return cached.map((line) => ({
    id: line.id,
    cycle_id: line.cycle_id,
    grade: line.grade,
    qty_milli: line.qty_milli,
    unit_price_piastres: line.unit_price_piastres,
    is_return: line.is_return,
    line_total_piastres: null,
  }))
}

export function paymentsOf(rows: readonly PaymentRow[], invoiceId: string): PaymentRow[] {
  return rows
    .filter((row) => row.invoice_id === invoiceId)
    .sort((left, right) => (left.occurred_at < right.occurred_at ? 1 : left.occurred_at > right.occurred_at ? -1 : 0))
}

/** Signed exactly the way the server signs a line when it totals an invoice (`sales.ts:80`). */
export function signedLineQty(line: Pick<InvoiceLineRow, 'qty_milli' | 'is_return'>): number {
  return signedQty(line.qty_milli, line.is_return)
}

export function customerOf(customers: readonly CustomerRow[], id: string): CustomerRow | null {
  return customers.find((customer) => customer.id === id) ?? null
}

function customerKey(row: CustomerRow): string {
  return `${row.name.trim().toLowerCase()}|${row.phone === null ? '' : row.phone.trim()}`
}

/**
 * The twin `flushOutbox` leaves behind, collapsed the way `dedupeInvoices` does — but a
 * customer has no server number to key on, so the pair the queued row carries unchanged
 * (name and phone) is the only thing that identifies it. `duplicateName` warns before a
 * repeat can be typed, so the list never meets a real second row that looks like its twin.
 */
export function dedupeCustomers(rows: readonly CustomerRow[]): CustomerRow[] {
  const serverKeys = new Set<string>()
  for (const row of rows) {
    if (!isLocal(row.id)) {
      serverKeys.add(customerKey(row))
    }
  }
  return rows.filter((row) => (isLocal(row.id) ? !serverKeys.has(customerKey(row)) : true))
}

/** The balance the server published for a customer, or null — never a sum of cached invoices. */
export function customerBalance(row: CustomerRow | null): string | null {
  return row === null ? null : serverMoney(row.outstanding_piastres)
}

/**
 * The customer's own price for a grade: the newest active `valid_from` that is on or before
 * the invoice date, which is the row `POST /invoices` resolves when the screen sends no price
 * (`sales.ts:158-176`). Returns piastres, or null when the price list says nothing.
 */
export function priceFor(
  prices: readonly PriceRow[],
  customerId: string,
  grade: Grade,
  onOrBefore: string,
): number | null {
  let best: PriceRow | null = null
  for (const row of prices) {
    if (!row.is_active || row.customer_id !== customerId || row.grade !== grade) {
      continue
    }
    if (isoDateParts(row.valid_from) === null || row.valid_from > onOrBefore) {
      continue
    }
    if (best === null || best.valid_from < row.valid_from) {
      best = row
    }
  }
  return best?.price_piastres ?? null
}

export interface InvoiceLineDraft {
  cycleId: string
  grade: Grade
  qty: string
  price: string
}

export interface InvoiceDraft {
  customerId: string
  issuedDate: string
  dueDate: string
  dispatchNote: string
  notes: string
  lines: InvoiceLineDraft[]
}

export function emptyInvoiceLine(grade: Grade = 'A'): InvoiceLineDraft {
  return { cycleId: '', grade, qty: '', price: '' }
}

export type InvoiceFieldError = 'customerId' | 'issuedDate' | 'dueDate' | 'lines'
export type InvoiceLineError = 'cycleId' | 'qty' | 'price'

export interface InvoiceBuild {
  errors: Partial<Record<InvoiceFieldError, string>>
  lineErrors: Array<Partial<Record<InvoiceLineError, string>>>
  payload: Record<string, unknown> | null
}

/**
 * One object serves both write paths: `POST /invoices` reads it (Zod strips the extra
 * document fields it does not declare) and `enqueueWrite` stores it as the optimistic cache
 * row. The extras are the server's own create defaults for a draft (`invoice_no` and
 * `status` are never the device's to invent, so they stay null/draft until the answer
 * lands) — the same mirror `cycleRules.ts` uses for a queued cycle.
 */
export function invoiceWrite(
  draft: InvoiceDraft,
  prices: readonly PriceRow[],
  customer: CustomerRow | null,
): InvoiceBuild {
  const errors: Partial<Record<InvoiceFieldError, string>> = {}
  const lineErrors: Array<Partial<Record<InvoiceLineError, string>>> = []

  if (draft.customerId === '') {
    errors.customerId = COPY.sales.pickCustomer
  }
  if (isoDateParts(draft.issuedDate) === null) {
    errors.issuedDate = COPY.fields.errIncomplete
  }
  if (draft.dueDate !== '' && isoDateParts(draft.dueDate) === null) {
    errors.dueDate = COPY.fields.errIncomplete
  }
  if (draft.lines.length === 0) {
    errors.lines = COPY.sales.linesEmpty
  } else if (draft.lines.length > INVOICE_MAX_LINES) {
    errors.lines = COPY.sales.tooManyLines
  }

  const lines: Array<Record<string, unknown>> = []
  for (const line of draft.lines) {
    const rowErrors: Partial<Record<InvoiceLineError, string>> = {}
    if (line.cycleId === '') {
      rowErrors.cycleId = COPY.sales.pickCycle
    }
    const qty = parseNumberField('weight', line.qty)
    if (qty === null || qty <= 0) {
      rowErrors.qty = COPY.sales.errQty
    }
    const typed = line.price.trim() === '' ? null : parseNumberField('money', line.price)
    if (typed === null && line.price.trim() !== '') {
      rowErrors.price = COPY.fields.errMoney
    }
    if (typed === null && priceFor(prices, draft.customerId, line.grade, draft.issuedDate) === null) {
      rowErrors.price = COPY.sales.priceMissing
    }
    lineErrors.push(rowErrors)
    if (Object.keys(rowErrors).length > 0 || qty === null) {
      continue
    }
    lines.push({
      cycle_id: line.cycleId,
      grade: line.grade,
      qty_milli: qty,
      // No typed price means the price list is the authority — so the field is left out and
      // the server resolves it, rather than the device guessing at a number it did not type.
      ...(typed === null ? {} : { unit_price_piastres: typed }),
    })
  }

  if (Object.keys(errors).length > 0 || lineErrors.some((row) => Object.keys(row).length > 0)) {
    return { errors, lineErrors, payload: null }
  }

  const terms = customer?.payment_terms_days ?? 0
  const dueDate = draft.dueDate === '' ? farmDateAdd(draft.issuedDate, terms) : draft.dueDate
  return {
    errors,
    lineErrors,
    payload: {
      customer_id: draft.customerId,
      lines,
      issued_at: farmInstant(draft.issuedDate),
      due_date: dueDate ?? draft.issuedDate,
      payment_terms_days: terms,
      invoice_no: null,
      status: 'draft',
      dispatch_note_no: draft.dispatchNote.trim() === '' ? null : draft.dispatchNote.trim(),
      notes: draft.notes.trim() === '' ? null : draft.notes.trim(),
    },
  }
}

export interface PaymentDraft {
  amountEgp: string
  method: PaymentDoc['method'] | ''
  date: string
  reference: string
}

export type PaymentFieldError = 'amount' | 'method' | 'date'

export function paymentBody(draft: PaymentDraft): {
  errors: Partial<Record<PaymentFieldError, string>>
  body: Record<string, unknown> | null
} {
  const errors: Partial<Record<PaymentFieldError, string>> = {}
  const amount = parseNumberField('money', draft.amountEgp)
  if (amount === null || amount <= 0) {
    errors.amount = COPY.sales.errAmount
  }
  if (draft.method === '') {
    errors.method = COPY.sales.pickMethod
  }
  if (isoDateParts(draft.date) === null) {
    errors.date = COPY.fields.errIncomplete
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  const reference = draft.reference.trim()
  return {
    errors,
    body: {
      amount_piastres: amount ?? 0,
      method: draft.method,
      occurred_at: farmInstant(draft.date),
      ...(reference === '' ? {} : { reference }),
    },
  }
}

export interface ReturnDraft {
  qty: string
  reason: string
}

/** `returnSchema` (`sales.ts:43`): a positive quantity and a reason the server re-checks. */
export function returnBody(draft: ReturnDraft): {
  errors: Partial<Record<'qty' | 'reason', string>>
  body: Record<string, unknown> | null
} {
  const errors: Partial<Record<'qty' | 'reason', string>> = {}
  const qty = parseNumberField('weight', draft.qty)
  if (qty === null || qty <= 0) {
    errors.qty = COPY.sales.errQty
  }
  const reason = draft.reason.trim()
  if (reason === '') {
    errors.reason = COPY.sales.returnReason
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  return { errors, body: { qty_milli: qty ?? 0, return_reason: reason } }
}

export interface CustomerDraft {
  name: string
  phone: string
  type: CustomerType | ''
  creditLimitEgp: string
  termsDays: string
}

export type CustomerFieldError = 'name' | 'type' | 'creditLimit' | 'terms'

export function customerBody(draft: CustomerDraft): {
  errors: Partial<Record<CustomerFieldError, string>>
  body: Record<string, unknown> | null
} {
  const errors: Partial<Record<CustomerFieldError, string>> = {}
  const name = draft.name.trim()
  if (name === '') {
    errors.name = COPY.sales.errCustomerName
  }
  if (draft.type === '') {
    errors.type = COPY.sales.errCustomerType
  }
  const limit = parseNumberField('money', draft.creditLimitEgp)
  if (limit === null || limit < 0) {
    errors.creditLimit = COPY.fields.errMoney
  }
  const terms = parseNumberField('count', draft.termsDays)
  if (terms === null || terms < 0 || terms > 365) {
    errors.terms = COPY.sales.errTerms
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  const phone = draft.phone.trim()
  return {
    errors,
    // `customerConfig.required` (`resources.ts:182`): every one of these must be present, and
    // nothing else may be — the generic CRUD route refuses an unknown field.
    body: {
      name,
      type: draft.type,
      phone: phone === '' ? null : phone,
      credit_limit_piastres: limit ?? 0,
      payment_terms_days: terms ?? 0,
      is_active: true,
    },
  }
}

/** §4.18: a repeated name is a warning the farmer can type past, never a blocked submit. */
export function duplicateName(customers: readonly CustomerRow[], name: string, excludeId: string | null = null): boolean {
  const needle = name.trim().toLowerCase()
  if (needle === '') {
    return false
  }
  return customers.some((customer) => customer.id !== excludeId && customer.name.trim().toLowerCase() === needle)
}

/**
 * A money field the server published, or null. `/sync/invoices` carries the raw document, so
 * most cached rows have none of these and the column shows «—» (Backend ask: publish the
 * derived totals on the sync payload).
 */
export function serverMoney(value: number | null | undefined): string | null {
  return typeof value === 'number' ? moneyEgp(value) : null
}

/** The non-authoritative line echo (§4.16) — the server's total is the one that counts. */
export function linePreview(qtyMilli: number | null, pricePiastres: number | null): string | null {
  if (qtyMilli === null || pricePiastres === null || qtyMilli <= 0 || pricePiastres < 0) {
    return null
  }
  return moneyPiastres(lineValuePiastres(qtyMilli, pricePiastres))
}
