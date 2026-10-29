import { Suspense, lazy, useEffect, useState } from 'react'
import { COPY } from '@/src/lib/i18n'
import { formatTime } from '@/src/lib/format'
import type { SensorMetric } from '@/src/lib/data/schema/conventions'
import {
  CHART_METRICS,
  CHART_WINDOWS,
  DEFAULT_WINDOW_KEY,
  chartBand,
  chartPoints,
  chartWindow,
  manualCount,
  summaryText,
  windowBounds,
} from '@/src/lib/telemetryChart'
import type { ChartPoint } from '@/src/lib/telemetryChart'
import type { ChartOption } from '@/src/components/primitives/ChartCard'
import { fetchTelemetry } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { Bdi } from '@/src/components/Bdi'
import { ChartCard } from '@/src/components/primitives/ChartCard'

/**
 * PLAN §5 — the chamber's environment chart. Telemetry is a direct API read (FE-3):
 * readings are append-only server rows, never a Dexie collection, so an offline
 * device shows the last window it fetched and says so.
 *
 * The plot is the lazily loaded half of the chart boundary: recharts enters the
 * bundle through `EnvironmentChart` and nowhere else. Everything here is state and
 * request plumbing, plus the Arabic text that stays outside the `dir="ltr"` canvas.
 */

const EnvironmentChart = lazy(() => import('@/src/components/EnvironmentChart'))

/** §5 live tail: at most one new window a minute, and not while the tab is hidden. */
const LIVE_TAIL_MS = 60_000

const WINDOW_OPTIONS: ChartOption[] = CHART_WINDOWS.map((window) => ({
  value: window.key,
  label: window.label,
}))

const METRIC_OPTIONS: ChartOption[] = CHART_METRICS.map((metric) => ({
  value: metric,
  label: COPY.metrics[metric],
}))

/** The newest reading the device actually has, or null when the window was silent. */
function lastSeen(points: readonly ChartPoint[]): string | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const point = points[index]
    if (point !== undefined && point.value !== null) {
      return point.t
    }
  }
  return null
}

export interface EnvironmentPanelProps {
  chamberId: string
}

export function EnvironmentPanel({ chamberId }: EnvironmentPanelProps): React.JSX.Element {
  const snapshot = useSyncSnapshot()
  const [windowKey, setWindowKey] = useState(DEFAULT_WINDOW_KEY)
  const [metric, setMetric] = useState<SensorMetric>('air_temp')
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => {
      // A hidden tab re-draws nothing, so the tail waits for the farmer to come back.
      if (!document.hidden) {
        setNowMs(Date.now())
      }
    }, LIVE_TAIL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [])

  const chart = chartWindow(windowKey)
  const bounds = windowBounds(chart, nowMs)
  const telemetry = useApiResource(
    (api) => fetchTelemetry(api, { chamberId, metric, bucket: chart.bucket, ...bounds }),
    [chamberId, metric, chart.bucket, bounds.from, bounds.to],
    { isEmpty: (data) => data.buckets.length === 0 },
  )

  const points = chartPoints(chart, bounds, telemetry.data)
  const band = chartBand(telemetry.data?.limits ?? null, metric)
  const manual = manualCount(points)
  const seen = lastSeen(points)

  return (
    <div className="flex flex-col gap-3">
      <ChartCard
        title={COPY.chamber.chartTab}
        status={telemetry.status}
        windows={WINDOW_OPTIONS}
        activeWindow={windowKey}
        onWindowChange={setWindowKey}
        buckets={METRIC_OPTIONS}
        activeBucket={metric}
        onBucketChange={(value) => {
          const picked = CHART_METRICS.find((candidate) => candidate === value)
          if (picked !== undefined) {
            setMetric(picked)
          }
        }}
        error={telemetry.error}
        onRetry={telemetry.reload}
        note={
          <>
            <p>{COPY.chamber.gapsMean}</p>
            <p>{COPY.chamber.liveNote}</p>
            {band === null ? null : (
              <p>
                {`${COPY.chamber.bandLabel}: `}
                <Bdi>{band.text}</Bdi>
              </p>
            )}
            {manual === 0 ? null : <p>{`${COPY.chamber.manualMarker} (${manual})`}</p>}
          </>
        }
      >
        <Suspense fallback={null}>
          <EnvironmentChart metric={metric} points={points} band={band} />
        </Suspense>
      </ChartCard>

      <p aria-live="polite" className="text-sm text-ink-2">
        {telemetry.status === 'loading' ? '' : summaryText(metric, points)}
      </p>

      {snapshot.reachable ? null : (
        <p role="status" className="rounded-[var(--radius-field)] bg-info-soft px-3 py-2 text-sm font-semibold text-info">
          {seen === null
            ? COPY.common.offlineCached
            : `${COPY.common.offlineCached} — ${COPY.chamber.lastReading} ${formatTime(seen)}`}
        </p>
      )}
    </div>
  )
}
