import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatEgp } from '@/src/lib/money'
import { formatDate, isoDateToday, moneyEgp, qtyWithUnit } from '@/src/lib/format'
import type { CycleRow } from '@/src/lib/chambers'
import {
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_TONE,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  customerOf,
  invoiceLineViews,
  isLocalId,
  linesOf,
  paymentBody,
  paymentsOf,
  returnBody,
  serverMoney,
  type CustomerRow,
  type InvoiceLineRow,
  type InvoiceLineView,
  type InvoiceRow,
  type PaymentDraft,
  type PaymentFieldError,
  type PaymentRow,
} from '@/src/lib/salesModel'
import { fetchInvoice, postInvoicePayment, postTransactionReturn, voidInvoice } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useCollection, usePendingDocIds } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { useAction } from '@/src/hooks/useWrites'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, Chip, ScreenTitle, SectionTitle } from '@/src/components/primitives/Surface'

/**
 * `/sales/invoices/:id` — PLAN §4.17. Totals are the fields `GET /invoices/:id` publishes
 * (`invoiceReadConfig.derivedExtra`), never a client sum, and a line's `line_total_piastres` is
 * the server's too. Offline, or while the row is still a queued draft, the cached document is
 * rendered instead and the screen says where its numbers came from.
 *
 * §4.17 also names a draft *edit*. `POST /invoices` never leaves a draft behind — it issues the
 * invoice in one step — and `PATCH /invoices/:id` accepts only a draft, so there is nothing on
 * the server to edit. Void is the action that exists and is wired; the edit is a Backend ask
 * (let a client create a draft), not a fake form.
 */

interface ReturnSheet {
  lineId: string
  qty: string
  reason: string
}

export function InvoiceDetailScreen(): React.JSX.Element {
  const params = useParams<{ id: string }>()
  const id = params['id'] ?? ''
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const action = useAction()
  const navigate = useNavigate()

  const remote = useApiResource((api) => fetchInvoice(api, id), [id], { enabled: id !== '' })
  const cachedInvoices = useCollection<InvoiceRow>('invoices')
  const cachedLines = useCollection<InvoiceLineRow>('transactions')
  const payments = useCollection<PaymentRow>('payments')
  const customers = useCollection<CustomerRow>('customers')
  const cycles = useCollection<CycleRow>('cycles')
  const pendingInvoice = usePendingDocIds('invoices')

  const cached = cachedInvoices.rows.find((row) => row.id === id) ?? null
  const invoice = remote.data ?? cached
  const lines = invoiceLineViews(remote.data === null ? null : remote.data.lines, linesOf(cachedLines.rows, id))
  const rowPayments = paymentsOf(payments.rows, id)
  const customer = invoice === null ? null : customerOf(customers.rows, invoice.customer_id)
  const outstanding = invoice?.outstanding_piastres ?? null
  /** A queued draft has no server document yet: `POST /invoices/:id/…` and `DELETE` would 404. */
  const onServer = !isLocalId(id)
  const canPay = session.canAny(['payments.create']) && onServer
  const canReturn = session.canAny(['sales.return']) && onServer
  const canVoid = session.canAny(['sales.create']) && invoice !== null && onServer

  const cycleNames = useMemo(
    () => new Map(cycles.rows.map((cycle) => [cycle.id, cycle.batch_id ?? cycle.cycle_number])),
    [cycles.rows],
  )

  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentDraft['method']>('')
  const [payDate, setPayDate] = useState(isoDateToday)
  const [reference, setReference] = useState('')
  const [payErrors, setPayErrors] = useState<Partial<Record<PaymentFieldError, string>>>({})
  const [sheet, setSheet] = useState<ReturnSheet | null>(null)
  const [returnErrors, setReturnErrors] = useState<Partial<Record<'qty' | 'reason', string>>>({})
  const [confirmVoid, setConfirmVoid] = useState(false)

  const addPayment = async (): Promise<void> => {
    const draft = paymentBody({ amountEgp: amount, method, date: payDate, reference })
    setPayErrors(draft.errors)
    if (draft.body === null) {
      return
    }
    const paid = await action.run((api) => postInvoicePayment(api, id, draft.body), {
      needsConnection: COPY.states.offlineBanner,
      collection: 'payments',
      guards: { OVERPAYMENT: COPY.sales.overpayment },
    })
    if (paid === null) {
      return
    }
    runtime.toast('success', COPY.sales.paymentDone)
    setAmount('')
    setReference('')
    remote.reload()
  }

  const addReturn = async (): Promise<void> => {
    if (sheet === null) {
      return
    }
    const built = returnBody({ qty: sheet.qty, reason: sheet.reason })
    setReturnErrors(built.errors)
    if (built.body === null) {
      return
    }
    const logged = await action.run((api) => postTransactionReturn(api, sheet.lineId, built.body), {
      needsConnection: COPY.states.offlineBanner,
      collection: 'transactions',
      guards: { RETURN_EXCEEDS_SOLD: COPY.sales.returnExceeds },
    })
    if (logged === null) {
      return
    }
    runtime.toast('success', COPY.sales.returnDone)
    setSheet(null)
    setReturnErrors({})
    remote.reload()
  }

  const doVoid = async (): Promise<void> => {
    if (invoice === null) {
      return
    }
    const voided = await action.run((api) => voidInvoice(api, id, invoice.rev), {
      needsConnection: COPY.states.offlineBanner,
      collection: 'invoices',
    })
    setConfirmVoid(false)
    if (voided === null) {
      return
    }
    runtime.toast('success', COPY.sales.voidDone)
    navigate('/sales')
  }

  if (invoice === null) {
    // The local read resolves a tick after mount, so a fast server error must not flash an
    // error screen for a document the device is still holding.
    if (remote.status === 'loading' || cachedInvoices.loading) {
      return (
        <div className="flex flex-col gap-4" role="status" aria-live="polite">
          <ScreenTitle>{COPY.sales.invoice}</ScreenTitle>
          <p className="text-sm text-ink-2">{COPY.common.loading}</p>
        </div>
      )
    }
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.sales.invoice}</ScreenTitle>
        {remote.error === null ? (
          <EmptyState
            title={COPY.sales.notFound}
            action={
              <Link to="/sales">
                <Button variant="secondary">{COPY.sales.invoices}</Button>
              </Link>
            }
          />
        ) : (
          <ErrorState error={remote.error} onRetry={remote.reload} />
        )}
      </div>
    )
  }

  const columns: Column<InvoiceLineView>[] = [
    {
      key: 'cycle',
      header: COPY.sales.cycle,
      cell: (line) => <span>{cycleNames.get(line.cycle_id) ?? COPY.common.notAvailable}</span>,
    },
    {
      key: 'grade',
      header: COPY.sales.grade,
      cell: (line) => <span>{`${COPY.grades[line.grade]}${line.is_return ? ` — ${COPY.sales.ret}` : ''}`}</span>,
    },
    {
      key: 'qty',
      header: COPY.inventory.qty,
      align: 'end',
      cell: (line) => <Bdi className="tabular-nums">{qtyWithUnit(line.qty_milli, 'kg')}</Bdi>,
    },
    {
      key: 'price',
      header: COPY.sales.price,
      align: 'end',
      cell: (line) => <Bdi className="tabular-nums">{moneyEgp(line.unit_price_piastres)}</Bdi>,
    },
    {
      key: 'total',
      header: COPY.sales.lineTotal,
      align: 'end',
      cell: (line) =>
        line.line_total_piastres === null ? (
          <span className="text-ink-3">{COPY.common.notAvailable}</span>
        ) : (
          <Bdi className="font-semibold tabular-nums">{moneyEgp(line.line_total_piastres)}</Bdi>
        ),
    },
    {
      key: 'return',
      header: COPY.sales.ret,
      cell: (line) =>
        canReturn && !line.is_return && invoice.status !== 'void' ? (
          <Button
            variant="ghost"
            onClick={() => {
              setSheet({ lineId: line.id, qty: '', reason: '' })
              setReturnErrors({})
            }}
          >
            {COPY.sales.returnQty}
          </Button>
        ) : (
          <span className="text-xs text-ink-3">{COPY.common.notAvailable}</span>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={snapshot.reachable ? null : COPY.sales.offline}>{COPY.sales.invoice}</ScreenTitle>

      <Card as="section" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Bdi className="text-lg font-bold">{invoice.invoice_no ?? COPY.common.notAvailable}</Bdi>
          <Chip tone={INVOICE_STATUS_TONE[invoice.status]}>{INVOICE_STATUS_LABELS[invoice.status]}</Chip>
        </div>
        <p className="text-sm text-ink-2">{`${COPY.sales.customer}: ${customer?.name ?? COPY.common.notAvailable}`}</p>
        <p className="text-sm text-ink-2">
          {`${COPY.sales.date}: `}
          <Bdi className="tabular-nums">{formatDate(invoice.issued_at)}</Bdi>
        </p>
        <p className="text-sm text-ink-2">
          {`${COPY.sales.dueDate}: `}
          <Bdi className="tabular-nums">{formatDate(invoice.due_date)}</Bdi>
        </p>
        {invoice.dispatch_note_no === null ? null : (
          <p className="text-sm text-ink-2">
            {`${COPY.sales.dispatchNote}: `}
            <Bdi>{invoice.dispatch_note_no}</Bdi>
          </p>
        )}
        {invoice.notes === null ? null : <p className="text-sm text-ink-2">{invoice.notes}</p>}
        {pendingInvoice.has(id) ? <Chip tone="warning">{COPY.states.offlineQueued}</Chip> : null}
        {remote.data === null && invoice.invoice_no !== null ? (
          <p className="text-xs text-ink-3">{COPY.sales.offline}</p>
        ) : null}
      </Card>

      <div className="grid grid-cols-2 gap-2">
        <Total label={COPY.sales.total} value={serverMoney(invoice.total_piastres)} />
        <Total label={COPY.sales.paid} value={serverMoney(invoice.paid_piastres)} />
        <Total label={COPY.sales.due} value={serverMoney(outstanding)} />
        <div className="flex flex-col items-start justify-center gap-1 rounded-[var(--radius-card)] border border-line bg-surface-2 p-3">
          {canVoid ? (
            <Button variant="danger" onClick={() => setConfirmVoid(true)}>
              {COPY.sales.voidInvoice}
            </Button>
          ) : (
            <span className="text-xs text-ink-3">{COPY.common.notAvailable}</span>
          )}
        </div>
      </div>

      <DataTable
        caption={COPY.sales.lines}
        columns={columns}
        rows={lines}
        rowKey={(line) => line.id}
        loading={remote.status === 'loading' && lines.length === 0}
        offline={!snapshot.reachable}
        onRetry={remote.reload}
        empty={<EmptyState title={COPY.sales.linesEmpty} />}
      />

      {sheet === null ? null : (
        <Card as="section" className="flex flex-col gap-3">
          <SectionTitle id="invoice-return">{COPY.sales.ret}</SectionTitle>
          <NumberField
            id="return-qty"
            mode="weight"
            label={COPY.sales.returnQty}
            unit={COPY.common.kg}
            required
            value={sheet.qty}
            error={returnErrors.qty ?? null}
            onValueChange={(value) => {
              setSheet((current) => (current === null ? current : { ...current, qty: value }))
            }}
          />
          <TextField
            id="return-reason"
            label={COPY.sales.returnReason}
            required
            value={sheet.reason}
            error={returnErrors.reason ?? null}
            onValueChange={(value) => {
              setSheet((current) => (current === null ? current : { ...current, reason: value }))
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" loading={action.busy} onClick={() => void addReturn()}>
              {COPY.sales.ret}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setSheet(null)
                setReturnErrors({})
              }}
            >
              {COPY.common.cancel}
            </Button>
          </div>
        </Card>
      )}

      <div className="flex flex-col gap-2">
        <SectionTitle id="invoice-payments">{COPY.sales.payments}</SectionTitle>
        {rowPayments.length === 0 ? (
          <EmptyState title={COPY.sales.paymentsEmpty} />
        ) : (
          <ul className="flex flex-col gap-2">
            {rowPayments.map((payment) => (
              <li
                key={payment.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-line bg-surface-2 p-3"
              >
                <Bdi className="font-semibold tabular-nums">{moneyEgp(payment.amount_piastres)}</Bdi>
                <span className="text-sm text-ink-2">{PAYMENT_METHOD_LABELS[payment.method]}</span>
                <Bdi className="text-xs tabular-nums text-ink-3">{formatDate(payment.occurred_at)}</Bdi>
                {payment.reference === null ? null : <Bdi className="text-xs text-ink-3">{payment.reference}</Bdi>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {canPay && invoice.status !== 'void' ? (
        <Card as="section" className="flex flex-col gap-3">
          <SectionTitle id="invoice-new-payment">{COPY.sales.addPayment}</SectionTitle>

          <NumberField
            id="payment-amount"
            mode="money"
            label={COPY.sales.amount}
            unit={COPY.common.egp}
            required
            value={amount}
            error={payErrors.amount ?? null}
            onValueChange={setAmount}
          />

          {outstanding === null ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                setAmount(formatEgp(outstanding))
              }}
            >
              {`${COPY.sales.due} `}
              <Bdi className="tabular-nums">{formatEgp(outstanding)}</Bdi>
            </Button>
          )}

          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.sales.method}>
            {PAYMENT_METHODS.map((option) => (
              <Button
                key={option}
                variant={method === option ? 'primary' : 'secondary'}
                aria-pressed={method === option}
                onClick={() => {
                  setMethod(option)
                }}
              >
                {PAYMENT_METHOD_LABELS[option]}
              </Button>
            ))}
          </div>
          {payErrors.method === undefined ? null : (
            <p role="alert" aria-live="assertive" className="text-sm font-semibold text-danger-strong">
              {payErrors.method}
            </p>
          )}

          <DatePicker
            id="payment-date"
            label={COPY.sales.date}
            value={payDate}
            required
            error={payErrors.date ?? null}
            onValueChange={setPayDate}
          />

          <TextField
            id="payment-reference"
            label={COPY.sales.reference}
            placeholder={COPY.common.optional}
            value={reference}
            onValueChange={setReference}
          />

          <Button variant="primary" block loading={action.busy} onClick={() => void addPayment()}>
            {COPY.sales.addPayment}
          </Button>
        </Card>
      ) : null}

      <Link to="/sales" className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-gold-400">
        {COPY.sales.invoices}
      </Link>

      <ConfirmDialog
        open={confirmVoid}
        title={COPY.sales.voidInvoice}
        body={
          <>
            {COPY.sales.voidBody} <Bdi>{invoice?.invoice_no ?? COPY.common.notAvailable}</Bdi>
            {outstanding === null ? null : (
              <>
                {' — '}
                <span className="text-ink-3">{COPY.sales.voidOutstanding}: </span>
                <Bdi className="tabular-nums">{formatEgp(outstanding)}</Bdi>
              </>
            )}
          </>
        }
        confirmLabel={COPY.common.confirm}
        destructive
        busy={action.busy}
        onConfirm={() => {
          void doVoid()
        }}
        onCancel={() => setConfirmVoid(false)}
      />
    </div>
  )
}

function Total({ label, value }: { label: string; value: string | null }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1 rounded-[var(--radius-card)] border border-line bg-surface-2 p-3">
      <span className="text-xs text-ink-3">{label}</span>
      {value === null ? (
        <span className="text-base font-bold text-ink-3">{COPY.common.notAvailable}</span>
      ) : (
        <Bdi className="text-base font-bold tabular-nums">{value}</Bdi>
      )}
    </div>
  )
}
