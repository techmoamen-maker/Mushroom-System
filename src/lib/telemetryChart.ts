import { COPY } from '@/src/lib/i18n'
import { formatTime, milliValue } from '@/src/lib/format'
import { SENSOR_UNIT_BY_METRIC, type SensorMetric } from '@/src/lib/data/schema/conventions'
import type { PhaseThresholds } from '@/src/lib/data/schema/group-identity'
import type { TelemetryBucket, TelemetryBucketKind, TelemetryWindow } from '@/src/hooks/api'

/**
 * The chart's data model (PLAN §5). Every value on the canvas is a `value_milli`
 * the server sent: this file aligns buckets to the window, leaves holes where the
 * server sent none, and formats. It never fills, smooths, averages or zeroes
 * anything (FE-5), and it is the only place that builds a telemetry query, so the
 * server's 24-hour ceiling cannot be bypassed by a screen that forgets to check.
 */

/** `MAX_RANGE_MS` in `convex/telemetry_ops.ts` — the same guard, applied before the request. */
export const MAX_RANGE_MS = 7 * 24 * 60 * 60 * 1000

const BUCKET_MS: Record<TelemetryBucketKind, number> = {
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
}

export interface ChartWindow {
  key: string
  label: string
  bucket: TelemetryBucketKind
  rangeMs: number
}

const DAY_MS = 24 * 60 * 60 * 1000

const WINDOW_7D: ChartWindow = { key: '7d', label: COPY.chamber.window7d, bucket: '1h', rangeMs: 7 * DAY_MS }
const WINDOW_24H: ChartWindow = { key: '24h', label: COPY.chamber.window24h, bucket: '15m', rangeMs: DAY_MS }
const WINDOW_6H: ChartWindow = { key: '6h', label: COPY.chamber.window6h, bucket: '5m', rangeMs: 6 * 60 * 60 * 1000 }

/** Every window fits the server's 7-day ceiling; 1h × 168 stays under its 288-bucket cap. */
export const CHART_WINDOWS: readonly ChartWindow[] = [WINDOW_7D, WINDOW_24H, WINDOW_6H]

export const DEFAULT_WINDOW_KEY = '24h'

export function chartWindow(key: string): ChartWindow {
  return CHART_WINDOWS.find((window) => window.key === key) ?? WINDOW_24H
}

export interface WindowBounds {
  from: string
  to: string
}

/**
 * The window the chart asks the server for. Both `CHART_WINDOWS` entries fit the
 * route's 24-hour ceiling by construction — the test that asserts it is what keeps
 * a third chip from ever producing a range the server would reject, so no runtime
 * branch here can be reached.
 */
export function windowBounds(window: ChartWindow, nowMs: number): WindowBounds {
  const bucketMs = BUCKET_MS[window.bucket]
  // The route buckets on UTC epoch multiples, so the axis starts on one too — rounded
  // up, because `to - from > 24h` is a `RANGE_TOO_LARGE` the server would refuse.
  const aligned = Math.ceil((nowMs - window.rangeMs) / bucketMs) * bucketMs
  return { from: new Date(aligned).toISOString(), to: new Date(nowMs).toISOString() }
}

export interface ChartPoint {
  t: string
  /** Axis label: the bucket start, wall clock. */
  label: string
  /** `value_milli` of the bucket average, or `null` for a gap — the line breaks there. */
  value: number | null
  min: number | null
  max: number | null
  manual: number
}

/**
 * The server sends only the buckets that hold readings. The chart needs the whole
 * axis, so every bucket in the window is emitted and the ones the server stayed
 * silent about carry `null` — never 0, never interpolated (§5, FE-5).
 */
export function chartPoints(window: ChartWindow, bounds: WindowBounds, data: TelemetryWindow | null): ChartPoint[] {
  if (data === null) {
    return []
  }
  const bucketMs = BUCKET_MS[window.bucket]
  const byStart = new Map<number, TelemetryBucket>()
  for (const bucket of data.buckets) {
    const start = Date.parse(bucket.t)
    if (!Number.isNaN(start)) {
      byStart.set(start, bucket)
    }
  }
  const from = Date.parse(bounds.from)
  const to = Date.parse(bounds.to)
  const points: ChartPoint[] = []
  for (let start = from; start <= to; start += bucketMs) {
    const bucket = byStart.get(start)
    points.push({
      t: new Date(start).toISOString(),
      label: formatTime(new Date(start)),
      value: bucket === undefined ? null : bucket.avg,
      min: bucket === undefined ? null : bucket.min,
      max: bucket === undefined ? null : bucket.max,
      manual: bucket === undefined ? 0 : bucket.manual_count,
    })
  }
  return points
}

export interface ChartBand {
  /** `value_milli` bounds; the axis and the labels stay in integers and only format. */
  from: number | null
  to: number | null
  text: string
}

/**
 * The allowed-limits band, per metric, straight from the phase thresholds the
 * telemetry route returns. Compost core and fan speed have no thresholds in
 * `PhaseThresholds`, so those charts honestly get no band.
 */
export function chartBand(limits: PhaseThresholds | null, metric: SensorMetric): ChartBand | null {
  if (limits === null) {
    return null
  }
  const unit = SENSOR_UNIT_BY_METRIC[metric]
  const pair: { min: number | null; max: number | null } | null =
    metric === 'air_temp'
      ? { min: limits.air_temp_min_milli, max: limits.air_temp_max_milli }
      : metric === 'humidity'
        ? { min: limits.humidity_min_milli, max: limits.humidity_max_milli }
        : metric === 'co2'
          ? { min: null, max: limits.co2_max_milli }
          : null
  if (pair === null || (pair.min === null && pair.max === null)) {
    return null
  }
  return {
    from: pair.min,
    to: pair.max,
    text: `${pair.min === null ? COPY.common.notAvailable : `${milliValue(pair.min)}${unit}`} → ${
      pair.max === null ? COPY.common.notAvailable : `${milliValue(pair.max)}${unit}`
    }`,
  }
}

/** Manual readings must stay visible in the text too (PRD R11, TST-10). */
export function manualCount(points: readonly ChartPoint[]): number {
  return points.reduce((total, point) => total + point.manual, 0)
}

export function hasGaps(points: readonly ChartPoint[]): boolean {
  return points.some((point) => point.value === null)
}

/**
 * The chart's text equivalent (FE-9): the extremes are the server's own per-bucket
 * `min`/`max`, quoted, not computed here.
 */
export function summaryText(metric: SensorMetric, points: readonly ChartPoint[]): string {
  const unit = SENSOR_UNIT_BY_METRIC[metric]
  const lows = points.map((point) => point.min).filter((value): value is number => value !== null)
  const highs = points.map((point) => point.max).filter((value): value is number => value !== null)
  if (lows.length === 0 || highs.length === 0) {
    return `${COPY.metrics[metric]} — ${COPY.chamber.noReadings}`
  }
  return `${COPY.metrics[metric]} ${COPY.chamber.summaryBetween} ${milliValue(Math.min(...lows))} ${COPY.chamber.summaryAnd} ${milliValue(
    Math.max(...highs),
  )} ${unit}`
}

/** Metrics the chamber chart can draw, in the order the farmer picks them. */
export const CHART_METRICS: readonly SensorMetric[] = ['air_temp', 'humidity', 'co2', 'compost_temp']

/** Probe depths for the manual compost reading (PRD §7.2 asks for multi-depth). */
export const COMPOST_DEPTH_PRESETS: readonly number[] = [10, 20, 30]
