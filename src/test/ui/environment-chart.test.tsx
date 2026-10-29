import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { milliValue } from '@/src/lib/format'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import { ChartCard } from '@/src/components/primitives/ChartCard'
import EnvironmentChart from '@/src/components/EnvironmentChart'
import { chartBand, chartPoints, chartWindow, windowBounds } from '@/src/lib/telemetryChart'
import type { PhaseThresholds } from '@/src/lib/data/schema/group-identity'
import type { TelemetryBucket } from '@/src/hooks/api'

/**
 * PLAN §5 rendering. The data model is proved in `telemetry-chart.test.ts`; what is
 * proved here is that the plot draws what the model says: a silent bucket breaks the
 * line instead of dropping to zero, a manual bucket gets its own marker, and the band
 * comes from the server's `limits`.
 *
 * `size` is fixed because jsdom has no ResizeObserver, so a measured container would
 * render nothing at all.
 */

const END = Date.parse('2026-10-20T12:00:00.000Z')
const WINDOW = chartWindow('24h')
const BOUNDS = windowBounds(WINDOW, END)

const LIMITS: PhaseThresholds = {
  air_temp_min_milli: 18_000,
  air_temp_max_milli: 22_000,
  humidity_min_milli: 80_000,
  humidity_max_milli: 92_000,
  co2_max_milli: 1_200_000,
}

/** Offsets count back from the end of the window, so every bucket lands on the axis. */
function bucket(minutesBeforeEnd: number, over: Partial<TelemetryBucket> = {}): TelemetryBucket {
  return {
    t: new Date(END - minutesBeforeEnd * 60_000).toISOString(),
    min: 19_000,
    max: 21_000,
    avg: 20_000,
    count: 4,
    manual_count: 0,
    ...over,
  }
}

function renderChart(buckets: TelemetryBucket[], metric: 'air_temp' | 'compost_temp' = 'air_temp'): HTMLElement {
  const limits = metric === 'air_temp' ? LIMITS : null
  const points = chartPoints(WINDOW, BOUNDS, { buckets, limits })
  const { container } = render(
    <EnvironmentChart
      metric={metric}
      points={points}
      band={chartBand(limits, metric)}
      size={{ width: 640, height: 260 }}
    />,
  )
  return container
}

/** recharts draws each contiguous run as its own subpath, so `M` counts the runs. */
function linePaths(container: HTMLElement): string {
  return Array.from(container.querySelectorAll('.recharts-line path'))
    .map((path) => path.getAttribute('d') ?? '')
    .join('')
}

describe('the environment plot', () => {
  it('breaks the line at a silent bucket instead of falling to zero', () => {
    const container = renderChart([bucket(45), bucket(0)])
    expect((linePaths(container).match(/M/g) ?? []).length).toBe(2)
    expect(container.querySelector('[role="img"]')).toHaveAccessibleName(
      `${COPY.metrics.air_temp} ${COPY.chamber.summaryBetween} ${milliValue(19_000)} ${COPY.chamber.summaryAnd} ${milliValue(21_000)} °C`,
    )
  })

  it('keeps one unbroken run when the buckets are neighbours', () => {
    const container = renderChart([bucket(15), bucket(0)])
    expect((linePaths(container).match(/M/g) ?? []).length).toBe(1)
  })

  it('marks a bucket that holds a manual reading, and only that one', () => {
    const container = renderChart([bucket(15, { manual_count: 2 }), bucket(0)])
    const marks = container.querySelectorAll('[data-manual]')
    expect(marks).toHaveLength(1)
    expect(marks[0]).toHaveAttribute('data-manual', '2')
    expect(marks[0]?.querySelector('title')?.textContent).toBe(`${COPY.chamber.manualMarker} (2)`)
  })

  it('draws the allowed band from the limits the server sent', () => {
    const container = renderChart([bucket(0)])
    const rect = container.querySelector('.recharts-reference-area path')
    expect(rect).not.toBeNull()
    expect(rect).toHaveAttribute('y1', '18000')
    expect(rect).toHaveAttribute('y2', '22000')
    expect(rect).toHaveAttribute('fill', 'var(--color-chart-band)')
  })

  it('draws the axis in formatted value_milli, inside a left-to-right canvas', () => {
    const container = renderChart([bucket(0)])
    expect(container.querySelector('[dir="ltr"]')).not.toBeNull()
    const ticks = Array.from(container.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')).map(
      (tick) => tick.textContent ?? '',
    )
    expect(ticks.length).toBeGreaterThan(0)
    expect(ticks.every((tick) => /^\d+(\.\d+)?$/.test(tick))).toBe(true)
  })

  it('gives no band at all when the metric has no thresholds', () => {
    const container = renderChart([bucket(0)], 'compost_temp')
    expect(container.querySelector('.recharts-reference-area')).toBeNull()
    expect(container.querySelector('.recharts-reference-line')).toBeNull()
  })
})

describe('the five read states (§2.3)', () => {
  const points = chartPoints(WINDOW, BOUNDS, { buckets: [bucket(0)], limits: LIMITS })
  const plot = <EnvironmentChart metric="air_temp" points={points} band={null} size={{ width: 640, height: 260 }} />

  it('shows a skeleton and no axis while the window is being fetched', () => {
    const { container } = render(
      <ChartCard title={COPY.chamber.chartTab} status="loading" onRetry={() => undefined}>
        {plot}
      </ChartCard>,
    )
    expect(container.querySelector('.recharts-line')).toBeNull()
    expect(container.querySelectorAll('.animate-shimmer')).toHaveLength(12)
  })

  it('keeps a silent window as text, never a flat line at zero', () => {
    const { container } = render(
      <ChartCard title={COPY.chamber.chartTab} status="empty" onRetry={() => undefined}>
        {plot}
      </ChartCard>,
    )
    expect(screen.getByText(COPY.chamber.noReadings)).toBeInTheDocument()
    expect(container.querySelector('.recharts-line')).toBeNull()
  })

  it('offers a retry when the read failed', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    render(
      <ChartCard title={COPY.chamber.chartTab} status="error" error={null} onRetry={onRetry}>
        {plot}
      </ChartCard>,
    )
    await user.click(screen.getByRole('button', { name: COPY.common.retry }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('calls an unreachable server what it is, instead of an empty chamber', () => {
    render(
      <ChartCard
        title={COPY.chamber.chartTab}
        status="offline"
        error={new ClientError({ code: NETWORK_ERROR_CODE, message: 'network', status: 0, retryable: true })}
        onRetry={() => undefined}
      >
        {plot}
      </ChartCard>,
    )
    expect(screen.getByText(COPY.states.offlineBanner)).toBeInTheDocument()
    expect(screen.queryByText(COPY.chamber.noReadings)).toBeNull()
  })
})
