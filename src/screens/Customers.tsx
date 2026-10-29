import { useState } from 'react'
import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { moneyEgp } from '@/src/lib/format'
import {
  CUSTOMER_TYPES,
  CUSTOMER_TYPE_LABELS,
  customerBalance,
  customerBody,
  dedupeCustomers,
  duplicateName,
  type CustomerFieldError,
  type CustomerRow,
} from '@/src/lib/salesModel'
import { localRecordId } from '@/src/lib/cycleRules'
import { useCollection, usePendingDocIds } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { useWrite } from '@/src/hooks/useWrites'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select } from '@/src/components/primitives/Select'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, ScreenTitle, SectionTitle } from '@/src/components/primitives/Surface'

/**
 * `/sales/customers` — PLAN §4.18. The rows are the Dexie cache; the balance is a field the
 * server would publish, and `customerConfig` publishes none, so the column reads «—» until it
 * does (Backend ask) rather than showing a sum of cached invoices (FE-5).
 *
 * A new customer is a generic CRUD create, so it goes through the durable outbox: offline it
 * queues, and the row shows its own pending mark until the server answers.
 */

const EMPTY_DRAFT = { name: '', phone: '', type: '' as CustomerRow['type'] | '', creditLimitEgp: '', termsDays: '' }

export function CustomersScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const writes = useWrite()
  const customers = useCollection<CustomerRow>('customers')
  const pending = usePendingDocIds('customers')

  const [name, setName] = useState(EMPTY_DRAFT.name)
  const [phone, setPhone] = useState(EMPTY_DRAFT.phone)
  const [type, setType] = useState<CustomerRow['type'] | ''>(EMPTY_DRAFT.type)
  const [creditLimitEgp, setCreditLimitEgp] = useState(EMPTY_DRAFT.creditLimitEgp)
  const [termsDays, setTermsDays] = useState(EMPTY_DRAFT.termsDays)
  const [errors, setErrors] = useState<Partial<Record<CustomerFieldError, string>>>({})
  const [showForm, setShowForm] = useState(false)

  const rows = dedupeCustomers(customers.rows)
  const canWrite = session.canAny(['masterdata.write'])
  const warned = showForm && duplicateName(customers.rows, name)

  const columns: Column<CustomerRow>[] = [
    {
      key: 'name',
      header: COPY.sales.customerName,
      cell: (row) => (
        <span className="font-semibold">
          {row.name}
          {row.is_active ? null : <span className="ms-2 text-xs font-normal text-ink-3">{COPY.sales.inactive}</span>}
        </span>
      ),
    },
    {
      key: 'phone',
      header: COPY.sales.phone,
      cell: (row) => (row.phone === null ? <span className="text-ink-3">{COPY.common.notAvailable}</span> : <Bdi>{row.phone}</Bdi>),
    },
    {
      key: 'type',
      header: COPY.sales.customerType,
      cell: (row) => <span>{CUSTOMER_TYPE_LABELS[row.type]}</span>,
    },
    {
      key: 'balance',
      header: COPY.sales.balance,
      align: 'end',
      cell: (row) => {
        const balance = customerBalance(row)
        return balance === null ? (
          <span className="text-ink-3">{COPY.common.notAvailable}</span>
        ) : (
          <Bdi className="font-semibold tabular-nums">{balance}</Bdi>
        )
      },
    },
    {
      key: 'credit',
      header: COPY.sales.creditLimit,
      align: 'end',
      cell: (row) => <Bdi className="tabular-nums">{moneyEgp(row.credit_limit_piastres)}</Bdi>,
    },
  ]

  const submit = async (): Promise<void> => {
    const built = customerBody({ name, phone, type, creditLimitEgp, termsDays })
    setErrors(built.errors)
    const body = built.body
    if (body === null) {
      return
    }
    const queued = await writes.write(
      { collection: 'customers', op: 'create', docId: localRecordId(), payload: body },
      { success: snapshot.reachable && navigator.onLine ? COPY.sales.customerSaved : COPY.sales.customerQueued },
    )
    if (!queued) {
      return
    }
    setName(EMPTY_DRAFT.name)
    setPhone(EMPTY_DRAFT.phone)
    setType(EMPTY_DRAFT.type)
    setCreditLimitEgp(EMPTY_DRAFT.creditLimitEgp)
    setTermsDays(EMPTY_DRAFT.termsDays)
    setShowForm(false)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.sales.offline}>{COPY.sales.customers}</ScreenTitle>
        <div className="flex flex-wrap gap-2">
          <Link to="/sales">
            <Button variant="secondary">{COPY.sales.invoices}</Button>
          </Link>
          {canWrite ? (
            <Button variant="primary" onClick={() => setShowForm((current) => !current)} aria-expanded={showForm}>
              {COPY.sales.newCustomer}
            </Button>
          ) : null}
        </div>
      </div>

      {showForm ? (
        <Card as="section" className="flex flex-col gap-3">
          <SectionTitle id="customer-form">{COPY.sales.newCustomer}</SectionTitle>
          <TextField
            id="customer-name"
            label={COPY.sales.customerName}
            required
            value={name}
            error={errors.name ?? null}
            onValueChange={setName}
          />
          {warned ? (
            <p role="status" aria-live="polite" className="text-sm font-semibold text-warning">
              {COPY.sales.dupName}
            </p>
          ) : null}
          <TextField
            id="customer-phone"
            label={COPY.sales.phone}
            placeholder={COPY.common.optional}
            value={phone}
            onValueChange={setPhone}
          />
          <Select
            id="customer-type"
            label={COPY.sales.customerType}
            value={type}
            options={CUSTOMER_TYPES.map((option) => ({ value: option, label: CUSTOMER_TYPE_LABELS[option] }))}
            required
            placeholder={COPY.sales.errCustomerType}
            error={errors.type ?? null}
            onChange={(value) => {
              setType(value as CustomerRow['type'])
            }}
          />
          <NumberField
            id="customer-credit"
            mode="money"
            label={COPY.sales.creditLimit}
            unit={COPY.common.egp}
            required
            value={creditLimitEgp}
            error={errors.creditLimit ?? null}
            onValueChange={setCreditLimitEgp}
          />
          <NumberField
            id="customer-terms"
            mode="count"
            label={COPY.sales.paymentTerms}
            unit={COPY.common.days}
            required
            value={termsDays}
            error={errors.terms ?? null}
            onValueChange={setTermsDays}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" block loading={writes.busy} onClick={() => void submit()}>
              {COPY.common.save}
            </Button>
            <Button
              variant="secondary"
              disabled={writes.busy}
              onClick={() => {
                setShowForm(false)
                setErrors({})
              }}
            >
              {COPY.common.cancel}
            </Button>
          </div>
        </Card>
      ) : null}

      <DataTable
        caption={COPY.sales.customers}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        loading={customers.loading}
        offline={!snapshot.reachable}
        pendingKeys={pending}
        onRetry={() => {
          void runtime.refresh({ collection: 'customers' })
        }}
        empty={<EmptyState title={COPY.sales.pickCustomer} helper={COPY.sales.customers} />}
      />
    </div>
  )
}
