import { Link, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { integerText, kgFromGrams, moneyEgp } from '@/src/lib/format'
import { REPORT_SOURCES, bioEfficiencyText, isBeInputMissing } from '@/src/lib/reportModel'
import { fetchCyclePerformance } from '@/src/hooks/api'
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
 * `/reports/performance/:cycleId` — PLAN §4.22. Every card is one field of
 * `GET /cycles/:id/report/performance` (FE-5), including the two the server answers with
 * `null` — those render «—» rather than a number the phone worked out.
 *
 * The §4.22 per-flush yield chart is not built: `flushes` is a list of flush *numbers*
 * (`api/lib/aggregate.ts`), not per-flush weights, and drawing bars would mean inventing
 * the heights. The flush numbers are shown as chips instead, and the missing series is
 * stated. Reported as a deviation + Backend ask with F6.
 */

const GRID = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'

export function ReportPerformanceScreen(): React.JSX.Element {
  const { cycleId = '' } = useParams()
  const report = useApiResource((api) => fetchCyclePerformance(api, cycleId), [cycleId])
  const cycle = useCachedDoc<CycleRow>('cycles', cycleId === '' ? null : cycleId)
  const performance = report.data

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle
          subtitle={performance === null ? null : `${COPY.reports.source}: ${REPORT_SOURCES.performance}`}
        >
          {COPY.reports.performance}
        </ScreenTitle>
        <Link to={`/reports/pl/${encodeURIComponent(cycleId)}`}>
          <Button variant="secondary">{COPY.reports.pl}</Button>
        </Link>
      </div>

      {cycle === null ? null : (
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          <Bdi>{cycle.batch_id ?? cycle.cycle_number}</Bdi>
          {performance?.amended === true ? <Chip tone="warning">{COPY.cycle.amend}</Chip> : null}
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
      ) : performance === null ? (
        <EmptyState title={COPY.reports.emptyReport} />
      ) : (
        <>
          {isBeInputMissing(performance) ? (
            <p
              role="status"
              aria-live="polite"
              className="rounded-[var(--radius-field)] bg-info-soft px-3 py-2 text-sm font-semibold text-info"
            >
              {COPY.reports.inputMissing}
            </p>
          ) : null}

          <section aria-label={COPY.reports.performance} className={GRID}>
            <StatCard
              title={COPY.reports.be}
              value={null}
              hint={COPY.reports.beNotPublished}
            />
            <StatCard
              title={COPY.reports.bioEfficiency}
              hint={COPY.reports.bioHint}
              value={bioEfficiencyText(performance)}
            />
            <StatCard
              title={COPY.reports.yieldGm2}
              hint={COPY.common.kg}
              value={performance.yield_g_per_m2 === null ? null : kgFromGrams(performance.yield_g_per_m2)}
            />
            <StatCard title={COPY.dash.netWeight} hint={COPY.common.kg} value={kgFromGrams(performance.net_weight_g)} />
            <StatCard title={COPY.reports.costPerKg} value={moneyEgp(performance.cost_per_kg_piastres)} />
            <StatCard
              title={COPY.reports.net}
              value={moneyEgp(performance.net_profit_piastres)}
              tone={performance.net_profit_piastres < 0 ? 'negative' : 'positive'}
            />
            <StatCard title={COPY.reports.operatingDays} value={integerText(performance.operating_days)} />
            <StatCard title={COPY.reports.totalCost} value={moneyEgp(performance.total_cost_piastres)} />
          </section>

          <Card as="section" className="flex flex-col gap-2">
            <SectionTitle id="perf-flushes">{COPY.reports.flushes}</SectionTitle>
            {performance.flushes.length === 0 ? (
              <p className="text-sm text-ink-2">{COPY.reports.emptyReport}</p>
            ) : (
              <ul aria-labelledby="perf-flushes" className="flex flex-wrap gap-2">
                {performance.flushes.map((flush) => (
                  <li key={flush}>
                    <Chip>
                      <Bdi>{flush}</Bdi>
                    </Chip>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-ink-3">{COPY.reports.noPerFlushSeries}</p>
          </Card>
        </>
      )}
    </div>
  )
}
