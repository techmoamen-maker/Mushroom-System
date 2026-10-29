import { Link, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { integerText, kgWithUnit, moneyEgp } from '@/src/lib/format'
import { REPORT_SOURCES, gradeLines, pnlGroups } from '@/src/lib/reportModel'
import { fetchCyclePl } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import type { CycleRow } from '@/src/lib/chambers'
import { useCachedDoc } from '@/src/hooks/useRecords'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { StatCard } from '@/src/components/primitives/StatCard'
import { Card, Chip, ScreenTitle, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/reports/pl/:cycleId` — PLAN §4.21. Every figure on the page is a field of
 * `GET /cycles/:id/report/pl`: the four blocks the plan names are the server's own pools, and
 * the two totals are the server's own `total_cost_piastres` / `net_profit_piastres`. Nothing
 * here adds a column (FE-5).
 *
 * §4.21 also asks for the `BE_INPUT_MISSING` notice on this screen. `/report/pl` never returns
 * that reason — only `/report/performance` does (`api/routes/reports.ts:213`) — so the notice
 * lives there, next to the figure it explains, and this screen links to it (deviation +
 * Backend ask, reported with F6).
 */

const GRID = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'

export function ReportPlScreen(): React.JSX.Element {
  const { cycleId = '' } = useParams()
  const report = useApiResource((api) => fetchCyclePl(api, cycleId), [cycleId])
  const cycle = useCachedDoc<CycleRow>('cycles', cycleId === '' ? null : cycleId)
  const pl = report.data

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={pl === null ? null : `${COPY.reports.source}: ${REPORT_SOURCES.pl}`}>{COPY.reports.pl}</ScreenTitle>
        <Link to={`/reports/performance/${encodeURIComponent(cycleId)}`}>
          <Button variant="secondary">{COPY.reports.performance}</Button>
        </Link>
      </div>

      {cycle === null ? null : (
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          <Bdi>{cycle.batch_id ?? cycle.cycle_number}</Bdi>
          {pl?.amended === true ? <Chip tone="warning">{COPY.cycle.amend}</Chip> : null}
        </p>
      )}

      {report.status === 'loading' ? (
        <div className={GRID} role="status" aria-label={COPY.common.loading}>
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-28 w-full" />
          ))}
        </div>
      ) : report.status === 'error' || report.status === 'offline' ? (
        <div role="status" aria-live="polite">
          <ErrorState error={report.error} onRetry={report.reload} />
        </div>
      ) : pl === null ? (
        <EmptyState title={COPY.reports.emptyReport} />
      ) : (
        <>
          <section aria-label={COPY.reports.period} className={GRID}>
            <StatCard title={COPY.reports.operatingDays} value={integerText(pl.operating_days)} />
            <StatCard
              title={COPY.cycle.investment}
              value={pl.initial_investment_piastres === null ? null : moneyEgp(pl.initial_investment_piastres)}
            />
            <StatCard
              title={COPY.reports.net}
              value={moneyEgp(pl.net_profit_piastres)}
              tone={pl.net_profit_piastres < 0 ? 'negative' : 'positive'}
            />
          </section>

          <ul className="flex flex-col gap-3">
            {pnlGroups(pl).map((block) => (
              <Card key={block.group} as="li" className="flex flex-col gap-2">
                <SectionTitle id={`pl-${block.group}`}>{block.title}</SectionTitle>
                <ul aria-labelledby={`pl-${block.group}`} className="flex flex-col divide-y divide-line">
                  {block.lines.map((line) => (
                    <li key={line.key} className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                      <span className={line.strong === true ? 'text-sm font-bold text-ink' : 'text-sm text-ink-2'}>
                        {line.label}
                      </span>
                      <Bdi className={`tabular-nums ${line.strong === true ? 'text-base font-bold text-ink' : 'text-sm font-semibold text-ink-2'}`}>
                        {moneyEgp(line.piastres)}
                      </Bdi>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </ul>

          <Card as="section" className="flex flex-col gap-2">
            <SectionTitle id="pl-grade">{COPY.reports.byGrade}</SectionTitle>
            <ul aria-labelledby="pl-grade" className="flex flex-col gap-2">
              {gradeLines(pl).map((row) => (
                <li key={row.grade} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-b-0">
                  <span className="flex items-center gap-2">
                    <Chip>{COPY.grades[row.grade]}</Chip>
                  </span>
                  <span className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="text-ink-2">{COPY.reports.yieldTotal}</span>
                    <Bdi className="tabular-nums font-semibold">{kgWithUnit(row.netWeightG)}</Bdi>
                    <span className="text-ink-2">{COPY.reports.revenue}</span>
                    <Bdi className="tabular-nums font-semibold">{moneyEgp(row.revenuePiastres)}</Bdi>
                  </span>
                  <span className="flex items-center gap-2 text-sm">
                    <span className="text-ink-2">{COPY.reports.costPerKg}</span>
                    <Bdi className="tabular-nums font-semibold">{moneyEgp(row.costPerKgPiastres)}</Bdi>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  )
}
