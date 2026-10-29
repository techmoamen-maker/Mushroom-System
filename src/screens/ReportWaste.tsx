import { Suspense, lazy, useState } from 'react'
import { COPY } from '@/src/lib/i18n'
import { kgWithUnit } from '@/src/lib/format'
import {
  REPORT_SOURCES,
  WASTE_CATEGORIES,
  barsSummary,
  defaultReportRange,
  wasteBars,
  wasteCategoryLabel,
} from '@/src/lib/reportModel'
import { fetchWasteReport, type WasteReportRow } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { Bdi } from '@/src/components/Bdi'
import { ChartCard } from '@/src/components/primitives/ChartCard'
import { ReportRange } from '@/src/components/ReportRange'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ScreenTitle } from '@/src/components/primitives/Surface'
import { Select, type Option } from '@/src/components/primitives/Select'

/**
 * `/reports/waste` — PLAN §4.24. `GET /reports/waste` returns the causes already grouped, so
 * the bars are one per row and the screen adds no total (FE-5). The cause filter is the
 * endpoint's own `category` parameter — the server narrows the rows, the phone never hides them.
 */

const ReportBars = lazy(() => import('@/src/components/ReportBars'))

const COLUMNS: Column<WasteReportRow>[] = [
  { key: 'category', header: COPY.reports.wasteCategory, cell: (row) => wasteCategoryLabel(row.category) },
  { key: 'qty', header: COPY.reports.wasteTotal, align: 'end', cell: (row) => <Bdi>{kgWithUnit(row.qty_g)}</Bdi> },
]

const CATEGORY_OPTIONS: Option[] = [
  { value: '', label: COPY.common.all },
  ...WASTE_CATEGORIES.map((category) => ({ value: category, label: COPY.harvest.wasteReasons[category] })),
]

export function ReportWasteScreen(): React.JSX.Element {
  const [range, setRange] = useState(defaultReportRange)
  const [category, setCategory] = useState('')
  const report = useApiResource(
    (api) => fetchWasteReport(api, range.from, range.to, category),
    [range.from, range.to, category],
    { isEmpty: (rows) => rows.length === 0 },
  )
  const rows = report.data ?? []
  const bars = wasteBars(rows)

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={`${COPY.reports.source}: ${REPORT_SOURCES.waste}`}>{COPY.reports.waste}</ScreenTitle>

      <ReportRange id="waste-range" from={range.from} to={range.to} onRangeChange={setRange} />

      <div className="max-w-sm">
        <Select
          label={COPY.reports.wasteCategory}
          value={category}
          options={CATEGORY_OPTIONS}
          onChange={setCategory}
          id="waste-category"
        />
      </div>

      <ChartCard
        title={COPY.reports.waste}
        status={report.status}
        error={report.error}
        onRetry={report.reload}
        empty={<EmptyState title={COPY.reports.emptyWaste} />}
      >
        <Suspense fallback={null}>
          <ReportBars data={bars} primaryLabel={COPY.reports.wasteTotal} summary={barsSummary(bars, COPY.reports.wasteTotal)} />
        </Suspense>
      </ChartCard>

      {report.data === null ? null : (
        <DataTable
          caption={COPY.reports.waste}
          columns={COLUMNS}
          rows={rows}
          rowKey={(row) => row.category}
          offline={report.status === 'offline'}
          onRetry={report.reload}
          empty={<EmptyState title={COPY.reports.emptyWaste} />}
        />
      )}
    </div>
  )
}
