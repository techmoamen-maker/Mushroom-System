import { memo, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatEgp, lineValuePiastres } from '@/src/lib/money'
import { moneyEgp } from '@/src/lib/format'
import { isoDateToday } from '@/src/lib/format'
import { GRADES, type Grade } from '@/src/lib/data/schema/conventions'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import { dedupeCycles, LOCAL_ID_PREFIX, localRecordId } from '@/src/lib/cycleRules'
import {
  INVOICE_MAX_LINES,
  customerBalance,
  emptyInvoiceLine,
  invoiceWrite,
  linePreview,
  priceFor,
  serverMoney,
  type CustomerRow,
  type InvoiceDraft,
  type InvoiceFieldError,
  type InvoiceLineDraft,
  type InvoiceLineError,
  type PriceRow,
} from '@/src/lib/salesModel'
import { parseNumberField } from '@/src/components/primitives/NumberField'
import { postInvoice } from '@/src/hooks/api'
import { assertNoLocalReferences } from '@/src/lib/data/outbox'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useAction, useWrite } from '@/src/hooks/useWrites'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { TextArea, TextField } from '@/src/components/primitives/TextField'
import { Card, ScreenTitle, SectionTitle } from '@/src/components/primitives/Surface'

/**
 * `/sales/new` — PLAN §4.16. Online the draft goes to `POST /invoices` and the server's answer
 * carries `invoice_no` into the toast inside `<bdi dir="ltr">`. Offline the same body goes into
 * the durable outbox (`invoices` → `/invoices`), so the number arrives with the flush and the
 * list shows it before any pull does.
 *
 * A line starts with the customer's own price-list row (`priceFor`) — a preset the farmer edits
 * freely (§6.1). The total on screen is only an echo and says so (`COPY.sales.preview`); the
 * server's total is the one the detail page shows. The credit guard is the server's decision,
 * with the wording §4.16 names.
 */

interface LineEntry {
  key: string
  draft: InvoiceLineDraft
}

interface LineProps {
  index: number
  draft: InvoiceLineDraft
  errors: Partial<Record<InvoiceLineError, string>> | undefined
  cycleOptions: Option[]
  preview: string | null
  canRemove: boolean
  onPatch: (index: number, patch: Partial<InvoiceLineDraft>) => void
  onRemove: (index: number) => void
}

/** Memoized: a 50-line invoice must not re-render every field on each keystroke. */
const InvoiceLineCard = memo(function InvoiceLineCard({
  index,
  draft,
  errors,
  cycleOptions,
  preview,
  canRemove,
  onPatch,
  onRemove,
}: LineProps): React.JSX.Element {
  return (
    <Card as="section" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle id={`invoice-line-${index}`}>{`${COPY.sales.lineLabel} ${index + 1}`}</SectionTitle>
        {canRemove ? (
          <Button variant="ghost" onClick={() => onRemove(index)}>
            {COPY.common.delete}
          </Button>
        ) : null}
      </div>

      <Select
        id={`invoice-line-cycle-${index}`}
        label={COPY.sales.cycle}
        value={draft.cycleId}
        options={cycleOptions}
        required
        placeholder={COPY.sales.pickCycle}
        error={errors?.cycleId ?? null}
        onChange={(value) => {
          onPatch(index, { cycleId: value })
        }}
      />

      <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.sales.grade}>
        {GRADES.map((grade) => (
          <Button
            key={grade}
            variant={draft.grade === grade ? 'primary' : 'secondary'}
            aria-pressed={draft.grade === grade}
            title={COPY.gradeHints[grade]}
            onClick={() => {
              onPatch(index, { grade })
            }}
          >
            {COPY.grades[grade]}
          </Button>
        ))}
      </div>

      <NumberField
        id={`invoice-line-qty-${index}`}
        mode="weight"
        label={COPY.inventory.qty}
        unit={COPY.common.kg}
        required
        value={draft.qty}
        error={errors?.qty ?? null}
        onValueChange={(value) => {
          onPatch(index, { qty: value })
        }}
      />

      <NumberField
        id={`invoice-line-price-${index}`}
        mode="money"
        label={COPY.sales.price}
        unit={COPY.common.egp}
        value={draft.price}
        error={errors?.price ?? null}
        onValueChange={(value) => {
          onPatch(index, { price: value })
        }}
      />

      {preview === null ? null : (
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          <span>{COPY.sales.lineTotal}</span>
          <Bdi className="font-semibold tabular-nums">{preview}</Bdi>
          <span className="text-xs">{`— ${COPY.sales.preview}`}</span>
        </p>
      )}
    </Card>
  )
})

export function InvoiceNewScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const writes = useWrite()
  const action = useAction()
  const navigate = useNavigate()

  const customers = useCollection<CustomerRow>('customers')
  const prices = useCollection<PriceRow>('price_list_items')
  const cycles = useCollection<CycleRow>('cycles')
  const chambers = useCollection<ChamberRow>('greenhouses')

  const [customerId, setCustomerId] = useState('')
  const [issuedDate, setIssuedDate] = useState(isoDateToday)
  const [dueDate, setDueDate] = useState('')
  const [dispatchNote, setDispatchNote] = useState('')
  const [notes, setNotes] = useState('')
  const [rows, setRows] = useState<LineEntry[]>(() => [{ key: 'line-0', draft: emptyInvoiceLine() }])
  const [errors, setErrors] = useState<Partial<Record<InvoiceFieldError, string>>>({})
  const [lineErrors, setLineErrors] = useState<Array<Partial<Record<InvoiceLineError, string>>>>([])
  const keyCount = useRef(1)

  const activeCustomers = useMemo(() => customers.rows.filter((customer) => customer.is_active && !customer.id.startsWith(LOCAL_ID_PREFIX)), [customers.rows])
  const pickedCustomer = activeCustomers.find((customer) => customer.id === customerId) ?? null

  const draftTotalPiastres = useMemo(() => {
    let total = 0
    let hasAny = false
    for (const entry of rows) {
      const qty = parseNumberField('weight', entry.draft.qty)
      const typed = parseNumberField('money', entry.draft.price)
      const price = typed ?? priceFor(prices.rows, customerId, entry.draft.grade, issuedDate)
      if (qty === null || price === null || qty <= 0 || price < 0) {
        continue
      }
      total += lineValuePiastres(qty, price)
      hasAny = true
    }
    return hasAny ? total : null
  }, [rows, prices.rows, customerId, issuedDate])

  const customerOptions: Option[] = activeCustomers.map((customer) => {
    const balance = customerBalance(customer)
    return {
      value: customer.id,
      label: customer.name,
      hint: `${COPY.sales.balance}: ${balance ?? COPY.common.notAvailable}`,
    }
  })

  /** Any batch that has run: an invoice sells what a cycle produced. */
  const cycleOptions: Option[] = useMemo(
    () =>
      dedupeCycles(cycles.rows)
        .filter((cycle) => !cycle.id.startsWith(LOCAL_ID_PREFIX))
        .filter((cycle) => cycle.status === 'active' || cycle.status === 'closed')
        .map((cycle) => ({
          value: cycle.id,
          label: cycle.batch_id ?? cycle.cycle_number,
          hint: chambers.rows.find((chamber) => chamber.id === cycle.greenhouse_id)?.code,
        }))
        .sort((left, right) => (left.label < right.label ? -1 : left.label > right.label ? 1 : 0)),
    [cycles.rows, chambers.rows],
  )

  /** The price list is the preset; a field left blank stays the server's authority. */
  const priced = (nextCustomer: string, grade: Grade, date: string, typed: string): string => {
    if (typed.trim() !== '') {
      return typed
    }
    const listed = priceFor(prices.rows, nextCustomer, grade, date)
    return listed === null ? '' : formatEgp(listed)
  }

  const reprice = (nextCustomer: string, date: string): void => {
    setRows((current) =>
      current.map((entry) => ({ ...entry, draft: { ...entry.draft, price: priced(nextCustomer, entry.draft.grade, date, entry.draft.price) } })),
    )
  }

  const patch = (index: number, changes: Partial<InvoiceLineDraft>): void => {
    setRows((current) => {
      const entry = current[index]
      if (entry === undefined) {
        return current
      }
      const nextDraft: InvoiceLineDraft = { ...entry.draft, ...changes }
      if (changes.grade !== undefined) {
        nextDraft.price = priced(customerId, changes.grade, issuedDate, entry.draft.price)
      }
      return current.map((item, position) => (position === index ? { ...item, draft: nextDraft } : item))
    })
  }

  const addLine = (): void => {
    setRows((current) => {
      if (current.length >= INVOICE_MAX_LINES) {
        return current
      }
      const next = keyCount.current
      keyCount.current += 1
      return [...current, { key: `line-${next}`, draft: emptyInvoiceLine() }]
    })
  }

  const removeLine = (index: number): void => {
    setRows((current) => current.filter((_, position) => position !== index))
  }

  const submit = async (): Promise<void> => {
    const draft: InvoiceDraft = {
      customerId,
      issuedDate,
      dueDate,
      dispatchNote,
      notes,
      lines: rows.map((entry) => entry.draft),
    }
    const built = invoiceWrite(draft, prices.rows, pickedCustomer)
    setErrors(built.errors)
    setLineErrors(built.lineErrors)
    const payload = built.payload
    if (payload === null) {
      return
    }

    const online = snapshot.reachable && navigator.onLine
    if (online) {
      const invoice = await action.run((api) => {
        // The direct POST is the other create path: the same guard as the outbox applies here.
        assertNoLocalReferences('invoices', payload)
        return postInvoice(api, payload)
      }, {
        needsConnection: COPY.sales.queued,
        collection: 'invoices',
        guards: { CREDIT_LIMIT_EXCEEDED: COPY.sales.creditBlock },
      })
      if (invoice === null) {
        return
      }
      runtime.toast('success', (
        <>
          {COPY.sales.saved}
          {' '}
          <Bdi>{invoice.invoice_no}</Bdi>
        </>
      ))
      navigate(`/sales/invoices/${encodeURIComponent(invoice.id)}`)
      return
    }

    const queued = await writes.write({
      collection: 'invoices',
      op: 'create',
      docId: localRecordId(),
      payload,
    })
    if (!queued) {
      return
    }
    runtime.toast('info', COPY.sales.queued)
    navigate('/sales')
  }

  if (!customers.loading && activeCustomers.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.sales.new}</ScreenTitle>
        <EmptyState
          title={COPY.sales.pickCustomer}
          helper={COPY.sales.customers}
          action={
            <Link to="/sales/customers">
              <Button variant="primary">{COPY.sales.newCustomer}</Button>
            </Link>
          }
        />
      </div>
    )
  }

  const remaining = INVOICE_MAX_LINES - rows.length

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={snapshot.reachable ? null : COPY.states.offlineBanner}>{COPY.sales.new}</ScreenTitle>

      <Card as="section" className="flex flex-col gap-3">
        <Select
          id="invoice-customer"
          label={COPY.sales.customer}
          value={customerId}
          options={customerOptions}
          required
          placeholder={COPY.sales.pickCustomer}
          error={errors.customerId ?? null}
          onChange={(value) => {
            setCustomerId(value)
            setDueDate('')
            reprice(value, issuedDate)
          }}
        />

        {customerBalance(pickedCustomer) === null ? null : (
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <span>{COPY.sales.balance}</span>
            <Bdi className="font-semibold tabular-nums">{customerBalance(pickedCustomer)}</Bdi>
          </p>
        )}

        <DatePicker
          id="invoice-issued"
          label={COPY.sales.date}
          value={issuedDate}
          required
          error={errors.issuedDate ?? null}
          onValueChange={(value) => {
            setIssuedDate(value)
            reprice(customerId, value)
          }}
        />

        <DatePicker
          id="invoice-due"
          label={COPY.sales.dueDate}
          value={dueDate === '' ? null : dueDate}
          onValueChange={setDueDate}
          error={errors.dueDate ?? null}
        />

        <TextField
          id="invoice-dispatch"
          label={COPY.sales.dispatchNote}
          value={dispatchNote}
          placeholder={COPY.common.optional}
          onValueChange={setDispatchNote}
        />
      </Card>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionTitle id="invoice-lines">{COPY.sales.lines}</SectionTitle>
          {remaining > 0 ? (
            <span className="text-xs text-ink-3">
              {`${COPY.sales.rowsLeft} `}
              <Bdi className="tabular-nums">{remaining}</Bdi>
            </span>
          ) : null}
        </div>
        {errors.lines === undefined ? null : (
          <p role="alert" aria-live="assertive" className="text-sm font-semibold text-danger-strong">
            {errors.lines}
          </p>
        )}

        {rows.map((entry, index) => {
          const qty = parseNumberField('weight', entry.draft.qty)
          const typed = parseNumberField('money', entry.draft.price)
          const price = typed ?? priceFor(prices.rows, customerId, entry.draft.grade, issuedDate)
          return (
            <InvoiceLineCard
              key={entry.key}
              index={index}
              draft={entry.draft}
              errors={lineErrors[index]}
              cycleOptions={cycleOptions}
              preview={linePreview(qty, price)}
              canRemove={rows.length > 1}
              onPatch={patch}
              onRemove={removeLine}
            />
          )
        })}

        {rows.length < INVOICE_MAX_LINES ? (
          <Button variant="secondary" onClick={addLine} aria-label={COPY.sales.addLineAria}>
            {COPY.sales.addLine}
          </Button>
        ) : null}
      </div>

      <Card as="section" className="flex flex-col gap-3">
        <TextArea
          id="invoice-notes"
          label={COPY.sales.note}
          value={notes}
          placeholder={COPY.common.optional}
          maxLength={2000}
          onValueChange={setNotes}
        />
      </Card>

      {serverMoney(pickedCustomer?.credit_limit_piastres) === null ? null : (
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          <span>{COPY.sales.creditLimit}</span>
          <Bdi className="tabular-nums">{serverMoney(pickedCustomer?.credit_limit_piastres)}</Bdi>
        </p>
      )}

      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface-2 px-4 pb-[var(--size-bar)] pt-3 md:pb-4">
        <div className="mx-auto flex w-full max-w-[var(--size-content)] flex-wrap items-center justify-between gap-2">
          {pickedCustomer?.name === undefined ? null : (
            <span className="text-sm font-semibold text-ink">{pickedCustomer?.name}</span>
          )}
          <span className="text-sm text-ink-2">
            <Bdi className="tabular-nums">{rows.length}</Bdi>
            {` — ${COPY.sales.lines}`}
          </span>
          {rows.length === 0 || draftTotalPiastres === null ? null : (
            <span className="flex items-center gap-2 text-sm text-ink-2">
              <span>{COPY.sales.draftTotal}</span>
              <Bdi className="font-semibold tabular-nums">{moneyEgp(draftTotalPiastres)}</Bdi>
            </span>
          )}
        </div>
        <div className="mx-auto mt-2 flex w-full max-w-[var(--size-content)] flex-wrap gap-2">
          <Button variant="primary" block loading={writes.busy || action.busy} onClick={() => void submit()}>
            {COPY.sales.submit}
          </Button>
          <Link to="/sales">
            <Button variant="secondary" disabled={writes.busy || action.busy}>
              {COPY.common.cancel}
            </Button>
          </Link>
        </div>
      </div>
    </div>
  )
}
