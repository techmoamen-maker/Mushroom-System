import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDownToLine, PackageMinus } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { qtyWithUnit } from '@/src/lib/format'
import { STOCK_LABELS, stockRows, type StockItemRow, type StockRow, type StockStatus } from '@/src/lib/inventoryModel'
import { fetchStockAlerts } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { Chip, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/inventory` — PLAN §4.11. The item list is the Dexie cache; the balance and the
 * below-safety flag come from `GET /inventory/alerts`, which the server computes and
 * which is *not* cached. So offline keeps the list and says so: the number column shows
 * «—» rather than a client-side sum of cached movements (FE-5).
 */

type Filter = 'all' | 'low'

const STATUS_TONE: Record<StockStatus, 'success' | 'warning' | 'danger'> = {
  ok: 'success',
  low: 'warning',
  out: 'danger',
}

export function InventoryScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const items = useCollection<StockItemRow>('inventory_items')
  const alerts = useApiResource(fetchStockAlerts, [], { isEmpty: (rows) => rows.length === 0 })
  const [filter, setFilter] = useState<Filter>('all')

  const rows = stockRows(items.rows, alerts.data).filter((row) => (filter === 'low' ? row.status === 'low' || row.status === 'out' : true))
  const below = alerts.data?.length ?? 0
  const canIssue = session.canAny(['inventory.issue'])
  const canReceive = session.canAny(['inventory.receive'])

  const columns: Column<StockRow>[] = [
    {
      key: 'name',
      header: COPY.inventory.name,
      cell: (row) => (
        <Link
          to={`/inventory/item/${encodeURIComponent(row.item.id)}`}
          className="inline-flex min-h-[var(--size-touch)] flex-col justify-center font-semibold text-brand-700 hover:underline"
        >
          <span>{row.item.name}</span>
          <span className="text-xs font-normal text-ink-3">{COPY.inventoryCategories[row.item.category]}</span>
        </Link>
      ),
    },
    {
      key: 'onHand',
      header: COPY.inventory.onHand,
      cell: (row) =>
        row.onHandMilli === null ? (
          <span className="text-ink-3">{COPY.common.notAvailable}</span>
        ) : (
          <Bdi className="font-semibold tabular-nums">{qtyWithUnit(row.onHandMilli, row.item.base_unit)}</Bdi>
        ),
    },
    {
      key: 'status',
      header: COPY.inventory.safety,
      cell: (row) =>
        row.status === null ? (
          <span className="text-ink-3">{COPY.common.notAvailable}</span>
        ) : (
          <span className="inline-flex flex-col gap-1">
            <Chip tone={STATUS_TONE[row.status]}>{STOCK_LABELS[row.status]}</Chip>
            {row.reorderMilli === null ? null : (
              <span className="text-xs text-ink-3">
                {`${COPY.inventory.reorderQty} `}
                <Bdi className="tabular-nums">{qtyWithUnit(row.reorderMilli, row.item.base_unit)}</Bdi>
              </span>
            )}
          </span>
        ),
    },
    {
      key: 'action',
      header: COPY.inventory.quickIssue,
      cell: (row) =>
        canIssue ? (
          <Link to={`/inventory/issue?item=${encodeURIComponent(row.item.id)}`}>
            <Button variant="secondary">{COPY.inventory.quickIssue}</Button>
          </Link>
        ) : (
          <span className="text-xs text-ink-3">{COPY.common.notAvailable}</span>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.inventory.offline}>{COPY.inventory.title}</ScreenTitle>
        <div className="flex flex-wrap gap-2">
          {canIssue ? (
            <Link to="/inventory/issue">
              <Button variant="primary" icon={<PackageMinus size={18} aria-hidden="true" />}>
                {COPY.inventory.issue}
              </Button>
            </Link>
          ) : null}
          {canReceive ? (
            <Link to="/inventory/receive">
              <Button variant="secondary" icon={<ArrowDownToLine size={18} aria-hidden="true" />}>
                {COPY.inventory.receive}
              </Button>
            </Link>
          ) : null}
        </div>
      </div>

      {below === 0 ? null : (
        <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.inventory.alertsHeader}>
          <Button
            variant={filter === 'low' ? 'danger' : 'secondary'}
            aria-pressed={filter === 'low'}
            onClick={() => {
              setFilter(filter === 'low' ? 'all' : 'low')
            }}
          >
            <Bdi>{below}</Bdi>
            {` ${COPY.inventory.alertsCount}`}
          </Button>
          {filter === 'low' ? (
            <Button variant="secondary" onClick={() => setFilter('all')}>
              {COPY.common.all}
            </Button>
          ) : null}
        </div>
      )}

      {alerts.status === 'loading' || alerts.status === 'error' || alerts.status === 'offline' ? (
        <p role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          {alerts.status === 'loading' ? COPY.common.loading : COPY.inventory.needsConnection}
          {alerts.status === 'loading' ? null : (
            <Button
              variant="ghost"
              onClick={() => {
                alerts.reload()
                void runtime.refresh({ silent: true })
              }}
            >
              {COPY.common.retry}
            </Button>
          )}
        </p>
      ) : null}

      <DataTable
        caption={COPY.inventory.items}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.item.id}
        loading={items.loading}
        offline={!snapshot.reachable}
        onRetry={() => {
          void runtime.refresh({ collection: 'inventory_items' })
          alerts.reload()
        }}
        empty={<EmptyState title={COPY.inventory.empty} />}
      />
    </div>
  )
}
