import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { formatDate } from '@/src/lib/format'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import { dedupeCycles } from '@/src/lib/cycleRules'
import type { CycleDoc } from '@/src/lib/data/schema/group-cycles'
import { getRuntime } from '@/src/hooks/runtime'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { Chip, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/cycles` — PLAN §4.5. The list is the Dexie cache, filtered by the chips. The
 * «اليوم» column is left out: §4.5 says it is a server-computed day count and
 * `GET /cycles` sends none, so the alternative is a device-dated number (FE-5).
 */
type Filter = 'active' | 'closed' | 'all'

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'active', label: COPY.cycle.active },
  { key: 'closed', label: COPY.cycle.closed },
  { key: 'all', label: COPY.common.all },
]

const STATUS_TONE: Record<CycleDoc['status'], 'success' | 'neutral' | 'warning' | 'danger'> = {
  active: 'success',
  closed: 'neutral',
  draft: 'warning',
  abandoned: 'danger',
}

const STATUS_LABEL: Record<CycleDoc['status'], string> = {
  active: COPY.cycle.active,
  closed: COPY.cycle.closed,
  draft: COPY.cycle.draft,
  abandoned: COPY.cycle.abandoned,
}

export function CyclesScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const [filter, setFilter] = useState<Filter>('active')
  const cycles = useCollection<CycleRow>('cycles')
  const chambers = useCollection<ChamberRow>('greenhouses')

  const rows = dedupeCycles(cycles.rows).filter((cycle) => {
    if (filter === 'all') {
      return true
    }
    if (filter === 'active') {
      return cycle.status === 'active'
    }
    return cycle.status === 'closed' || cycle.status === 'abandoned'
  })

  const codeOf = (greenhouseId: string): string =>
    chambers.rows.find((chamber) => chamber.id === greenhouseId)?.code ?? COPY.common.notAvailable

  const columns: Column<CycleRow>[] = [
    {
      key: 'batch',
      header: COPY.cycle.batch,
      cell: (cycle) => (
        <Link
          to={`/cycles/${encodeURIComponent(cycle.id)}`}
          className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-brand-700 hover:underline"
          aria-label={`${COPY.cycle.title} ${cycle.batch_id ?? cycle.id}`}
        >
          <Bdi>{cycle.batch_id ?? COPY.cycle.batchPending}</Bdi>
        </Link>
      ),
    },
    { key: 'chamber', header: COPY.cycle.chamber, cell: (cycle) => <Bdi>{codeOf(cycle.greenhouse_id)}</Bdi> },
    {
      key: 'phase',
      header: COPY.cycle.phase,
      cell: (cycle) => (
        <span className="inline-flex flex-wrap items-center gap-1">
          <Chip tone={STATUS_TONE[cycle.status]}>{STATUS_LABEL[cycle.status]}</Chip>
          <Chip tone="neutral">{COPY.phases[cycle.current_phase]}</Chip>
        </span>
      ),
    },
    { key: 'start', header: COPY.cycle.startDate, cell: (cycle) => <Bdi>{formatDate(cycle.start_date)}</Bdi> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.cycle.offline}>{COPY.cycle.title}</ScreenTitle>
        {session.canAny(['cycles.create']) ? (
          <Link to="/cycles/new">
            <Button variant="primary" icon={<Plus size={18} aria-hidden="true" />}>
              {COPY.cycle.new}
            </Button>
          </Link>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.cycle.list}>
        {FILTERS.map((item) => (
          <Button
            key={item.key}
            variant={filter === item.key ? 'primary' : 'secondary'}
            aria-pressed={filter === item.key}
            onClick={() => {
              setFilter(item.key)
            }}
          >
            {item.label}
          </Button>
        ))}
      </div>

      <DataTable
        caption={COPY.cycle.list}
        columns={columns}
        rows={rows}
        rowKey={(cycle) => cycle.id}
        loading={cycles.loading}
        offline={!snapshot.reachable}
        onRetry={() => {
          void runtime.refresh({ collection: 'cycles' })
        }}
        empty={<EmptyState title={COPY.cycle.empty} />}
      />
    </div>
  )
}
