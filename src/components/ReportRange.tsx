import { COPY } from '@/src/lib/i18n'
import { nextRange, type RangeEdge } from '@/src/lib/reportModel'
import { Bdi } from '@/src/components/Bdi'
import { DatePicker } from '@/src/components/primitives/DatePicker'

/**
 * The date window §4.23/§4.24 send as query parameters. It is a server filter, not a
 * client slice (FE-8), and the pair is kept in the order the reports endpoint accepts:
 * `to <= from` is a `VALIDATION_FAILED` the farmer would never see explained.
 */
export interface ReportRangeProps {
  id: string
  from: string
  to: string
  onRangeChange: (range: { from: string; to: string }) => void
}

export function ReportRange({ id, from, to, onRangeChange }: ReportRangeProps): React.JSX.Element {
  const pick = (edge: RangeEdge) => (iso: string): void => {
    onRangeChange(nextRange(from, to, edge, iso))
  }

  return (
    <section aria-label={COPY.reports.period} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-brand-700">{COPY.reports.period}</h2>
        <Bdi className="text-xs text-ink-3">{`${from} → ${to}`}</Bdi>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DatePicker id={`${id}-from`} label={COPY.reports.from} value={from} onValueChange={pick('from')} />
        <DatePicker id={`${id}-to`} label={COPY.reports.to} value={to} onValueChange={pick('to')} />
      </div>
    </section>
  )
}
