import { Suspense, lazy, useState } from 'react'
import { COPY } from '@/src/lib/i18n'
import { integerText, kgWithUnit } from '@/src/lib/format'
import { REPORT_SOURCES, barsSummary, chamberBars, defaultReportRange } from '@/src/lib/reportModel'
import { fetchChamberReport, type ChamberReportRow } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { Bdi } from '@/src/components/Bdi'
import { ChartCard } from '@/src/components/primitives/ChartCard'
import { ReportRange } from '@/src/components/ReportRange'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/reports/chambers` — PLAN §4.23. The window is a query parameter for
 * `GET /reports/chambers`; the rows arrive in the server's `created_at` order and stay there
 * (FE-8). The chart and the table read the same rows, and neither one totals them (FE-5).
 */

const ReportBars = lazy(() => import('@/src/components/ReportBars'))

const COLUMNS: Column<ChamberReportRow>[] = [
  { key: 'name', header: COPY.reports.chamberName, cell: (row) => row.name },
  { key: 'cycles', header: COPY.reports.cyclesCount, align: 'end', cell: (row) => <Bdi>{integerText(row.cycles)}</Bdi> },
  { key: 'yield', header: COPY.reports.yieldTotal, align: 'end', cell: (row) => <Bdi>{kgWithUnit(row.yield_g)}</Bdi> },
  { key: 'waste', header: COPY.reports.wasteTotal, align: 'end', cell: (row) => <Bdi>{kgWithUnit(row.waste_g)}</Bdi> },
]

export function ReportChambersScreen(): React.JSX.Element {
  const [range, setRange] = useState(defaultReportRange)
  const report = useApiResource(
    (api) => fetchChamberReport(api, range.from, range.to),
    [range.from, range.to],
    { isEmpty: (rows) => rows.length === 0 },
  )
  const rows = report.data ?? []
  const bars = chamberBars(rows)

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={`${COPY.reports.source}: ${REPORT_SOURCES.chambers}`}>{COPY.reports.chambers}</ScreenTitle>

      <ReportRange id="chambers-range" from={range.from} to={range.to} onRangeChange={setRange} />

      <ChartCard
        title={COPY.reports.chambers}
        status={report.status}
        error={report.error}
        onRetry={report.reload}
        empty={<EmptyState title={COPY.reports.emptyRange} />}
      >
        <Suspense fallback={null}>
          <ReportBars
            data={bars}
            primaryLabel={COPY.reports.yieldTotal}
            secondaryLabel={COPY.reports.wasteTotal}
            summary={barsSummary(bars, COPY.reports.yieldTotal, COPY.reports.wasteTotal)}
          />
        </Suspense>
      </ChartCard>

      {report.data === null ? null : (
        <DataTable
          caption={COPY.reports.chambers}
          columns={COLUMNS}
          rows={rows}
          rowKey={(row) => row.chamber_id}
          offline={report.status === 'offline'}
          onRetry={report.reload}
          empty={<EmptyState title={COPY.reports.emptyRange} />}
        />
      )}
    </div>
  )
}
