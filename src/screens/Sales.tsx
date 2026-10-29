import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatDate } from '@/src/lib/format'
import {
  INVOICE_STATUSES,
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_TONE,
  customerOf,
  invoiceRows,
  serverMoney,
  type CustomerRow,
  type InvoiceRow,
  type InvoiceStatusFilter,
} from '@/src/lib/salesModel'
import { useCollection, usePendingDocIds } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { Chip, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/sales` — PLAN §4.15. The rows are the Dexie cache of `invoices`; the money column is the
 * field the server published (`derivedExtra` on `GET /invoices/:id`). `/sync/invoices` stores
 * the raw document, so a row the detail was never opened shows «—» — the lines are not summed
 * here (FE-5). Backend ask: publish `outstanding_piastres` on the sync payload.
 */

export function SalesScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const invoices = useCollection<InvoiceRow>('invoices')
  const customers = useCollection<CustomerRow>('customers')
  const pending = usePendingDocIds('invoices')
  const [filter, setFilter] = useState<InvoiceStatusFilter>('all')

  const rows = useMemo(() => invoiceRows(invoices.rows), [invoices.rows])
  const shown = filter === 'all' ? rows : rows.filter((row) => row.status === filter)
  const canCreate = session.canAny(['sales.create'])

  const columns: Column<InvoiceRow>[] = [
    {
      key: 'invoiceNo',
      header: COPY.sales.invoiceNo,
      cell: (row) => (
        <Link
          to={`/sales/invoices/${encodeURIComponent(row.id)}`}
          className="inline-flex min-h-[var(--size-touch)] flex-col justify-center font-semibold text-brand-700 hover:underline"
        >
          {row.invoice_no === null ? (
            <span className="text-sm font-normal text-ink-2">{COPY.states.offlineQueued}</span>
          ) : (
            <Bdi>{row.invoice_no}</Bdi>
          )}
        </Link>
      ),
    },
    {
      key: 'customer',
      header: COPY.sales.customer,
      cell: (row) => {
        const customer = customerOf(customers.rows, row.customer_id)
        return <span>{customer?.name ?? COPY.common.notAvailable}</span>
      },
    },
    {
      key: 'date',
      header: COPY.sales.date,
      cell: (row) => <Bdi className="tabular-nums">{formatDate(row.issued_at)}</Bdi>,
    },
    {
      key: 'due',
      header: COPY.sales.due,
      align: 'end',
      cell: (row) => {
        const money = serverMoney(row.outstanding_piastres)
        return money === null ? (
          <span className="text-ink-3">{COPY.common.notAvailable}</span>
        ) : (
          <Bdi className="font-semibold tabular-nums">{money}</Bdi>
        )
      },
    },
    {
      key: 'status',
      header: COPY.sales.status,
      cell: (row) => <Chip tone={INVOICE_STATUS_TONE[row.status]}>{INVOICE_STATUS_LABELS[row.status]}</Chip>,
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.sales.offline}>{COPY.sales.title}</ScreenTitle>
        <div className="flex flex-wrap gap-2">
          <Link to="/sales/customers">
            <Button variant="secondary">{COPY.sales.customers}</Button>
          </Link>
          {canCreate ? (
            <Link to="/sales/new">
              <Button variant="primary">{COPY.sales.new}</Button>
            </Link>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.sales.status}>
        <Button
          variant={filter === 'all' ? 'primary' : 'secondary'}
          aria-pressed={filter === 'all'}
          onClick={() => setFilter('all')}
        >
          {COPY.common.all}
          {` `}
          <Bdi>{rows.length}</Bdi>
        </Button>
        {INVOICE_STATUSES.filter((status) => rows.some((row) => row.status === status)).map((status) => (
          <Button
            key={status}
            variant={filter === status ? 'primary' : 'secondary'}
            aria-pressed={filter === status}
            onClick={() => setFilter(status)}
          >
            {INVOICE_STATUS_LABELS[status]}
          </Button>
        ))}
      </div>

      <DataTable
        caption={COPY.sales.invoices}
        columns={columns}
        rows={shown}
        rowKey={(row) => row.id}
        loading={invoices.loading}
        offline={!snapshot.reachable}
        pendingKeys={pending}
        onRetry={() => {
          void runtime.refresh({ collection: 'invoices' })
        }}
        empty={<EmptyState title={COPY.sales.empty} />}
      />
    </div>
  )
}
