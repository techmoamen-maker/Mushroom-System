import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { integerText, kgFromGrams, moneyEgp } from '@/src/lib/format'
import { upsertRecords } from '@/src/lib/data/db'
import { DashboardScreen } from '@/src/screens/Dashboard'
import type { DashboardKpis } from '@/src/hooks/api'
import { installRuntime, jsonResponse, MockServer, teardownRuntime } from './mock-server'
import { renderWithProviders } from './render'
import { asDocs, Authenticated, cycleRow, FARM_COLLECTIONS, farmServer, greenhouseRow } from './farm'

/**
 * PLAN §4.2 and FE-5: the dashboard is a mirror of `GET /dashboard/kpis`. The
 * fixtures below deliberately make the server's margin differ from revenue minus
 * expenses so a client-side sum would be visible in the assertions, and every
 * chamber-dependent read names the one chamber it is allowed to ask about.
 */
function kpisFixture(overrides: Partial<DashboardKpis> = {}): DashboardKpis {
  return {
    from: '2026-10-01',
    to: '2026-10-24',
    revenue_piastres: 120000,
    expenses_piastres: 45000,
    margin_piastres: 60000,
    net_weight_g: 31500,
    be_bp: null,
    cycles: [{ cycle_id: '41', revenue_piastres: 120000, expenses_piastres: 45000, margin_piastres: 75000 }],
    ...overrides,
  }
}

function kpiServer(): MockServer {
  const server = farmServer()
  server.onJson('GET', '/api/dashboard/kpis', { data: kpisFixture() })
  return server
}

function renderDashboard(): void {
  renderWithProviders(
    <Authenticated>
      <DashboardScreen />
    </Authenticated>,
    '/',
  )
}

beforeEach(() => {
  teardownRuntime()
})

describe('dashboard KPIs (§4.2, FE-5)', () => {
  it('shows the server totals untouched and asks no forecast while nothing fruits', async () => {
    const server = kpiServer()
    const { db } = installRuntime('dash-kpis', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))

    renderDashboard()

    expect(await screen.findByText(moneyEgp(60000))).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(120000))).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(45000))).toBeInTheDocument()
    // 120000 − 45000 is what a client sum would have printed instead.
    expect(screen.queryByText(moneyEgp(75000))).toBeNull()
    expect(screen.getByText(kgFromGrams(31500))).toBeInTheDocument()
    // A missing `be_bp` is said out loud, never replaced by a computed guess.
    expect(screen.getByText(COPY.dash.beMissing)).toBeInTheDocument()
    expect(screen.getByText(COPY.dash.noAlerts)).toBeInTheDocument()
    expect(screen.getByText(COPY.dash.forecastNoChamber)).toBeInTheDocument()
    expect(server.countFor('GET', '/api/ai/forecast/harvest')).toBe(0)
    // The window is a query the server answers, not a filter applied to cached rows.
    const kpiCall = server.calls.find((call) => call.path === '/api/dashboard/kpis')
    expect(kpiCall?.search).toContain('from=')
    expect(kpiCall?.search).toContain('to=')
  })

  it('asks the one cropping chamber for its forecast', async () => {
    const server = farmServer()
    server
      .onJson('GET', '/api/dashboard/kpis', { data: kpisFixture() })
      .onJson('GET', '/api/ai/forecast/harvest', {
        data: { kg_24h: 18, kg_48h: 34, basis_days: 5, confidence: 'medium' },
      })
    const { db } = installRuntime('dash-forecast', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow(), greenhouseRow({ id: '13', code: 'GH02' })))
    await upsertRecords(
      db,
      'cycles',
      asDocs(
        cycleRow(),
        cycleRow({ id: '43', greenhouse_id: '13', current_phase: 'harvesting', batch_id: 'GH02-B2026-01' }),
      ),
    )

    renderDashboard()

    expect(await screen.findByText(`${integerText(34)} ${COPY.common.kg}`)).toBeInTheDocument()
    expect(screen.getByText(new RegExp(COPY.dash.confidence.medium))).toBeInTheDocument()
    // The card that names the chamber is the forecast card, not the strip below it.
    const card = screen
      .getByRole('heading', { level: 3, name: `${COPY.dash.forecast48} — ${COPY.dash.forecastFor}` })
      .closest('section')
    expect(card?.textContent ?? '').toContain('GH02')
    expect(server.countFor('GET', '/api/ai/forecast/harvest')).toBe(1)
    const call = server.calls.find((item) => item.path === '/api/ai/forecast/harvest')
    expect(call?.search).toContain('chamber_id=13')
    // §6.4: the forecast is a door to the weigh-in sheet, and it names the batch it forecasts.
    expect(screen.getByRole('link', { name: COPY.harvest.title })).toHaveAttribute(
      'href',
      '/harvest?batch=GH02-B2026-01',
    )
  })

  it('opens the chamber for a deviation and the store for a shortage (§6.4)', async () => {
    const server = farmServer()
    server
      .onJson('GET', '/api/dashboard/kpis', { data: kpisFixture() })
      .onJson('GET', '/api/alerts', {
        data: [
          {
            type: 'env_deviation',
            chamber_id: '12',
            metric: 'air_temp',
            values: [26500, 25000],
            limits: { min: 20000, max: 24000 },
          },
        ],
      })
      .onJson('GET', '/api/inventory/alerts', {
        data: [{ item_id: '5', name: 'كومبوست', qty_on_hand: 4, safety_stock_qty: 10 }],
      })
    const { db } = installRuntime('dash-alerts', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))

    renderDashboard()

    // The feed answers before the Dexie strip does, so the link is waited for rather
    // than assumed — an alert whose chamber is not cached yet is not a dead link.
    const link = await screen.findByRole('link', { name: COPY.dash.openChamber })
    expect(link).toHaveAttribute('href', '/chambers/GH01')
    expect(screen.getByText(COPY.dash.alertEnv)).toBeInTheDocument()
    expect(screen.getByText(COPY.dash.alertStock)).toBeInTheDocument()
    // A shortage names its item, or the row is a warning about nobody.
    expect(screen.getByText('كومبوست')).toBeInTheDocument()
    expect(screen.getByText(`${COPY.dash.stockLeft} 4 / ${COPY.dash.stockSafety} 10`)).toBeInTheDocument()
    // §6.4: `/inventory` exists now, so the shortage row is a door, not a dead end.
    expect(screen.getByRole('link', { name: COPY.dash.openInventory })).toHaveAttribute('href', '/inventory')
  })

  it('re-reads the alert feed once a minute, but only while the screen is up (§6.4)', async () => {
    const server = kpiServer()
    installRuntime('dash-poll', server, FARM_COLLECTIONS)

    // The clock is swapped before the screen mounts: an interval created on the real
    // timer is invisible to the fake one, and the poll would never be reachable.
    const tick = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    }

    vi.useFakeTimers()
    try {
      renderDashboard()
      await tick(1)
      expect(screen.getByText(COPY.dash.noAlerts)).toBeInTheDocument()
      expect(server.countFor('GET', '/api/alerts')).toBe(1)

      await tick(60_000)
      expect(server.countFor('GET', '/api/alerts')).toBe(2)

      // In a pocket the phone stops asking: a background tab burns a farm's data plan.
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      await tick(180_000)
      expect(server.countFor('GET', '/api/alerts')).toBe(2)

      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      await tick(60_000)
      expect(server.countFor('GET', '/api/alerts')).toBe(3)
    } finally {
      vi.useRealTimers()
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    }
  })

  it('says a failed KPI read failed and reloads on the retry button', async () => {
    const server = farmServer()
    let failed = true
    server.on('GET', '/api/dashboard/kpis', () => {
      if (failed) {
        failed = false
        return jsonResponse(
          { error: { code: 'INTERNAL', message: 'الخدمة مش راضية دلوقتي', retryable: true, correlation_id: 'corr-1' } },
          500,
        )
      }
      return jsonResponse({ data: kpisFixture() })
    })
    const { db } = installRuntime('dash-error', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))

    renderDashboard()

    expect(await screen.findByText(COPY.states.errorGeneric)).toBeInTheDocument()
    // The server's own Arabic plus the trace id, in one sentence (FE-4).
    expect(screen.getByText(/الخدمة مش راضية دلوقتي/)).toBeInTheDocument()
    expect(screen.getByText('corr-1')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.common.retry }))

    expect(await screen.findByText(moneyEgp(60000))).toBeInTheDocument()
    expect(screen.queryByText(COPY.states.errorGeneric)).toBeNull()
    expect(server.countFor('GET', '/api/dashboard/kpis')).toBe(2)
  })
})
