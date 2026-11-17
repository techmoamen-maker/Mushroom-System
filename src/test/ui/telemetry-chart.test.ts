import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { formatTime, milliValue } from '@/src/lib/format'
import type { PhaseThresholds } from '@/src/lib/data/schema/group-identity'
import type { TelemetryBucket, TelemetryWindow } from '@/src/hooks/api'
import {
  CHART_WINDOWS,
  DEFAULT_WINDOW_KEY,
  MAX_RANGE_MS,
  chartBand,
  chartPoints,
  chartWindow,
  hasGaps,
  manualCount,
  summaryText,
  windowBounds,
} from '@/src/lib/telemetryChart'

/**
 * PLAN §5 chart model, tested before the component. The invariants that matter are
 * the ones a chart library can quietly break: a silent bucket stays `null` (never 0),
 * the band comes from the server's `limits`, and every window the chips offer stays
 * inside the range and bucket counts `api/routes/telemetry.ts` accepts.
 */

const NOW = Date.parse('2026-10-20T12:00:00.000Z')
const WINDOW_6H = chartWindow('6h')
const WINDOW_24H = chartWindow('24h')

/** `MAX_BUCKETS` in `api/routes/telemetry.ts`. */
const ROUTE_MAX_BUCKETS = 288

function bucket(minutesAfterSix: number, over: Partial<TelemetryBucket> = {}): TelemetryBucket {
  const iso = new Date(Date.parse('2026-10-20T06:00:00.000Z') + minutesAfterSix * 60_000).toISOString()
  return { t: iso, min: 18_000, max: 22_000, avg: 20_000, count: 5, manual_count: 0, ...over }
}

function windowOf(buckets: TelemetryBucket[], limits: PhaseThresholds | null = null): TelemetryWindow {
  return { buckets, limits }
}

const LIMITS: PhaseThresholds = {
  air_temp_min_milli: 18_000,
  air_temp_max_milli: 22_000,
  humidity_min_milli: 80_000,
  humidity_max_milli: 92_000,
  co2_max_milli: 1_200_000,
}

describe('window bounds', () => {
  it('offers only windows the telemetry route accepts, at a bucket count it accepts', () => {
    expect(CHART_WINDOWS.map((window) => `${window.key}/${window.bucket}`).sort()).toEqual([
      '24h/15m',
      '6h/5m',
      '7d/1h',
    ])
    for (const window of CHART_WINDOWS) {
      expect(window.rangeMs).toBeLessThanOrEqual(MAX_RANGE_MS)
      // An off-grid clock is the case that matters: `convex/telemetry_ops.ts` refuses
      // `to - from > 7d`, so the emitted span, not the nominal one, has to fit.
      const bounds = windowBounds(window, NOW + 341_000)
      const span = Date.parse(bounds.to) - Date.parse(bounds.from)
      const bucketMs = window.bucket === '15m' ? 900_000 : window.bucket === '1h' ? 3_600_000 : 300_000
      expect(span).toBeLessThanOrEqual(MAX_RANGE_MS)
      expect(Math.ceil(span / bucketMs)).toBeLessThanOrEqual(ROUTE_MAX_BUCKETS)
      expect(chartPoints(window, bounds, windowOf([])).length).toBeLessThanOrEqual(ROUTE_MAX_BUCKETS)
    }
    expect(chartWindow('week').key).toBe(DEFAULT_WINDOW_KEY)
  })

  it('starts the axis on the bucket multiple the server groups by', () => {
    expect(windowBounds(WINDOW_6H, Date.parse('2026-10-20T12:03:20.000Z'))).toEqual({
      from: '2026-10-20T06:05:00.000Z',
      to: '2026-10-20T12:03:20.000Z',
    })
    expect(windowBounds(WINDOW_24H, NOW)).toEqual({
      from: '2026-10-19T12:00:00.000Z',
      to: '2026-10-20T12:00:00.000Z',
    })
  })
})

describe('points on the axis', () => {
  const bounds = windowBounds(WINDOW_6H, NOW)

  it('emits every bucket of the window and leaves the silent ones null', () => {
    const points = chartPoints(WINDOW_6H, bounds, windowOf([bucket(0), bucket(10)]))
    expect(points.length).toBe(73)
    expect(points[0]).toMatchObject({ value: 20_000, manual: 0 })
    expect(points[1]?.value).toBeNull()
    expect(points[1]?.min).toBeNull()
    expect(points[1]?.manual).toBe(0)
    expect(points[2]?.value).toBe(20_000)
    expect(points.at(-1)?.t).toBe(bounds.to)
    expect(hasGaps(points)).toBe(true)
  })

  it('keeps a full axis of holes when the server stayed silent for the whole window', () => {
    const silent = chartPoints(WINDOW_6H, bounds, windowOf([]))
    expect(silent.length).toBe(73)
    expect(silent.every((point) => point.value === null && point.manual === 0)).toBe(true)
    expect(chartPoints(WINDOW_6H, bounds, null)).toEqual([])
  })

  it('labels the axis with the bucket start', () => {
    const points = chartPoints(WINDOW_6H, bounds, windowOf([bucket(0)]))
    expect(points[0]?.label).toBe(formatTime(new Date('2026-10-20T06:00:00.000Z')))
  })

  it('carries the manual count per bucket so the marker and the text both see it', () => {
    const points = chartPoints(
      WINDOW_6H,
      bounds,
      windowOf([bucket(0, { manual_count: 3 }), bucket(10, { manual_count: 1 })]),
    )
    expect(points[0]?.manual).toBe(3)
    expect(manualCount(points)).toBe(4)
  })
})

describe('band from the server limits', () => {
  it('draws the band for the metrics that have thresholds', () => {
    const band = chartBand(LIMITS, 'air_temp')
    expect(band).toEqual({ from: 18_000, to: 22_000, text: `${milliValue(18_000)}°C → ${milliValue(22_000)}°C` })
    expect(chartBand(LIMITS, 'co2')).toMatchObject({ from: null, to: 1_200_000 })
    expect(chartBand(LIMITS, 'co2')?.text).toContain(COPY.common.notAvailable)
  })

  it('gives no band when the server sends none, or the metric has no threshold', () => {
    expect(chartBand(null, 'air_temp')).toBeNull()
    expect(chartBand(LIMITS, 'compost_temp')).toBeNull()
    expect(chartBand(LIMITS, 'fan_speed')).toBeNull()
    expect(
      chartBand({ ...LIMITS, air_temp_min_milli: null, air_temp_max_milli: null }, 'air_temp'),
    ).toBeNull()
  })
})

describe('text equivalent of the chart', () => {
  const bounds = windowBounds(WINDOW_6H, NOW)

  it('quotes the server extremes instead of computing new ones', () => {
    const points = chartPoints(
      WINDOW_6H,
      bounds,
      windowOf([bucket(0, { min: 17_500, max: 21_000 }), bucket(10, { min: 18_000, max: 23_500 })]),
    )
    expect(summaryText('air_temp', points)).toBe(
      `${COPY.metrics.air_temp} ${COPY.chamber.summaryBetween} ${milliValue(17_500)} ${COPY.chamber.summaryAnd} ${milliValue(23_500)} °C`,
    )
  })

  it('says there are no readings rather than inventing a range', () => {
    const points = chartPoints(WINDOW_6H, bounds, windowOf([]))
    expect(summaryText('humidity', points)).toContain(COPY.chamber.noReadings)
  })
})
