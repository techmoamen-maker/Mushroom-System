import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { upsertRecords } from '@/src/lib/data/db'
import { ChambersScreen } from '@/src/screens/Chambers'
import { ChamberProfileScreen } from '@/src/screens/ChamberProfile'
import { ToastHost } from '@/src/components/primitives/Toast'
import { installRuntime, teardownRuntime } from './mock-server'
import { renderWithProviders } from './render'
import {
  asDocs,
  Authenticated,
  cycleRow,
  FARM_COLLECTIONS,
  farmServer,
  greenhouseRow,
} from './farm'

/**
 * PLAN §4.3–4.4: the board is the `greenhouses` cache with its status derived from
 * the cycle inside each chamber, and the profile reads `GET /chambers/by-code`.
 * No temperature is pulled per card, and no chart is promised before F3.
 */
function rowBy(nodes: HTMLElement[], text: string): HTMLElement | undefined {
  return nodes.find((node) => (node.textContent ?? '').includes(text))
}

function renderChamberAt(code: string): void {
  renderWithProviders(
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

beforeEach(() => {
  teardownRuntime()
})

describe('chamber board (§4.3)', () => {
  it('derives each card state from the cached cycle and reads nothing from the server', async () => {
    const server = farmServer()
    const { db } = installRuntime('chambers-board', server, FARM_COLLECTIONS)
    await upsertRecords(
      db,
      'greenhouses',
      asDocs(greenhouseRow(), greenhouseRow({ id: '13', code: 'GH02', name: 'الصوبة التانية', shelf_area_cm2: 180000 })),
    )
    await upsertRecords(db, 'cycles', asDocs(cycleRow({ current_phase: 'casing' })))

    renderWithProviders(<ChambersScreen />, '/chambers')

    const cards = await screen.findAllByRole('listitem')
    expect(cards).toHaveLength(2)
    // Board order is the chamber code, so the layout does not jump between syncs.
    expect(cards[0]?.textContent).toContain('GH01')
    expect(cards[1]?.textContent).toContain('GH02')

    const busy = rowBy(cards, 'GH01')
    const free = rowBy(cards, 'GH02')
    expect(busy?.querySelector('[data-chamber-state="casing"]')).not.toBeNull()
    expect(busy?.textContent).toContain(COPY.chamberStates.casing)
    expect(busy?.textContent).toContain('GH01-B2026-05')
    expect(free?.querySelector('[data-chamber-state="idle"]')).not.toBeNull()
    expect(free?.textContent).toContain(COPY.chamber.noCycle)
    expect(busy?.querySelector('bdi')).toHaveAttribute('dir', 'ltr')

    expect(server.calls).toHaveLength(0)
  })

  it('says what to do when the farm has no chambers yet', async () => {
    const server = farmServer()
    installRuntime('chambers-empty', server, FARM_COLLECTIONS)

    renderWithProviders(<ChambersScreen />, '/chambers')

    expect(await screen.findByText(COPY.chamber.empty)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: COPY.common.refresh })).toBeEnabled()
  })
})

describe('chamber profile (§4.4)', () => {
  it('shows the server chamber, its deviation and only the legal phase step', async () => {
    const server = farmServer()
    server
      .onJson('GET', '/api/chambers/by-code/GH01', {
        data: { chamber: greenhouseRow(), active_cycle: cycleRow({ current_phase: 'casing' }) },
      })
      .onJson('GET', '/api/chambers/12/telemetry', { buckets: [], limits: null })
      .onJson('GET', '/api/cycles/41/schedule', { data: { phases: [], next_alert_at: null } })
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
      .onJson('POST', '/api/cycles/41/phase', { data: cycleRow({ current_phase: 'pinning', rev: 4 }) })
    installRuntime('chambers-profile', server, FARM_COLLECTIONS)

    renderChamberAt('GH01')

    const heading = await screen.findByRole('heading', { level: 1, name: 'GH01' })
    expect(heading.querySelector('bdi')).toHaveAttribute('dir', 'ltr')
    expect(screen.getByText(COPY.chamberStates.casing, { selector: '[data-chamber-state]' })).toBeInTheDocument()

    // The deviation feed only opens once the chamber read succeeded.
    expect(await screen.findByText(COPY.dash.alertEnv)).toBeInTheDocument()
    expect(screen.getByText(/26\.5/)).toBeInTheDocument()

    const user = userEvent.setup()
    // §4.4 splits the screen into tabs: the cycle and its phase control live behind one.
    expect(server.countFor('GET', '/api/cycles/41/schedule')).toBe(0)
    await user.click(screen.getByRole('tab', { name: COPY.chamber.cycleTab }))
    expect(screen.getByRole('link', { name: COPY.chamber.openCycle })).toBeInTheDocument()
    await waitFor(() => expect(server.countFor('GET', '/api/cycles/41/schedule')).toBe(1))

    const pinning = await screen.findByRole('button', { name: COPY.phases.pinning })
    expect(pinning).toBeEnabled()
    expect(screen.getByRole('button', { name: COPY.phases.harvesting })).toBeDisabled()
    await user.click(pinning)

    expect(await screen.findByText(COPY.chamber.phaseChanged)).toBeInTheDocument()
    await waitFor(() => expect(server.countFor('POST', '/api/cycles/41/phase')).toBe(1))
  })

  it('surfaces a refused chamber read instead of an empty screen', async () => {
    const server = farmServer()
    installRuntime('chambers-missing', server, FARM_COLLECTIONS)

    renderChamberAt('GH99')

    expect(await screen.findByText(COPY.states.errorGeneric)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: COPY.common.retry })).toBeEnabled()
    await waitFor(() => expect(server.countFor('GET', '/api/chambers/by-code/GH99')).toBe(1))
  })
})
