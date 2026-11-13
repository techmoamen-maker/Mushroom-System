import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '@/src/App'
import { COPY } from '@/src/lib/i18n'
import { getMeta, setMeta, upsertRecords } from '@/src/lib/data/db'
import { ScanScreen } from '@/src/screens/Scan'
import { ChamberDeepLinkScreen, CycleDeepLinkScreen } from '@/src/screens/QrRoutes'
import { HarvestScreen } from '@/src/screens/Harvest'
import { ToastHost } from '@/src/components/primitives/Toast'
import { installRuntime, jsonResponse, teardownRuntime, type MockServer, type TestRuntime } from './mock-server'
import { loginResponse, OWNER_USER, renderWithProviders } from './render'
import { devPinFor } from '../../../api/lib/dev-pins'

const OWNER_PIN = devPinFor('1')
import {
  asDoc,
  asDocs,
  Authenticated,
  cycleRow,
  FARM_COLLECTIONS,
  farmServer,
  greenhouseRow,
  HARVEST_COLLECTIONS,
} from './farm'

/**
 * PLAN §4.28/§6.2 and the §8 matrix row "Deep link return". A sticker is read by a
 * stranger in a doorway, so the chain that matters is the whole one: the code the camera
 * or the keyboard produced, the route it becomes, the server's answer, and the screen the
 * farmer finally stands on — with the cycle already picked.
 */

const BATCH = 'GH01-B2026-05'

function Landed(): React.JSX.Element {
  const location = useLocation()
  return <p>{`landed:${location.pathname}${location.search}`}</p>
}

function stickerServer(): MockServer {
  return farmServer(FARM_COLLECTIONS)
    .onJson('GET', '/api/chambers/by-code/GH01', {
      data: { chamber: asDoc(greenhouseRow()), active_cycle: null },
    })
    .onJson('GET', `/api/cycles/by-batch/${BATCH}`, { data: asDoc(cycleRow({ current_phase: 'harvesting' })) })
}

function renderSticker(route: string, user = OWNER_USER): void {
  renderWithProviders(
    <>
      <Authenticated user={user}>
        <Routes>
          <Route path="/scan" element={<ScanScreen />} />
          <Route path="/r/c/:code" element={<ChamberDeepLinkScreen />} />
          <Route path="/r/b/:batchId" element={<CycleDeepLinkScreen />} />
          <Route path="/chambers" element={<Landed />} />
          <Route path="/chambers/:code" element={<Landed />} />
          <Route path="/harvest" element={<HarvestScreen />} />
        </Routes>
      </Authenticated>
      <ToastHost />
    </>,
    route,
  )
}

async function seedStickerFarm({ db }: TestRuntime): Promise<void> {
  await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
  await upsertRecords(
    db,
    'cycles',
    asDocs(cycleRow({ batch_id: BATCH, current_phase: 'harvesting', status: 'active' })),
  )
}

/**
 * `Authenticated` logs in on mount and renders nothing until the session lands, so every
 * first query on a mounted route has to be a `find*`.
 */
async function typeCode(user: ReturnType<typeof userEvent.setup>, code: string): Promise<void> {
  await user.type(await screen.findByLabelText(COPY.qr.manualCode), code)
  await user.click(screen.getByRole('button', { name: COPY.qr.go }))
}

beforeEach(() => {
  teardownRuntime()
})

describe('/scan → /r/… (§6.2)', () => {
  it('opens the chamber the sticker names, through the server’s own answer', async () => {
    const server = stickerServer()
    const harness = installRuntime('qr-chamber', server, FARM_COLLECTIONS)
    await seedStickerFarm(harness)
    const user = userEvent.setup()
    renderSticker('/scan')

    await typeCode(user, 'GH01')

    expect(await screen.findByText('landed:/chambers/GH01')).toBeInTheDocument()
    // The code is remembered for the next walk down the same corridor (§6.2 quick-pick).
    expect(JSON.parse((await getMeta(harness.db, 'qr_recent_codes')) ?? '[]')).toEqual(['GH01'])
  })

  it('hands a batch sticker to the weigh-in sheet with the cycle already picked', async () => {
    const server = stickerServer()
    const harness = installRuntime('qr-batch', server, FARM_COLLECTIONS)
    await seedStickerFarm(harness)
    const user = userEvent.setup()
    renderSticker('/scan')

    await typeCode(user, BATCH)

    // The chips render in the commit that reads the cached cycles and the `?batch=` preselect
    // applies in the effect one commit later (Harvest.tsx:260), so asking for the button by name
    // and then checking its state can observe the unpressed frame. The query waits for the state:
    // same observable, still red if the deep link never picks the cycle.
    const chip = await screen.findByRole('button', { name: `${BATCH} — GH01`, pressed: true })
    expect(chip).toBeInTheDocument()
    expect(server.calls.some((call) => call.path === `/api/cycles/by-batch/${BATCH}`)).toBe(true)
  })

  it('offers the recent codes as chips, so the second visit is one tap', async () => {
    const server = stickerServer()
    const harness = installRuntime('qr-recent', server, FARM_COLLECTIONS)
    await seedStickerFarm(harness)
    await setMeta(harness.db, 'qr_recent_codes', JSON.stringify(['GH01']))
    const user = userEvent.setup()
    renderSticker('/scan')

    await user.click(await screen.findByRole('button', { name: 'GH01' }))

    expect(await screen.findByText('landed:/chambers/GH01')).toBeInTheDocument()
  })

  it('says the code is unknown when the server says so, and gives the list back', async () => {
    const server = stickerServer()
    const harness = installRuntime('qr-404', server, FARM_COLLECTIONS)
    await seedStickerFarm(harness)
    const user = userEvent.setup()
    renderSticker('/scan')

    await typeCode(user, 'GH99')

    expect(await screen.findByText(COPY.qr.badCode)).toBeInTheDocument()
    expect(server.countFor('GET', '/api/chambers/by-code/GH99')).toBe(1)
    await user.click(screen.getByRole('button', { name: COPY.qr.chamberList }))
    expect(await screen.findByText('landed:/chambers')).toBeInTheDocument()
  })

  it('refuses a string that is not a code before asking the server anything', async () => {
    const server = stickerServer()
    const harness = installRuntime('qr-junk', server, FARM_COLLECTIONS)
    await seedStickerFarm(harness)
    const user = userEvent.setup()
    renderSticker('/scan')

    await typeCode(user, 'مشروم')

    expect(await screen.findByRole('alert')).toHaveTextContent(COPY.qr.badCode)
    expect(
      server.calls.filter((call) => call.path.startsWith('/api/chambers/by-code')).length,
    ).toBe(0)
  })

  it('keeps the typed-code path when the browser has no scanner', async () => {
    const server = stickerServer()
    const harness = installRuntime('qr-nocamera', server, FARM_COLLECTIONS)
    await seedStickerFarm(harness)
    renderSticker('/scan')

    // §17 risk 3: a camera-only flow is a dead end, so the field is always on screen.
    expect(await screen.findByLabelText(COPY.qr.manualCode)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: COPY.qr.scan })).toBeInTheDocument()
  })
})

describe('deep link through the lock (§8 matrix)', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/')
  })

  it('carries /r/b/X to the PIN and lands prefilled after unlock', async () => {
    window.history.pushState({}, '', `/r/b/${BATCH}`)
    const server = farmServer(HARVEST_COLLECTIONS)
      .onJson('POST', '/api/auth/login', loginResponse(OWNER_USER))
      .onJson('GET', '/api/auth/users', {
        data: [{ id: OWNER_USER.id, name: OWNER_USER.name, color: '#1d3f28' }],
        refresh_hint_ms: 300_000,
      })
      .onJson('GET', `/api/cycles/by-batch/${BATCH}`, { data: asDoc(cycleRow({ current_phase: 'harvesting' })) })
      .on('GET', '/api/sync/cycles', () =>
        jsonResponse({
          data: [asDoc(cycleRow({ batch_id: BATCH, current_phase: 'harvesting', status: 'active' }))],
          next_cursor: null,
          server_time: '2026-10-24T10:00:00.000Z',
        }),
      )
      .on('GET', '/api/sync/greenhouses', () =>
        jsonResponse({
          data: [asDoc(greenhouseRow())],
          next_cursor: null,
          server_time: '2026-10-24T10:00:00.000Z',
        }),
      )
    installRuntime('qr-lock', server, HARVEST_COLLECTIONS)

    const user = userEvent.setup()
    render(<App />)

    // No token: the sticker is parked in router state, not dropped (§1.4).
    expect(await screen.findByText(COPY.lock.pickUser)).toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: OWNER_USER.name }))
    for (const digit of OWNER_PIN) {
      await user.click(screen.getByRole('button', { name: digit }))
    }
    // The fourth digit submits on its own; enter is only a fallback.
    await waitFor(() => {
      expect(server.calls.some((call) => call.path === `/api/cycles/by-batch/${BATCH}`)).toBe(true)
    })
    // The cache arrives after the sheet mounts, so the prefill is waited for, not assumed.
    const chip = await screen.findByRole('button', { name: `${BATCH} — GH01`, pressed: true })
    expect(chip).toBeInTheDocument()
  })
})
