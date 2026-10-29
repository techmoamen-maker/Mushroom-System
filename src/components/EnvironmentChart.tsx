import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { DotItemDotProps } from 'recharts'
import { COPY } from '@/src/lib/i18n'
import { milliValue } from '@/src/lib/format'
import { SENSOR_UNIT_BY_METRIC, type SensorMetric } from '@/src/lib/data/schema/conventions'
import type { ChartBand, ChartPoint } from '@/src/lib/telemetryChart'
import { summaryText } from '@/src/lib/telemetryChart'

/**
 * PLAN §5 — the only place recharts is imported, so the library lands in exactly one
 * lazily loaded chunk. The plot reads `value_milli` integers and formats at the axis
 * and tooltip edges; it never re-derives a number (FE-5).
 *
 * Chart internals are `dir="ltr"` (deviation D-11): a flipped axis confuses farmers
 * more than it helps, so the Arabic text lives in the labels and the caption instead.
 */

const DIAMOND_HALF = 5

function diamondPath(cx: number, cy: number): string {
  return `M ${cx} ${cy - DIAMOND_HALF} L ${cx + DIAMOND_HALF} ${cy} L ${cx} ${cy + DIAMOND_HALF} L ${cx - DIAMOND_HALF} ${cy} Z`
}

/** Recharts types the dot/tooltip payload as an opaque blob; the series is `ChartPoint[]`. */
function pointOf(payload: unknown): ChartPoint | null {
  if (typeof payload !== 'object' || payload === null || !('manual' in payload) || !('value' in payload)) {
    return null
  }
  return payload as ChartPoint
}

function ManualMark(props: DotItemDotProps): React.JSX.Element {
  const point = pointOf(props.payload)
  const cx = props.cx
  const cy = props.cy
  if (point === null || point.manual === 0 || cx === undefined || cy === undefined) {
    return <g key={`dot-${props.index}`} />
  }
  return (
    <path
      key={`dot-${props.index}`}
      d={diamondPath(cx, cy)}
      fill="var(--color-chart-manual)"
      stroke="var(--color-surface-2)"
      strokeWidth={1}
      data-manual={point.manual}
    >
      <title>{`${COPY.chamber.manualMarker} (${point.manual})`}</title>
    </path>
  )
}

function tipText(value: unknown, payload: unknown, unit: string): string {
  const point = pointOf(payload)
  if (typeof value !== 'number' || !Number.isFinite(value) || point?.value === null) {
    return COPY.chamber.noReadings
  }
  const reading = `${milliValue(value)} ${unit}`
  const manual = point?.manual ?? 0
  return manual > 0 ? `${reading} — ${COPY.chamber.manualMarker} (${manual})` : reading
}

/**
 * The scale has to cover the band, not only the readings: recharts discards a
 * `ReferenceArea` that overflows the domain, so a calm day inside a wide limit would
 * draw no limit at all. Min/max here only stretch the axis — no value is invented.
 */
function axisDomain(points: readonly ChartPoint[], band: ChartBand | null): [number, number] | null {
  if (band === null) {
    return null
  }
  const known = points
    .flatMap((point) => [point.min, point.max, band.from, band.to])
    .filter((value): value is number => value !== null)
  if (known.length === 0) {
    return null
  }
  return [Math.min(...known), Math.max(...known)]
}

export interface EnvironmentChartProps {
  metric: SensorMetric
  points: readonly ChartPoint[]
  band: ChartBand | null
  /**
   * Fixed pixel size instead of the responsive container. jsdom has no
   * ResizeObserver, so a measured container renders nothing there and the §8
   * chart assertions could not be made; the app leaves this out.
   */
  size?: { width: number; height: number } | null
}

export default function EnvironmentChart({
  metric,
  points,
  band,
  size = null,
}: EnvironmentChartProps): React.JSX.Element {
  const unit = SENSOR_UNIT_BY_METRIC[metric]
  const domain = axisDomain(points, band)
  const chart = (
    <LineChart
      data={[...points]}
      width={size?.width}
      height={size?.height}
      margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
    >
      <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 3" vertical={false} />
      <XAxis
        dataKey="label"
        stroke="var(--color-line)"
        tick={{ fill: 'var(--color-ink-3)', fontSize: 11 }}
        minTickGap={24}
      />
      <YAxis
        stroke="var(--color-line)"
        tick={{ fill: 'var(--color-ink-3)', fontSize: 11 }}
        tickFormatter={(value: unknown) => milliValue(Number(value))}
        domain={domain === null ? ['auto', 'auto'] : domain}
        width={44}
      />
      {band === null ? null : band.from !== null && band.to !== null ? (
        <ReferenceArea
          y1={band.from}
          y2={band.to}
          fill="var(--color-chart-band)"
          fillOpacity={0.18}
          strokeOpacity={0}
        />
      ) : (
        <ReferenceLine
          y={band.to ?? band.from ?? undefined}
          stroke="var(--color-chart-band)"
          strokeDasharray="4 4"
        />
      )}
      <Tooltip
        isAnimationActive={false}
        formatter={(value: unknown, _name: unknown, item: { payload?: unknown }) => [
          tipText(value, item.payload, unit),
          COPY.metrics[metric],
        ]}
      />
      <Line
        type="linear"
        dataKey="value"
        name={COPY.metrics[metric]}
        stroke="var(--color-chart-1)"
        strokeWidth={2}
        dot={ManualMark}
        activeDot={false}
        connectNulls={false}
        isAnimationActive={false}
      />
    </LineChart>
  )

  return (
    <div dir="ltr" role="img" aria-label={summaryText(metric, points)} className="h-full w-full">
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
