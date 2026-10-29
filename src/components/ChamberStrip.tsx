import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { chamberBoard, type ChamberRow, type CycleRow } from '@/src/lib/chambers'
import { Bdi } from '@/src/components/Bdi'
import { ChamberDot, Skeleton } from '@/src/components/primitives/Surface'

/**
 * Dashboard chamber strip (PLAN §4.2): status dot + Arabic status + code, one tap
 * to the profile. Codes are Latin runs inside Arabic text, so each is isolated.
 */
export function ChamberStrip({
  chambers,
  cycles,
  loading,
}: {
  chambers: readonly ChamberRow[]
  cycles: readonly CycleRow[]
  loading: boolean
}): React.JSX.Element {
  if (loading) {
    return (
      <ul className="flex gap-2" aria-label={COPY.dash.chambersStrip}>
        {Array.from({ length: 4 }, (_, index) => (
          <li key={index}>
            <Skeleton className="h-9 w-32" />
          </li>
        ))}
      </ul>
    )
  }
  const items = chamberBoard(chambers, cycles)
  if (items.length === 0) {
    return <p className="text-sm text-ink-2">{COPY.chamber.empty}</p>
  }
  return (
    <ul className="flex gap-2 overflow-x-auto pb-1" aria-label={COPY.dash.chambersStrip}>
      {items.map(({ chamber, state }) => (
        <li key={chamber.id}>
          <Link
            to={`/chambers/${encodeURIComponent(chamber.code)}`}
            className="flex min-h-[var(--size-touch)] items-center gap-2 rounded-[var(--radius-chip)] border border-line bg-surface-2 px-3 text-xs font-semibold text-ink hover:bg-brand-50"
          >
            <ChamberDot state={state} />
            <Bdi>{chamber.code}</Bdi>
            <span className="text-ink-2">{COPY.chamberStates[state]}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
