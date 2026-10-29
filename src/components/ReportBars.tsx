import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { kgWithUnit } from '@/src/lib/format'
import type { BarDatum } from '@/src/lib/reportModel'

/**
 * The report bar plot (§4.23, §4.24). Like the environment chart it is the only reason
 * recharts is loaded on these routes, so both plots stay behind a `lazy()` boundary and the
 * library ships in one chart chunk (FE-10).
 *
 * The bars carry the server's grams and are formatted only at the axis and tooltip edges —
 * a chart never re-derives a number (FE-5). Internals are `dir="ltr"` (deviation D-11): a
 * flipped axis confuses more than it helps, and the Arabic lives in the labels and caption.
 */

export interface ReportBarsProps {
  data: readonly BarDatum[]
  primaryLabel: string
  secondaryLabel?: string | null
  /** `role="img"` needs the story in words, because bars are not readable by a screen reader. */
  summary: string
  /** Fixed pixels for jsdom, which has no `ResizeObserver`; the app leaves this out. */
  size?: { width: number; height: number } | null
}

const SECONDARY_KEY = 'secondary'

export default function ReportBars({
  data,
  primaryLabel,
  secondaryLabel = null,
  summary,
  size = null,
}: ReportBarsProps): React.JSX.Element {
  const rows = data.map((datum) => ({
    id: datum.id,
    label: datum.label,
    value: datum.value,
    [SECONDARY_KEY]: datum.secondary,
  }))

  const chart = (
    <BarChart data={rows} width={size?.width} height={size?.height} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
      <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 3" vertical={false} />
      <XAxis
        dataKey="label"
        stroke="var(--color-line)"
        tick={{ fill: 'var(--color-ink-3)', fontSize: 11 }}
        interval={0}
      />
      <YAxis
        stroke="var(--color-line)"
        tick={{ fill: 'var(--color-ink-3)', fontSize: 11 }}
        tickFormatter={(value: unknown) => (typeof value === 'number' ? kgWithUnit(value) : '')}
        width={72}
      />
      <Tooltip
        isAnimationActive={false}
        formatter={(value: unknown, name: unknown) => [
          typeof value === 'number' ? kgWithUnit(value) : '',
          typeof name === 'string' ? name : '',
        ]}
      />
      <Bar dataKey="value" name={primaryLabel} fill="var(--color-chart-1)" isAnimationActive={false} />
      {secondaryLabel === null ? null : (
        <Bar dataKey={SECONDARY_KEY} name={secondaryLabel} fill="var(--color-chart-2)" isAnimationActive={false} />
      )}
    </BarChart>
  )

  return (
    <div dir="ltr" role="img" aria-label={summary} className="h-full w-full">
      {size === null ? (
        <ResponsiveContainer width="100%" height="100%">
          {chart}
        </ResponsiveContainer>
      ) : (
        chart
      )}
    </div>
  )
}
