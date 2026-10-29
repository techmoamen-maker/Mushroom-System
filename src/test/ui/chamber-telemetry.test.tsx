import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor, type RenderResult } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { milliValue } from '@/src/lib/format'
import { ChamberProfileScreen } from '@/src/screens/ChamberProfile'
import { ToastHost } from '@/src/components/primitives/Toast'
import type { PhaseThresholds } from '@/src/lib/data/schema/group-identity'
import { errorResponse, installRuntime, teardownRuntime, type MockCall, type MockServer } from './mock-server'
import { renderWithProviders } from './render'
import { Authenticated, cycleRow, FARM_COLLECTIONS, farmServer, greenhouseRow, requiredLabel } from './farm'

/**
 * PLAN §4.4 + §5 at the screen boundary: the tab strip decides which reads happen,
 * the chart asks for exactly the window its chips show, and a manual reading either
 * goes to the server or is refused — never parked as a row nothing can deliver.
 *
 * The plot itself is proved in `environment-chart.test.tsx`; here recharts is not
 * what matters, so the assertions are on the request, the Arabic text and the states.
 */

const LIMITS: PhaseThresholds = {
  air_temp_min_milli: 18_000,
  air_temp_max_milli: 22_000,
  humidity_min_milli: 80_000,
  humidity_max_milli: 92_000,
  co2_max_milli: 1_200_000,
}

const FIFTEEN_MS = 15 * 60 * 1000
const TELEMETRY = '/api/chambers/12/telemetry'

/** Bucket instants are relative to the wall clock: the panel's window is `now − 24h`. */
function at(minutesBeforeEnd: number): string {
  return new Date(Math.floor(Date.now() / FIFTEEN_MS) * FIFTEEN_MS - minutesBeforeEnd * 60_000).toISOString()
}

function profileServer(): MockServer {
  const server = farmServer()
  server.onJson('GET', '/api/chambers/by-code/GH01', {
    data: { chamber: greenhouseRow(), active_cycle: cycleRow({ current_phase: 'casing' }) },
  })
  return server
}

function withBuckets(server: MockServer, buckets: unknown[], limits: PhaseThresholds | null): MockServer {
  return server.onJson('GET', TELEMETRY, { buckets, limits })
}

function renderChamberAt(code: string): RenderResult {
  return renderWithProviders(
    <>
      <Authenticated>
        <Routes>
          <Route path="/chambers/:code" element={<ChamberProfileScreen />} />
        </Routes>
      </Authenticated>
      <ToastHost />
    </>,
    `/chambers/${code}`,
  )
}

function lastCall(server: MockServer, method: string, path: string): MockCall | undefined {
  return [...server.calls].reverse().find((call) => call.method === method && call.path === path)
}

function searchOf(server: MockServer, method: string, path: string): URLSearchParams {
  return new URLSearchParams(lastCall(server, method, path)?.search ?? '')
}

type User = Awaited<ReturnType<typeof userEvent.setup>>

async function openTab(user: User, name: string): Promise<void> {
  await user.click(screen.getByRole('tab', { name }))
}

beforeEach(() => {
  teardownRuntime()
})

describe('the chart tab (§5)', () => {
  it('asks for the default day window and says what the server sent', async () => {
    const server = withBuckets(profileServer(), [
      { t: at(30), min: 19_000, max: 21_000, avg: 20_000, count: 4, manual_count: 0 },
      { t: at(0), min: 19_500, max: 22_500, avg: 21_000, count: 3, manual_count: 2 },
    ], LIMITS)
    installRuntime('telemetry-default', server, FARM_COLLECTIONS)
    const { container } = renderChamberAt('GH01')

    const tab = await screen.findByRole('tab', { name: COPY.chamber.chartTab })
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: COPY.chamber.window24h })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: COPY.metrics.air_temp })).toHaveAttribute('aria-pressed', 'true')

    await waitFor(() => expect(server.countFor('GET', TELEMETRY)).toBe(1))
    const search = searchOf(server, 'GET', TELEMETRY)
    expect(search.get('metric')).toBe('air_temp')
    expect(search.get('bucket')).toBe('15m')
    // The route ceiling is 24 h, so the panel must never ask for more than it.
    expect(Date.parse(search.get('to') ?? '') - Date.parse(search.get('from') ?? '')).toBeLessThanOrEqual(24 * 3_600_000)

    expect(screen.getByText(COPY.chamber.gapsMean)).toBeInTheDocument()
    expect(screen.getByText(COPY.chamber.liveNote)).toBeInTheDocument()
    const bandLine = screen.getByText(new RegExp(`^${COPY.chamber.bandLabel}`))
    expect(bandLine).toHaveTextContent(`${milliValue(18_000)}°C → ${milliValue(22_000)}°C`)
    expect(screen.getByText(`${COPY.chamber.manualMarker} (2)`)).toBeInTheDocument()

    // The text equivalent of the plot, in the polite live region the chart has no part in.
    await waitFor(() =>
      expect(container.querySelector('p[aria-live="polite"]')?.textContent).toBe(
        `${COPY.metrics.air_temp} ${COPY.chamber.summaryBetween} ${milliValue(19_000)} ${COPY.chamber.summaryAnd} ${milliValue(22_500)} °C`,
      ),
    )
  })

  it('switches the window and the metric, one new request per switch', async () => {
    const user = userEvent.setup()
    const server = withBuckets(profileServer(), [], null)
    installRuntime('telemetry-switch', server, FARM_COLLECTIONS)
    renderChamberAt('GH01')

    await screen.findByRole('tab', { name: COPY.chamber.chartTab })
    await waitFor(() => expect(server.countFor('GET', TELEMETRY)).toBe(1))

    await user.click(screen.getByRole('button', { name: COPY.chamber.window6h }))
    await waitFor(() => expect(server.countFor('GET', TELEMETRY)).toBe(2))
    expect(searchOf(server, 'GET', TELEMETRY).get('bucket')).toBe('5m')

    await user.click(screen.getByRole('button', { name: COPY.metrics.co2 }))
    await waitFor(() => expect(server.countFor('GET', TELEMETRY)).toBe(3))
    expect(searchOf(server, 'GET', TELEMETRY).get('metric')).toBe('co2')
    // A metric with no thresholds in the payload gets no band, not a made-up one.
    expect(screen.queryByText(new RegExp(`^${COPY.chamber.bandLabel}`))).toBeNull()
  })

  it('says there is nothing to draw when the window is silent, instead of a flat line', async () => {
    const server = withBuckets(profileServer(), [], null)
    installRuntime('telemetry-empty', server, FARM_COLLECTIONS)
    const { container } = renderChamberAt('GH01')

    expect(await screen.findByText(COPY.chamber.noReadings)).toBeInTheDocument()
    await waitFor(() =>
      expect(container.querySelector('p[aria-live="polite"]')?.textContent).toBe(
        `${COPY.metrics.air_temp} — ${COPY.chamber.noReadings}`,
      ),
    )
    expect(container.querySelector('.recharts-surface')).toBeNull()
    // Nothing failed, so nothing may offer a retry.
    expect(screen.queryByRole('button', { name: COPY.common.retry })).toBeNull()
  })

  it('names a failed window read and asks again when told to', async () => {
    const user = userEvent.setup()
    const server = profileServer()
    server.on('GET', TELEMETRY, () => errorResponse('INTERNAL_ERROR', 'السيرفر مش ردان', 500, { retryable: true }))
    installRuntime('telemetry-error', server, FARM_COLLECTIONS)
    renderChamberAt('GH01')

    // The server's own Arabic message, which the error node splits with the trace id.
    const failure = await screen.findByText(/السيرفر مش ردان/)
    expect(failure).toHaveTextContent('corr-test')
    expect(screen.queryByText(COPY.chamber.noReadings)).toBeNull()

    await user.click(screen.getByRole('button', { name: COPY.common.retry }))
    await waitFor(() => expect(server.countFor('GET', TELEMETRY)).toBe(2))
  })

  it('moves the selection with the arrows, right-to-left first', async () => {
    const user = userEvent.setup()
    const server = withBuckets(profileServer(), [], null)
    installRuntime('telemetry-keys', server, FARM_COLLECTIONS)
    renderChamberAt('GH01')

    const chart = await screen.findByRole('tab', { name: COPY.chamber.chartTab })
    await user.click(chart)
    // In a right-to-left strip the next tab sits to the left.
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: COPY.chamber.cycleTab })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowRight}')
    expect(chart).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: COPY.chamber.manualTab })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('the cycle tab (§4.4)', () => {
  it('counts the days and only then fetches the schedule', async () => {
    const user = userEvent.setup()
    const server = withBuckets(profileServer(), [], null)
    server.onJson('GET', '/api/cycles/41/schedule', {
      data: {
        phases: [{ phase: 'incubation', start_date: '2026-10-01', end_date: '2026-11-02', source: 'template' }],
        next_alert_at: null,
      },
    })
    installRuntime('telemetry-cycle', server, FARM_COLLECTIONS)
    renderChamberAt('GH01')

    await screen.findByRole('tab', { name: COPY.chamber.chartTab })
    expect(server.countFor('GET', '/api/cycles/41/schedule')).toBe(0)
    expect(screen.queryByText(COPY.chamber.openCycle)).toBeNull()

    await openTab(user, COPY.chamber.cycleTab)
    // 2026-10-01 → 2026-11-02 inclusive is 33 days: the end is the server's plan, only the
    // day count reads the clock, and it is presentation, never a business number.
    expect(await screen.findByText(new RegExp(`^${COPY.chamber.currentDay} \\d+ ${COPY.chamber.ofDays} 33$`)))
      .toBeInTheDocument()
    expect(screen.getByRole('link', { name: COPY.chamber.openCycle })).toHaveAttribute('href', '/cycles/41')
    await waitFor(() => expect(server.countFor('GET', '/api/cycles/41/schedule')).toBe(1))
  })
})

describe('the manual reading tab (§4.4)', () => {
  function manualServer(quality: 'ok' | 'suspect' | 'out_of_range' = 'ok'): MockServer {
    const server = withBuckets(profileServer(), [], null)
    server.onJson('POST', '/api/telemetry/manual', {
      data: {
        id: '900-1',
        chamber_id: '12',
        cycle_id: '41',
        metric: 'compost_temp',
        depth_cm: 20,
        value_milli: 21_500,
        unit: '°C',
        source: 'manual',
        is_manual_override: true,
        device_id: null,
        recorded_at: '2026-10-20T12:00:00.000Z',
        received_at: '2026-10-20T12:00:01.000Z',
        quality,
        ingest_batch_id: 'batch-1',
      },
    })
    return server
  }

  async function openManualForm(): Promise<User> {
    const user = userEvent.setup()
    renderChamberAt('GH01')
    await screen.findByRole('tab', { name: COPY.chamber.chartTab })
    await openTab(user, COPY.chamber.manualTab)
    await screen.findByText(COPY.chamber.recordManual)
    return user
  }

  it('refuses a compost reading with no depth, then sends the depth with it', async () => {
    const server = manualServer()
    installRuntime('manual-depth', server, FARM_COLLECTIONS)
    const user = await openManualForm()

    await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.chamber.metric)), 'compost_temp')
    expect(screen.getByRole('group', { name: requiredLabel(COPY.chamber.depth) })).toBeInTheDocument()
    await user.type(screen.getByLabelText(requiredLabel(COPY.chamber.value)), '21.5')
    await user.click(screen.getByRole('button', { name: COPY.chamber.record }))

    expect(await screen.findByRole('alert')).toHaveTextContent(COPY.chamber.depthRequired)
    expect(server.countFor('POST', '/api/telemetry/manual')).toBe(0)

    await user.click(screen.getByRole('button', { name: `20 ${COPY.chamber.depthUnit}` }))
    expect(screen.getByRole('button', { name: `20 ${COPY.chamber.depthUnit}` })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: COPY.chamber.record }))

    await waitFor(() => expect(server.countFor('POST', '/api/telemetry/manual')).toBe(1))
    const body = lastCall(server, 'POST', '/api/telemetry/manual')?.body as Record<string, unknown>
    expect(body).toMatchObject({ chamber_id: '12', metric: 'compost_temp', value_milli: 21_500, depth_cm: 20 })
    // The route needs a timestamp, so the client sends one rather than letting the row be void.
    expect(typeof body.recorded_at).toBe('string')
    expect(screen.queryByRole('alert')).toBeNull()

    expect(await screen.findByText(COPY.chamber.manualDone)).toBeInTheDocument()
    expect(await screen.findByText(new RegExp(`^${COPY.chamber.recordedAt}`))).toBeInTheDocument()
    expect(screen.queryByText(COPY.chamber.suspectReading)).toBeNull()
  })

  it('repeats the server quality tag instead of hiding it', async () => {
    const server = manualServer('suspect')
    installRuntime('manual-suspect', server, FARM_COLLECTIONS)
    const user = await openManualForm()

    await user.type(screen.getByLabelText(requiredLabel(COPY.chamber.value)), '21.5')
    await user.click(screen.getByRole('button', { name: COPY.chamber.record }))

    expect(await screen.findByText(COPY.chamber.suspectReading)).toBeInTheDocument()
    await waitFor(() => expect(server.countFor('POST', '/api/telemetry/manual')).toBe(1))
  })

  it('refuses to record with no connection, because nothing could deliver it later', async () => {
    const server = manualServer()
    const { runtime } = installRuntime('manual-offline', server, FARM_COLLECTIONS)
    const user = await openManualForm()
    await user.type(screen.getByLabelText(requiredLabel(COPY.chamber.value)), '21.5')

    server.offline = true
    // The sign-in pull can still be in flight and `refresh` ignores a second call while
    // one runs, so the drop is retried until a pass actually sees it.
    await waitFor(async () => {
      await runtime.refresh({ silent: true })
      expect(runtime.sync.get().reachable).toBe(false)
    })

    await user.click(screen.getByRole('button', { name: COPY.chamber.record }))

    expect(await screen.findByText(COPY.chamber.manualNeedsConnection)).toBeInTheDocument()
    expect(screen.queryByText(COPY.chamber.manualDone)).toBeNull()
    expect(server.countFor('POST', '/api/telemetry/manual')).toBe(0)
  })
})
