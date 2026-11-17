import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { squareMetresFromCm2 } from '@/src/lib/format'
import { chamberBoard, type ChamberRow, type CycleRow } from '@/src/lib/chambers'
import { dedupeCycles } from '@/src/lib/cycleRules'
import { getRuntime } from '@/src/hooks/runtime'
import { useCollection } from '@/src/hooks/useRecords'
import { useSession } from '@/src/hooks/useSession'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ChamberChip, ScreenTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/chambers` — PLAN §4.3. A chamber is a `greenhouses` row, so the board reads the
 * Dexie cache (FE-3) and its status comes from the cycle inside it. No per-chamber
 * temperature here: that would be one telemetry request per card, and §4.3 asks for
 * a board rather than a chart wall — F3 reads it on the profile.
 */
const GRID = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'

export function ChambersScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const chambers = useCollection<ChamberRow>('greenhouses')
  const cycles = useCollection<CycleRow>('cycles')
  const items = chamberBoard(chambers.rows, dedupeCycles(cycles.rows))
  const loading = chambers.loading || cycles.loading
  const canManage = session.canAny(['masterdata.write'])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle>{COPY.chamber.title}</ScreenTitle>
        <div className="flex flex-wrap gap-2">
          {canManage ? (
            <Link to="/greenhouses">
              <Button variant="primary">{COPY.chamber.newGreenhouse}</Button>
            </Link>
          ) : null}
          <Button
            variant="secondary"
            icon={<RefreshCw size={18} aria-hidden="true" />}
            onClick={() => {
              void runtime.refresh()
            }}
          >
            {COPY.common.refresh}
          </Button>
        </div>
      </div>

      {snapshot.reachable ? null : (
        <p role="status" className="rounded-[var(--radius-field)] bg-info-soft px-3 py-2 text-sm font-semibold text-info">
          {`${COPY.chamber.offline} — ${COPY.common.offlineCached}`}
        </p>
      )}

      {loading ? (
        <div className={GRID}>
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="min-h-[var(--size-chamber-card)] w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title={COPY.chamber.empty}
          action={
            canManage ? (
              <Link to="/greenhouses">
                <Button variant="primary">{COPY.chamber.newGreenhouse}</Button>
              </Link>
            ) : null
          }
        />
      ) : (
        <ul className={GRID}>
          {items.map(({ chamber, state, activeCycle }) => (
            <li key={chamber.id}>
              <Link
                to={`/chambers/${encodeURIComponent(chamber.code)}`}
                className="flex min-h-[var(--size-chamber-card)] flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-surface-2 p-4 text-ink shadow-[var(--shadow-card)] hover:border-brand-300"
                aria-label={`${COPY.chamber.title} ${chamber.code}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Bdi className="text-base font-bold text-gold-400">{chamber.code}</Bdi>
                  <ChamberChip state={state} label={COPY.chamberStates[state]} />
                </div>
                <p className="text-sm font-semibold">{chamber.name}</p>
                {activeCycle === null ? (
                  <p className="text-sm text-ink-2">{COPY.chamber.noCycle}</p>
                ) : (
                  <p className="text-sm text-ink-2">
                    {`${COPY.cycle.batch}: `}
                    <Bdi className="font-semibold text-ink">
                      {activeCycle.batch_id ?? COPY.cycle.batchPending}
                    </Bdi>
                  </p>
                )}
                <p className="text-xs text-ink-3">{`${COPY.chamber.area} ${squareMetresFromCm2(chamber.shelf_area_cm2)}`}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
