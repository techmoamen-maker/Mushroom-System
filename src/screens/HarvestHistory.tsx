import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { formatDate, kgWithUnit } from '@/src/lib/format'
import { harvestLogEntries, type HarvestLogEntry, type ProductionRow, type WasteRow } from '@/src/lib/harvestRules'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import type { EmployeeDoc } from '@/src/lib/data/schema/group-farm'
import { getRuntime } from '@/src/hooks/runtime'
import { useCollection, usePendingDocIds } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { Chip, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/harvest/history` — PLAN §4.10. One feed over the two cached collections: a weigh-in
 * from `production`, a loss from `waste_logs`. Nothing is totalled here (§3.3) — the
 * weight column is each row's own stored number, and the running "load more" window is
 * a rendering limit, not a page cursor: the sync pull already owns the paging.
 */

const WINDOW = 20

type WorkerRow = EmployeeDoc & { id: string }

export function HarvestHistoryScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const production = useCollection<ProductionRow>('production')
  const waste = useCollection<WasteRow>('waste_logs')
  const cycles = useCollection<CycleRow>('cycles')
  const chambers = useCollection<ChamberRow>('greenhouses')
  const workers = useCollection<WorkerRow>('employees')
  const pendingProduction = usePendingDocIds('production')
  const pendingWaste = usePendingDocIds('waste_logs')

  const [limit, setLimit] = useState(WINDOW)
  const entries = harvestLogEntries(production.rows, waste.rows)
  const visible = entries.slice(0, limit)

  const pendingKeys = new Set<string>([...pendingProduction, ...pendingWaste])

  const columns: Column<HarvestLogEntry>[] = [
    {
      key: 'date',
      header: COPY.harvest.colDate,
      cell: (entry) => <Bdi>{formatDate(entry.date)}</Bdi>,
    },
    {
      key: 'batch',
      header: COPY.cycle.batch,
      cell: (entry) => {
        const cycle = entry.cycleId === null ? undefined : cycles.rows.find((row) => row.id === entry.cycleId)
        if (cycle !== undefined) {
          return (
            <Link
              to={`/cycles/${encodeURIComponent(cycle.id)}`}
              className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-brand-700 hover:underline"
            >
              <Bdi>{cycle.batch_id ?? COPY.cycle.batchPending}</Bdi>
            </Link>
          )
        }
        if (entry.kind === 'harvest') {
          // A weigh-in queued offline has the local cycle id until the server mints the batch.
          return <span className="text-xs text-ink-3">{COPY.cycle.batchPending}</span>
        }
        // A loss logged against a chamber with no cycle: the chamber code identifies it.
        const chamber = chambers.rows.find((row) => row.id === entry.chamberId)
        return (
          <Chip tone="neutral">
            {`${COPY.cycle.chamber} `}
            <Bdi>{chamber?.code ?? COPY.common.notAvailable}</Bdi>
          </Chip>
        )
      },
    },
    {
      key: 'type',
      header: COPY.harvest.colType,
      cell: (entry) =>
        entry.kind === 'harvest' ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            <Chip tone="info">{COPY.grades[entry.grade]}</Chip>
            <Chip tone="neutral">
              {`${COPY.harvest.flush} `}
              <Bdi>{entry.flushNo}</Bdi>
            </Chip>
          </span>
        ) : (
          <Chip tone="danger">
            {`${COPY.harvest.waste} · ${COPY.harvest.wasteReasons[entry.category]}`}
          </Chip>
        ),
    },
    {
      key: 'weight',
      header: COPY.harvest.colWeight,
      cell: (entry) =>
        entry.kind === 'harvest' ? (
          <div className="flex flex-col">
            <Bdi className="font-semibold tabular-nums">{kgWithUnit(entry.netG)}</Bdi>
            <span className="text-xs text-ink-3">
              {`${COPY.harvest.gross} `}
              <Bdi className="tabular-nums">{kgWithUnit(entry.grossG)}</Bdi>
            </span>
          </div>
        ) : (
          <Bdi className="font-semibold tabular-nums">{kgWithUnit(entry.qtyG)}</Bdi>
        ),
    },
    {
      key: 'worker',
      header: COPY.harvest.worker,
      cell: (entry) =>
        entry.kind === 'harvest'
          ? (workers.rows.find((worker) => worker.id === entry.workerId)?.name ?? COPY.common.notAvailable)
          : COPY.common.notAvailable,
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.harvest.historyOffline}>{COPY.harvest.title}</ScreenTitle>
        {session.canAny(['production.create']) ? (
          <Link to="/harvest">
            <Button variant="primary" icon={<Plus size={18} aria-hidden="true" />}>
              {COPY.harvest.submit}
            </Button>
          </Link>
        ) : null}
      </div>

      <DataTable
        caption={COPY.harvest.historyCaption}
        columns={columns}
        rows={visible}
        rowKey={(entry) => entry.id}
        loading={production.loading || waste.loading}
        offline={!snapshot.reachable}
        onRetry={() => {
          void runtime
            .refresh({ collection: 'production' })
            .then(() => runtime.refresh({ collection: 'waste_logs' }))
        }}
        pendingKeys={pendingKeys}
        hasNext={entries.length > visible.length}
        onLoadMore={() => setLimit((value) => value + WINDOW)}
        empty={<EmptyState title={COPY.harvest.historyEmpty} />}
      />
    </div>
  )
}
