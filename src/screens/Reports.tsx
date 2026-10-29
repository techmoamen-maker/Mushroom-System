import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { REPORT_SOURCES } from '@/src/lib/reportModel'
import { dedupeCycles } from '@/src/lib/cycleRules'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import { useCollection } from '@/src/hooks/useRecords'
import { useSession } from '@/src/hooks/useSession'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { Select, type Option } from '@/src/components/primitives/Select'
import { Card, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/reports` — PLAN §4.20. The hub is a picker and four cards: every card names the endpoint
 * its numbers come from, and the two per-cycle cards are disabled until a cycle is picked
 * because the server's report routes take a cycle id and nothing else.
 *
 * §4.20 gates the first two cards on `reports.financial`. The server does not: only
 * `/cycles/:id/report/pl` asks for it, `/cycles/:id/report/performance` is `reports.read`
 * (`api/routes/reports.ts:170,200`). Each card is therefore gated on the permission its own
 * endpoint requires — the authority is the server's check, not the plan's grouping
 * (deviation, reported with F6).
 */

interface ReportCard {
  segment: string
  title: string
  source: string
  permission: string
  needsCycle: boolean
}

const CARDS: ReportCard[] = [
  {
    segment: 'pl',
    title: COPY.reports.pl,
    source: REPORT_SOURCES.pl,
    permission: 'reports.financial',
    needsCycle: true,
  },
  {
    segment: 'performance',
    title: COPY.reports.performance,
    source: REPORT_SOURCES.performance,
    permission: 'reports.read',
    needsCycle: true,
  },
  {
    segment: 'chambers',
    title: COPY.reports.chambers,
    source: REPORT_SOURCES.chambers,
    permission: 'reports.read',
    needsCycle: false,
  },
  {
    segment: 'waste',
    title: COPY.reports.waste,
    source: REPORT_SOURCES.waste,
    permission: 'reports.read',
    needsCycle: false,
  },
]

export function ReportsScreen(): React.JSX.Element {
  const session = useSession()
  const snapshot = useSyncSnapshot()
  const cycles = useCollection<CycleRow>('cycles')
  const chambers = useCollection<ChamberRow>('greenhouses')
  const [picked, setPicked] = useState('')

  const options: Option[] = useMemo(
    () =>
      dedupeCycles(cycles.rows).map((cycle) => ({
        value: cycle.id,
        label: cycle.batch_id ?? cycle.cycle_number,
        hint: chambers.rows.find((chamber) => chamber.id === cycle.greenhouse_id)?.code,
      })),
    [cycles.rows, chambers.rows],
  )

  const cycleId = picked !== '' ? picked : (options[0]?.value ?? '')

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={snapshot.reachable ? null : COPY.states.offlineBanner}>{COPY.reports.hub}</ScreenTitle>

      <Card as="section" className="flex flex-col gap-2">
        <Select
          id="report-cycle"
          label={COPY.reports.pickCycle}
          value={cycleId}
          options={options}
          placeholder={cycles.loading ? COPY.common.loading : COPY.cycle.empty}
          onChange={setPicked}
        />
      </Card>

      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {CARDS.filter((card) => session.canAny([card.permission])).map((card) => {
          const ready = !card.needsCycle || cycleId !== ''
          const to = card.needsCycle ? `/reports/${card.segment}/${encodeURIComponent(cycleId)}` : `/reports/${card.segment}`
          return (
            <Card key={card.segment} as="li" className="flex flex-col gap-2">
              <h2 className="text-base font-semibold text-brand-700">{card.title}</h2>
              <Bdi className="text-xs text-ink-3">{card.source}</Bdi>
              {ready ? (
                <Link to={to}>
                  <Button variant="secondary">{COPY.common.open}</Button>
                </Link>
              ) : (
                <p className="text-sm text-ink-3">{COPY.reports.pickCycle}</p>
              )}
            </Card>
          )
        })}
      </ul>

      {session.canAny(['reports.financial']) ? null : (
        <p role="status" className="rounded-[var(--radius-field)] bg-info-soft px-3 py-2 text-sm font-semibold text-info">
          {COPY.reports.needsFinancial}
        </p>
      )}
    </div>
  )
}
