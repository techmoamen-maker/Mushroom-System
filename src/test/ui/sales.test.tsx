import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { farmDateAdd, farmInstant, isoDateToday, moneyEgp } from '@/src/lib/format'
import { formatEgp } from '@/src/lib/money'
import { listRecords, upsertRecords, type MushroomDb } from '@/src/lib/data/db'
import { SalesScreen } from '@/src/screens/Sales'
import { InvoiceNewScreen } from '@/src/screens/InvoiceNew'
import { InvoiceDetailScreen } from '@/src/screens/InvoiceDetail'
import { CustomersScreen } from '@/src/screens/Customers'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
import { ToastHost } from '@/src/components/primitives/Toast'
import type { Runtime } from '@/src/hooks/runtime'
import type { InvoiceWithTotals } from '@/src/hooks/api'
import type { InvoiceRow, PaymentRow } from '@/src/lib/salesModel'
import {
  asDocs,
  Authenticated,
  cycleRow,
  customerRow,
  farmServer,
  greenhouseRow,
  invoiceRow,
  paymentRow,
  priceRow,
  requiredLabel,
  SALES_COLLECTIONS,
  transactionRow,
} from './farm'
import { errorResponse, installRuntime, jsonResponse, teardownRuntime, type MockCall, type MockServer } from './mock-server'
import { LEAD_USER, OWNER_USER, renderWithProviders, type FixtureUser } from './render'

/**
 * PLAN §9 F5 — the sales half. `invoice_no` is the server's to mint and the totals are the
 * server's to publish, so a cached list row shows «—» where `/sync/invoices` said nothing
 * (FE-5), and an offline draft only becomes a number when the outbox drains. Every guard is
 * asserted against the Arabic wording §4.16–4.18 fixed, not the server's own sentence.
 */

const SERVER_TIME = '2026-10-24T10:00:00.000Z'
/** A price list that is in force whatever day the suite runs on. */
const VALID_FROM = '2020-01-01'
const ISSUED = isoDateToday()
const CUSTOMER = customerRow()
/** The figures `GET /invoices/:id` publishes beside the document. */
const TOTALS = { total_piastres: 790_000, paid_piastres: 30_000, outstanding_piastres: 760_000 }

function remoteInvoice(overrides: Partial<InvoiceWithTotals> = {}): InvoiceWithTotals {
  return {
    ...invoiceRow(),
    ...TOTALS,
    lines: [
      { id: '71', line_no: 1, cycle_id: '41', grade: 'A', qty_milli: 10_000, unit_price_piastres: 55_000, line_total_piastres: 550_000, is_return: false },
      { id: '72', line_no: 2, cycle_id: '41', grade: 'B', qty_milli: 5_000, unit_price_piastres: 48_000, line_total_piastres: 240_000, is_return: false },
    ],
    ...overrides,
  }
}

async function seedSales(db: MushroomDb, invoices: readonly InvoiceRow[] = []): Promise<void> {
  await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
  await upsertRecords(db, 'cycles', asDocs(cycleRow()))
  await upsertRecords(db, 'customers', asDocs(CUSTOMER))
  await upsertRecords(db, 'price_list_items', asDocs(priceRow({ valid_from: VALID_FROM })))
  if (invoices.length > 0) {
    await upsertRecords(db, 'invoices', asDocs(...invoices))
  }
}

/**
 * The session and the mock login must agree on who is signed in: the screens gate a write on
 * the permissions the login answer carries, so a role test passes its user to both. `null`
 * renders the screen unsigned, which is how the cached-only detail case is reached.
 */
function renderSales(route: string, user: FixtureUser | null = OWNER_USER): void {
  const routes = (
    <Routes>
      <Route path="/sales" element={<SalesScreen />} />
      <Route path="/sales/new" element={<InvoiceNewScreen />} />
      <Route path="/sales/customers" element={<CustomersScreen />} />
      <Route path="/sales/invoices/:id" element={<InvoiceDetailScreen />} />
    </Routes>
  )
  renderWithProviders(
    <>
      {user === null ? routes : <Authenticated user={user}>{routes}</Authenticated>}
      <SyncBadge />
      <ToastHost />
    </>,
    route,
  )
}

/** The screen is permission-gated, so the session is taken first and the network lost after. */
async function loseConnection(server: MockServer, runtime: Runtime): Promise<void> {
  server.offline = true
  await waitFor(async () => {
    await runtime.refresh()
    expect(runtime.sync.get().reachable).toBe(false)
  })
}

/** Fill one line and the customer it belongs to: the shortest valid invoice the form takes. */
async function fillInvoice(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  // The selects are filled from the cache, which settles a tick after mount.
  await waitFor(() => expect(screen.getAllByRole('option', { name: new RegExp(CUSTOMER.name) })).toHaveLength(1))
  await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.sales.customer)), CUSTOMER.id)
  await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.sales.cycle)), cycleRow().id)
  await user.type(screen.getByLabelText(requiredLabel(COPY.inventory.qty)), '12.50')
}

function callTo(server: MockServer, path: string, method = 'POST'): MockCall | undefined {
  return server.calls.find((call) => call.method === method && call.path === path)
}

/** The all-chip carries the server-independent row count, so a name match starts with it. */
function allChip(): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${COPY.common.all}`) })
}

beforeEach(() => {
  teardownRuntime()
})

describe('invoice list (§4.15)', () => {
  it('shows the number the server minted, and «—» for a total it never published', async () => {
    const server = farmServer(SALES_COLLECTIONS)
    const { db } = installRuntime('sales-list', server, SALES_COLLECTIONS)
    // A cached row carries the raw document; only a flushed create ever adds the server totals.
    await seedSales(db, [invoiceRow(), invoiceRow({ id: '75', invoice_no: 'INV-2026-0143', status: 'paid', outstanding_piastres: 0 })])
    renderSales('/sales')

    // The list is the cache, and a live query settles a tick after mount.
    expect(await screen.findByText('INV-2026-0142')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: COPY.sales.title })).toBeInTheDocument()
    expect(await screen.findAllByText(CUSTOMER.name)).toHaveLength(2)
    expect(within(screen.getByRole('table')).getByText(COPY.invoiceStatus.paid)).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(0))).toBeInTheDocument()
    expect(screen.getByText('INV-2026-0142').closest('bdi[dir="ltr"]')).not.toBeNull()
    // The row the server never priced has no figure to show, so nothing is added up here.
    expect(screen.getAllByText(COPY.sales.notPublished)).toHaveLength(1)

    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3))
    expect(allChip()).toHaveTextContent('2')
    expect(screen.getByRole('button', { name: COPY.invoiceStatus.issued })).toBeInTheDocument()
  })

  it('filters to the statuses actually on the list', async () => {
    const server = farmServer(SALES_COLLECTIONS)
    const { db } = installRuntime('sales-filter', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow(), invoiceRow({ id: '75', invoice_no: 'INV-2026-0150', status: 'draft' })])
    renderSales('/sales')

    await screen.findByText('INV-2026-0142')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.invoiceStatus.draft }))
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(2))
    expect(screen.queryByText('INV-2026-0142')).toBeNull()
    expect(screen.getByText('INV-2026-0150')).toBeInTheDocument()

    await user.click(allChip())
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3))
  })

  it('keeps the cached rows offline, and hides the write the lead role cannot make', async () => {
    const server = farmServer(SALES_COLLECTIONS, LEAD_USER)
    const { db, runtime } = installRuntime('sales-lead', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow()])
    renderSales('/sales', LEAD_USER)

    expect(await screen.findByText('INV-2026-0142')).toBeInTheDocument()
    // A lead holds `sales.read` and none of `sales.create`, `sales.return`, `payments.create`.
    expect(screen.queryByRole('button', { name: COPY.sales.new })).toBeNull()
    expect(screen.getByRole('button', { name: COPY.sales.customers })).toBeInTheDocument()

    await loseConnection(server, runtime)
    expect(screen.getByText(COPY.sales.offline)).toBeInTheDocument()
    expect(screen.getByText(COPY.common.offlineCached)).toBeInTheDocument()
  })
})

describe('new invoice (§4.16)', () => {
  it('prefills the customer’s own price, posts the draft, and reads back the minted number', async () => {
    const minted = remoteInvoice({ id: '900', invoice_no: 'INV-2026-0200' })
    const server = farmServer(SALES_COLLECTIONS)
      .on('POST', '/api/invoices', () => jsonResponse({ data: minted, server_time: SERVER_TIME }, 201))
      .on('GET', '/api/invoices/900', () => jsonResponse({ data: minted, server_time: SERVER_TIME }))
    const { db } = installRuntime('sales-create', server, SALES_COLLECTIONS)
    await seedSales(db)
    renderSales('/sales/new')

    const user = userEvent.setup()
    await fillInvoice(user)
    // One tap from the price list, still the farmer's to edit (§6.1).
    expect(screen.getByLabelText(COPY.sales.price)).toHaveValue('550.00')
    // The device echo says what it is; the official total is not claimed here.
    expect(await screen.findByText(new RegExp(COPY.sales.preview))).toBeInTheDocument()
    expect(screen.getByText('6,875.00')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: COPY.sales.submit }))
    // The number the server minted arrives in the success toast, isolated in its own LTR run.
    const announced = await screen.findByText('INV-2026-0200')
    expect(announced.closest('bdi[dir="ltr"]')).not.toBeNull()
    // «تم» is two letters and the plan's own wording, so it is matched as the toast's run, not a substring.
    expect(screen.getByText(COPY.sales.saved)).toBeInTheDocument()
    expect(callTo(server, '/api/invoices')?.body).toMatchObject({
      customer_id: CUSTOMER.id,
      lines: [{ cycle_id: cycleRow().id, grade: 'A', qty_milli: 12_500, unit_price_piastres: 55_000 }],
      issued_at: farmInstant(ISSUED),
      due_date: farmDateAdd(ISSUED, CUSTOMER.payment_terms_days),
      payment_terms_days: CUSTOMER.payment_terms_days,
    })
    expect(await db.outbox.count()).toBe(0)
    // Landed on the detail, which shows the server's own totals for the new document.
    expect(await screen.findByRole('heading', { level: 1, name: COPY.sales.invoice })).toBeInTheDocument()
    // Every place the minted number now stands is an LTR run of its own.
    for (const node of screen.getAllByText('INV-2026-0200')) {
      expect(node.closest('bdi[dir="ltr"]')).not.toBeNull()
    }
    // The server's own total for the new document, once the detail has read it back.
    expect(await screen.findByText(moneyEgp(TOTALS.total_piastres))).toBeInTheDocument()
  })

  it('shows the credit guard §4.16 names and leaves nothing queued', async () => {
    const server = farmServer(SALES_COLLECTIONS).on('POST', '/api/invoices', () =>
      errorResponse('CREDIT_LIMIT_EXCEEDED', 'حد الائتمان للعميل اتعدى', 409),
    )
    const { db } = installRuntime('sales-credit', server, SALES_COLLECTIONS)
    await seedSales(db)
    renderSales('/sales/new')

    const user = userEvent.setup()
    await fillInvoice(user)
    await user.click(screen.getByRole('button', { name: COPY.sales.submit }))

    const refusal = await screen.findByText(new RegExp(COPY.sales.creditBlock))
    expect(refusal).toHaveTextContent('corr-test')
    // The plan fixed this wording, so the server's own sentence is not what the farmer reads.
    expect(screen.queryByText('حد الائتمان للعميل اتعدى')).toBeNull()
    expect(server.countFor('POST', '/api/invoices')).toBe(1)
    expect(await db.outbox.count()).toBe(0)
    expect(await listRecords(db, 'invoices')).toHaveLength(0)
    // A refused form is not a dead one: the draft is still on screen and posts again.
    expect(screen.getByRole('heading', { level: 1, name: COPY.sales.new })).toBeInTheDocument()
    expect(screen.getByLabelText(requiredLabel(COPY.inventory.qty))).toHaveValue('12.50')
    await user.click(screen.getByRole('button', { name: COPY.sales.submit }))
    expect(server.countFor('POST', '/api/invoices')).toBe(2)
  })

  it('queues an offline draft, marks it pending, and the number appears when the outbox drains', async () => {
    const minted = remoteInvoice({ id: '900', invoice_no: 'INV-2026-0200' })
    const pulled: InvoiceRow[] = []
    const server = farmServer(SALES_COLLECTIONS).on('POST', '/api/invoices', () => {
      pulled.push({ ...invoiceRow({ id: '900', invoice_no: 'INV-2026-0200' }), ...TOTALS })
      return jsonResponse({ data: minted, server_time: SERVER_TIME }, 201)
    })
    // The delta pull brings the same invoice back again, under the id the server minted.
    server.on('GET', '/api/sync/invoices', () => jsonResponse({ data: pulled, next_cursor: null, server_time: SERVER_TIME }))
    const { db, runtime } = installRuntime('sales-queue', server, SALES_COLLECTIONS)
    await seedSales(db)
    renderSales('/sales/new')

    const user = userEvent.setup()
    await fillInvoice(user)
    await loseConnection(server, runtime)
    await user.click(screen.getByRole('button', { name: COPY.sales.submit }))

    expect(await screen.findByRole('heading', { level: 1, name: COPY.sales.title })).toBeInTheDocument()
    expect(screen.getByText(COPY.sales.queued)).toBeInTheDocument()
    // Nothing went out; the row is on the device, and the list says so twice over.
    expect(server.countFor('POST', '/api/invoices')).toBe(0)
    expect(await db.outbox.count()).toBe(1)
    // The list is the live cache read, which settles a tick after the navigation.
    expect(await screen.findByText(COPY.states.offlineQueued)).toBeInTheDocument()
    expect(screen.getAllByText(COPY.sync.pendingCount).length).toBeGreaterThan(0)
    // A queued draft has no number, so no column of it may claim one.
    expect(screen.queryByText('INV-2026-0200')).toBeNull()

    server.offline = false
    // Submitting while the network was down spent the row's first attempt, so it is due only
    // after the 1 s base backoff — the flush order is the plan's, not the test's to skip.
    await new Promise((resolve) => setTimeout(resolve, 1_100))
    await runtime.pump()

    // The flush wrote the server answer into the cache: the number is there before any pull.
    const numbered = await screen.findByText('INV-2026-0200')
    expect(numbered.closest('bdi[dir="ltr"]')).not.toBeNull()
    expect(await db.outbox.count()).toBe(0)
    expect(screen.queryByText(COPY.states.offlineQueued)).toBeNull()
    expect(screen.queryByText(COPY.sync.pendingCount)).toBeNull()
    // The cached twin is still on the device; the list collapses it to the server's row.
    await waitFor(() => expect(screen.getAllByText('INV-2026-0200')).toHaveLength(1))
    expect(await listRecords(db, 'invoices')).toHaveLength(2)
  })
})

describe('invoice detail (§4.17)', () => {
  it('shows the server’s totals and line totals, and never adds the cached lines up', async () => {
    const server = farmServer(SALES_COLLECTIONS).on('GET', '/api/invoices/70', () =>
      jsonResponse({ data: remoteInvoice(), server_time: SERVER_TIME }),
    )
    const { db } = installRuntime('sales-detail', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow()])
    await upsertRecords(
      db,
      'transactions',
      asDocs(
        transactionRow(),
        transactionRow({ id: '74', grade: 'B', qty_milli: 5_000, unit_price_piastres: 48_000 }),
        // A third cached row the server's answer does not carry: a client sum would show it.
        transactionRow({ id: '73', qty_milli: 1_000, unit_price_piastres: 1_000_000 }),
      ),
    )
    renderSales('/sales/invoices/70')

    expect(await screen.findByText('INV-2026-0142')).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(TOTALS.total_piastres))).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(TOTALS.paid_piastres))).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(TOTALS.outstanding_piastres))).toBeInTheDocument()
    // Only the two lines the server published, each with the server's own line total.
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3))
    expect(screen.getByText('10.00 كجم')).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(550_000))).toBeInTheDocument()
    // The batch name is the cached cycle's own field, so the local read has to land too.
    await waitFor(() => expect(screen.getAllByText(cycleRow().batch_id ?? '')).toHaveLength(2))
    expect(screen.queryByText(moneyEgp(1_000_000))).toBeNull()
    expect(screen.queryByText(moneyEgp(1_790_000))).toBeNull()
  })

  it('falls back to the cached document and says where its numbers came from', async () => {
    const server = farmServer(SALES_COLLECTIONS)
    const { db, runtime } = installRuntime('sales-detail-cached', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow()])
    await upsertRecords(db, 'transactions', asDocs(transactionRow()))
    // No session here: the fetch never gets to run, so the cache is all the screen has.
    server.offline = true
    runtime.setToken('test-token')
    await waitFor(() => expect(runtime.sync.get().reachable).toBe(false))
    renderSales('/sales/invoices/70', null)

    expect(await screen.findByText('INV-2026-0142')).toBeInTheDocument()
    expect(screen.getByText(COPY.invoiceStatus.issued)).toBeInTheDocument()
    // A unit price is stored on the line document, so it is the server's figure to show.
    expect(screen.getByText('550.00 EGP')).toBeInTheDocument()
    // A total the sync payload never carried is not computed on the device (FE-5).
    expect(screen.queryByText(moneyEgp(550_000))).toBeNull()
    expect(screen.getAllByText(COPY.common.notAvailable).length).toBeGreaterThan(3)
    expect(screen.getAllByText(COPY.sales.offline).length).toBeGreaterThan(0)
  })

  it('presets the outstanding figure, refuses a payment with no method, and records what the server took', async () => {
    const pulled: PaymentRow[] = []
    // The detail is re-read after the payment, so the served document moves with what was paid.
    let served = remoteInvoice()
    const server = farmServer(SALES_COLLECTIONS)
      .on('GET', '/api/invoices/70', () => jsonResponse({ data: served, server_time: SERVER_TIME }))
      .on('POST', '/api/invoices/70/payments', (call) => {
        const body = call.body as Record<string, unknown>
        const payment = { ...paymentRow({ id: '95' }), ...body } as PaymentRow
        pulled.push(payment)
        served = remoteInvoice({ paid_piastres: 790_000, outstanding_piastres: 0 })
        return jsonResponse({ data: { ...payment, invoice: served } }, 201)
      })
    server.on('GET', '/api/sync/payments', () => jsonResponse({ data: pulled, next_cursor: null, server_time: SERVER_TIME }))
    const { runtime, db } = installRuntime('sales-payment', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow()])
    renderSales('/sales/invoices/70')

    const user = userEvent.setup()
    await screen.findByText('INV-2026-0142')
    // The payment card is permission- and server-document-gated, so it appears with the fetch.
    await screen.findByLabelText(requiredLabel(COPY.sales.amount))
    // Let the sign-in's own full pull finish first. A `refresh({ collection })` issued while a pull is
    // running is dropped, not queued (`src/hooks/runtime.ts:280-282`, pinned red by
    // `src/test/client/refresh-race.test.ts`), so paying inside that window hides the payment row and
    // this test would be measuring that defect instead of the payment screen.
    await waitFor(() => {
      expect(runtime.sync.get().lastSyncAt).not.toBeNull()
    })
    // The one-tap preset is the server's outstanding figure, in a field the farmer can change.
    await user.click(screen.getByRole('button', { name: new RegExp(`^${COPY.sales.due}`) }))
    expect(screen.getByLabelText(requiredLabel(COPY.sales.amount))).toHaveValue(`${formatEgp(TOTALS.outstanding_piastres)}`)

    await user.click(screen.getByRole('button', { name: COPY.sales.addPayment }))
    expect(await screen.findByText(COPY.sales.pickMethod)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/invoices/70/payments')).toBe(0)

    await user.click(screen.getByRole('button', { name: COPY.paymentMethods.cash }))
    await user.click(screen.getByRole('button', { name: COPY.sales.addPayment }))

    expect(callTo(server, '/api/invoices/70/payments')?.body).toMatchObject({
      amount_piastres: 760_000,
      method: 'cash',
      occurred_at: farmInstant(ISSUED),
    })
    expect(await screen.findByText(COPY.sales.paymentDone)).toBeInTheDocument()
    expect(screen.getByLabelText(requiredLabel(COPY.sales.amount))).toHaveValue('')
    // The row on screen came from the pull, not from a local write; a payment is not a document.
    expect(await screen.findByText(moneyEgp(760_000))).toBeInTheDocument()
    // The re-read document is the server's own, so the outstanding figure moved on its own.
    expect(screen.getByText(moneyEgp(0))).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)
  })

  it('names the overpayment guard and keeps the amount the farmer typed', async () => {
    const server = farmServer(SALES_COLLECTIONS)
      .on('GET', '/api/invoices/70', () => jsonResponse({ data: remoteInvoice(), server_time: SERVER_TIME }))
      .on('POST', '/api/invoices/70/payments', () => errorResponse('OVERPAYMENT', 'المبلغ المدفوع أكبر من المتبقي', 409))
    const { db } = installRuntime('sales-overpay', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow()])
    renderSales('/sales/invoices/70')

    const user = userEvent.setup()
    await user.type(await screen.findByLabelText(requiredLabel(COPY.sales.amount)), '9000')
    await user.click(screen.getByRole('button', { name: COPY.paymentMethods.cash }))
    await user.click(screen.getByRole('button', { name: COPY.sales.addPayment }))

    const refusal = await screen.findByText(new RegExp(COPY.sales.overpayment))
    expect(refusal).toHaveTextContent('corr-test')
    expect(screen.queryByText('المبلغ المدفوع أكبر من المتبقي')).toBeNull()
    expect(screen.getByLabelText(requiredLabel(COPY.sales.amount))).toHaveValue('9000')
    expect(await db.outbox.count()).toBe(0)
  })

  it('refuses a return with no reason, then posts it and names the ceiling the server hit', async () => {
    const server = farmServer(SALES_COLLECTIONS)
      .on('GET', '/api/invoices/70', () => jsonResponse({ data: remoteInvoice(), server_time: SERVER_TIME }))
      .on('POST', '/api/transactions/71/return', () => errorResponse('RETURN_EXCEEDS_SOLD', 'المرتجع أكبر من الكمية المبيعة', 409))
    const { db } = installRuntime('sales-return', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow()])
    renderSales('/sales/invoices/70')

    const user = userEvent.setup()
    await (await screen.findAllByRole('button', { name: COPY.sales.returnQty }))[0]?.click()
    await user.click(screen.getByRole('button', { name: COPY.sales.ret }))
    // The reason label says the same words as its own error, so the error is read by its id and
    // the field is proven to point at it.
    const qtyField = screen.getByLabelText(requiredLabel(COPY.sales.returnQty))
    const reasonField = screen.getByLabelText(requiredLabel(COPY.sales.returnReason))
    expect(qtyField).toHaveAttribute('aria-describedby', 'return-qty-error')
    expect(document.getElementById('return-qty-error')?.textContent).toBe(COPY.sales.errQty)
    expect(reasonField).toHaveAttribute('aria-describedby', 'return-reason-error')
    expect(document.getElementById('return-reason-error')?.textContent).toBe(COPY.sales.returnReason)
    expect(server.countFor('POST', '/api/transactions/71/return')).toBe(0)

    await user.type(screen.getByLabelText(requiredLabel(COPY.sales.returnQty)), '2')
    await user.type(screen.getByLabelText(requiredLabel(COPY.sales.returnReason)), 'تعفن')
    await user.click(screen.getByRole('button', { name: COPY.sales.ret }))

    expect(callTo(server, '/api/transactions/71/return')?.body).toMatchObject({ qty_milli: 2_000, return_reason: 'تعفن' })
    const refusal = await screen.findByText(new RegExp(COPY.sales.returnExceeds))
    expect(refusal).toHaveTextContent('corr-test')
    expect(screen.queryByText('المرتجع أكبر من الكمية المبيعة')).toBeNull()
    expect(await db.outbox.count()).toBe(0)
  })

  it('voids behind a confirmation, carrying the revision the server asked for', async () => {
    const server = farmServer(SALES_COLLECTIONS)
      .on('GET', '/api/invoices/70', () => jsonResponse({ data: remoteInvoice(), server_time: SERVER_TIME }))
      .on('DELETE', '/api/invoices/70', () => new Response(null, { status: 204 }))
    const { db } = installRuntime('sales-void', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow()])
    renderSales('/sales/invoices/70')

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: COPY.sales.voidInvoice }))
    expect(screen.queryByText(COPY.sales.voidDone)).toBeNull()
    await user.click(screen.getByRole('button', { name: COPY.common.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(server.countFor('DELETE', '/api/invoices/70')).toBe(0)
    expect(await listRecords(db, 'invoices')).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: COPY.sales.voidInvoice }))
    const dialog = screen.getByRole('dialog', { name: COPY.sales.voidInvoice })
    await user.click(within(dialog).getByRole('button', { name: COPY.common.confirm }))

    expect(callTo(server, '/api/invoices/70', 'DELETE')?.headers['if-match']).toBe('"1"')
    expect(await screen.findByText(COPY.sales.voidDone)).toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 1, name: COPY.sales.title })).toBeInTheDocument()
  })

  it('offers no server action for a draft the server has never seen', async () => {
    const server = farmServer(SALES_COLLECTIONS)
    const { db } = installRuntime('sales-void-local', server, SALES_COLLECTIONS)
    await seedSales(db, [invoiceRow({ id: 'local-7', invoice_no: null, status: 'draft' })])
    renderSales('/sales/invoices/local-7')

    // The device copy is all this draft has: no number, and the server's action endpoints stay
    // out of reach because there is no server document for them to act on.
    expect(await screen.findByText(COPY.invoiceStatus.draft)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: COPY.sales.voidInvoice })).toBeNull()
    expect(screen.queryAllByRole('button', { name: COPY.sales.returnQty })).toHaveLength(0)
    expect(screen.queryByLabelText(requiredLabel(COPY.sales.amount))).toBeNull()
    expect(screen.getAllByText(COPY.common.notAvailable).length).toBeGreaterThan(0)
    expect(server.countFor('DELETE', '/api/invoices/local-7')).toBe(0)
  })
})

describe('customers (§4.18)', () => {
  it('lists the customers with the limit published and the balance the server never publishes', async () => {
    const server = farmServer(SALES_COLLECTIONS)
    const { db } = installRuntime('customers-list', server, SALES_COLLECTIONS)
    await upsertRecords(
      db,
      'customers',
      asDocs(
        customerRow(),
        customerRow({ id: '62', name: 'سوبر ماركت الهرم', type: 'supermarket', phone: null, credit_limit_piastres: 250_000, is_active: false }),
      ),
    )
    renderSales('/sales/customers')

    expect(await screen.findByText(CUSTOMER.name)).toBeInTheDocument()
    expect(screen.getByText('سوبر ماركت الهرم')).toBeInTheDocument()
    expect(screen.getByText(COPY.sales.inactive)).toBeInTheDocument()
    expect(screen.getByText(COPY.customerTypes.supermarket)).toBeInTheDocument()
    // A phone is a Latin run even though the digits are Arabic-friendly.
    expect(screen.getByText('01000000001').closest('bdi[dir="ltr"]')).not.toBeNull()
    expect(screen.getByText(moneyEgp(CUSTOMER.credit_limit_piastres))).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(250_000))).toBeInTheDocument()
    // `customerConfig` publishes no balance at all, so nothing is summed on the device: two
    // balances are now «not published» and the one customer with no phone is the only «—».
    expect(screen.getAllByText(COPY.sales.notPublished)).toHaveLength(2)
    expect(screen.getAllByText(COPY.common.notAvailable)).toHaveLength(1)
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3))
  })

  it('warns on a repeated name, then queues a new customer offline and marks it pending', async () => {
    const server = farmServer(SALES_COLLECTIONS)
    const { db, runtime } = installRuntime('customers-queue', server, SALES_COLLECTIONS)
    await upsertRecords(db, 'customers', asDocs(CUSTOMER))
    renderSales('/sales/customers')

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: COPY.sales.newCustomer }))
    const name = screen.getByLabelText(requiredLabel(COPY.sales.customerName))
    await user.type(name, CUSTOMER.name)
    // A warning the farmer can type past, not a blocked submit (§4.18).
    expect(await screen.findByText(COPY.sales.dupName)).toBeInTheDocument()
    await user.clear(name)
    await user.type(name, `${CUSTOMER.name} — فرع`)
    expect(screen.queryByText(COPY.sales.dupName)).toBeNull()

    await loseConnection(server, runtime)
    await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.sales.customerType)), 'restaurant')
    await user.type(screen.getByLabelText(requiredLabel(COPY.sales.creditLimit)), '1000')
    await user.type(screen.getByLabelText(requiredLabel(COPY.sales.paymentTerms)), '7')
    await user.click(screen.getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.sales.customerQueued)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/customers')).toBe(0)
    expect(await db.outbox.count()).toBe(1)
    expect(screen.getByText(`${CUSTOMER.name} — فرع`)).toBeInTheDocument()
    expect(screen.getAllByText(COPY.sync.pendingCount).length).toBeGreaterThan(0)
    // The new row is as unpriced as the server left it: a limit, and no balance.
    expect(screen.getByText(moneyEgp(100_000))).toBeInTheDocument()
  })

  it('hides the new-customer action from a role that reads master data but may not write it', async () => {
    const server = farmServer(SALES_COLLECTIONS, LEAD_USER)
    const { db } = installRuntime('customers-lead', server, SALES_COLLECTIONS)
    await upsertRecords(db, 'customers', asDocs(customerRow()))
    renderSales('/sales/customers', LEAD_USER)

    expect(await screen.findByText(CUSTOMER.name)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: COPY.sales.newCustomer })).toBeNull()
    // Reading is not the question: the list itself is untouched by the gate.
    expect(screen.getByRole('button', { name: COPY.sales.invoices })).toBeInTheDocument()
  })
})
