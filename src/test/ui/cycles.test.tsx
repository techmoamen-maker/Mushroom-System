import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { daysLabel, formatDate, isoDateToday } from '@/src/lib/format'
import { readRecord, upsertRecords } from '@/src/lib/data/db'
import { CyclesScreen } from '@/src/screens/Cycles'
import { CycleNewScreen } from '@/src/screens/CycleNew'
import { CycleProfileScreen } from '@/src/screens/CycleProfile'
import { CycleMigrateScreen } from '@/src/screens/CycleMigrate'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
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
  historyRow,
  requiredLabel,
  varietyRow,
} from './farm'

/**
 * PLAN §4.5–4.8 and the F2 exit criterion: the list is the Dexie cache, the profile
 * pairs the server's schedule with cached phase history, only legal phase steps are
 * tappable, and a create made with no network survives as a pending outbox row that
 * flushes to idle when the connection returns.
 */
function renderProfileAt(id: string): void {
  renderWithProviders(
    <>
      <Authenticated>
        <Routes>
          <Route path="/cycles/:id" element={<CycleProfileScreen />} />
        </Routes>
      </Authenticated>
      <ToastHost />
    </>,
    `/cycles/${id}`,
  )
}

function rowBy(nodes: HTMLElement[], text: string): HTMLElement | undefined {
  return nodes.find((node) => (node.textContent ?? '').includes(text))
}

beforeEach(() => {
  teardownRuntime()
})

describe('cycle list (§4.5)', () => {
  it('shows each cached batch once from the cache, with the Latin batch id isolated', async () => {
    const server = farmServer()
    const { db } = installRuntime('cycles-list', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
    await upsertRecords(
      db,
      'cycles',
      asDocs(
        cycleRow(),
        // `flushOutbox` keeps the client id on a create, so the pull stores the same
        // batch twice; the view has to collapse the twins into one row.
        cycleRow({ id: 'local-9', batch_id: 'GH01-B2026-05' }),
        cycleRow({ id: '42', batch_id: 'GH02-B2026-01', greenhouse_id: '13', status: 'closed', current_phase: 'closed' }),
      ),
    )

    renderWithProviders(<CyclesScreen />, '/cycles')

    const batch = await screen.findByText('GH01-B2026-05')
    expect(batch.closest('bdi')).toHaveAttribute('dir', 'ltr')
    expect(screen.queryAllByText('GH01-B2026-05')).toHaveLength(1)
    expect(await screen.findByText('GH01')).toBeInTheDocument()
    expect(screen.queryByText(COPY.cycle.batchPending)).toBeNull()
    // No list read: the cache is the source, the server is only for the sync pull.
    expect(server.countFor('GET', '/api/cycles')).toBe(0)

    await userEvent.click(screen.getByRole('button', { name: COPY.cycle.closed }))
    await waitFor(() => expect(screen.queryByText('GH01-B2026-05')).toBeNull())
    expect(screen.getByText('GH02-B2026-01')).toBeInTheDocument()
  })
})

describe('cycle profile (§4.7)', () => {
  it('pairs the server schedule with cached phase history and invents no duration', async () => {
    const server = farmServer()
    server.onJson('GET', '/api/cycles/41/schedule', {
      data: {
        phases: [
          { phase: 'incubation', start_date: '2026-10-01', end_date: '2026-10-14', source: 'template' },
          { phase: 'casing', start_date: '2026-10-15', end_date: '2026-10-21', source: 'template' },
          { phase: 'harvesting', start_date: '2026-10-22', end_date: '2026-10-31', source: 'template' },
        ],
        next_alert_at: '2026-10-21',
      },
    })
    const { db } = installRuntime('cycles-profile', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
    await upsertRecords(db, 'varieties', asDocs(varietyRow()))
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))
    await upsertRecords(
      db,
      'chamber_phase_history',
      asDocs(
        historyRow(),
        historyRow({ id: '9002', from_phase: 'incubation', to_phase: 'casing', effective_at: '2026-10-16T05:00:00.000Z' }),
      ),
    )

    renderProfileAt('41')

    expect(await screen.findByRole('heading', { level: 1, name: 'GH01-B2026-05' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: COPY.cycle.schedule })).toBeInTheDocument()
    // §6.4: the server's own next operational moment rides the timeline; the client guesses none.
    const scheduleCard = screen.getByRole('heading', { level: 2, name: COPY.cycle.schedule }).closest('section')
    expect(scheduleCard?.textContent).toContain(COPY.cycle.nextAlert)
    expect(scheduleCard?.textContent).toContain(formatDate('2026-10-21'))

    const steps = await screen.findAllByRole('listitem')
    const incubation = rowBy(steps, COPY.phases.incubation)
    const casing = rowBy(steps, COPY.phases.casing)
    const harvesting = rowBy(steps, COPY.phases.harvesting)

    expect(incubation?.getAttribute('aria-current')).toBe('step')
    expect(incubation?.textContent).toContain('2026-10-01 → 2026-10-14')
    expect(incubation?.textContent).toContain(daysLabel(14))
    expect(incubation?.querySelector('bdi')).toHaveAttribute('dir', 'ltr')
    // 2026-10-02 (cached history) → 2026-10-16 (next recorded start) = 15 days.
    expect(incubation?.textContent).toContain(formatDate('2026-10-02'))
    expect(incubation?.textContent).toContain(daysLabel(15))

    expect(casing?.getAttribute('aria-current')).toBeNull()
    expect(casing?.textContent).toContain(daysLabel(7))

    // A phase nobody has recorded yet keeps its actual side empty instead of guessing.
    expect(harvesting?.textContent).not.toContain(COPY.cycle.actual)
    expect(screen.queryByText(COPY.cycle.historyEmpty)).toBeNull()
    expect(server.countFor('GET', '/api/cycles/41')).toBe(0)
  })

  it('offers only the legal next phase and never the closed one', async () => {
    const server = farmServer()
    server
      .onJson('GET', '/api/cycles/41/schedule', { data: { phases: [], next_alert_at: null } })
      .onJson('POST', '/api/cycles/41/phase', { data: cycleRow({ current_phase: 'casing', rev: 4 }) })
    const { db } = installRuntime('cycles-phase', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))

    renderProfileAt('41')

    const casing = await screen.findByRole('button', { name: COPY.phases.casing })
    expect(casing).toBeEnabled()
    expect(screen.getByRole('button', { name: COPY.phases.pinning })).toBeDisabled()
    // No server date, no badge: the timeline stays quiet rather than inventing a deadline.
    expect(screen.queryByText(COPY.cycle.nextAlert)).toBeNull()
    expect(screen.getByRole('button', { name: COPY.phases.incubation })).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByRole('button', { name: COPY.phases.closed })).toBeNull()
    expect(screen.getByText(COPY.cycle.phaseBlockedHint)).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(casing)

    expect(await screen.findByText(`${COPY.cycle.phaseMoved} ${COPY.phases.casing}`)).toBeInTheDocument()
    await waitFor(() => expect(server.countFor('POST', '/api/cycles/41/phase')).toBe(1))
    const call = server.calls.find((item) => item.path === '/api/cycles/41/phase')
    expect(call?.body).toMatchObject({ to_phase: 'casing', is_manual_override: false })
  })

  it('refuses a phase change with no connection instead of faking a local move', async () => {
    const server = farmServer()
    server
      .onJson('GET', '/api/cycles/41/schedule', { data: { phases: [], next_alert_at: null } })
      .onJson('POST', '/api/cycles/41/phase', { data: cycleRow({ current_phase: 'casing', rev: 4 }) })
    const { db, runtime } = installRuntime('cycles-phase-offline', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))

    renderProfileAt('41')

    const casing = await screen.findByRole('button', { name: COPY.phases.casing })
    server.offline = true
    // The sign-in pull can still be in flight here and `refresh` ignores a second
    // call while one runs, so the drop is retried until a pass actually sees it.
    await waitFor(async () => {
      await runtime.refresh({ silent: true })
      expect(runtime.sync.get().reachable).toBe(false)
    })

    const user = userEvent.setup()
    await user.click(casing)

    expect(await screen.findByText(COPY.states.offlineBanner)).toBeInTheDocument()
    expect(screen.queryByText(`${COPY.cycle.phaseMoved} ${COPY.phases.casing}`)).toBeNull()
    expect(server.countFor('POST', '/api/cycles/41/phase')).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('keeps a local batch read-only and says why the batch number is missing', async () => {
    const server = farmServer()
    const { db } = installRuntime('cycles-local', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow({ id: 'local-77', batch_id: null })))

    renderProfileAt('local-77')

    expect((await screen.findAllByText(COPY.cycle.localOnly)).length).toBeGreaterThan(0)
    expect(screen.getByText(COPY.cycle.batchPending)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: COPY.phases.casing })).toBeNull()
    expect(screen.queryByRole('button', { name: COPY.cycle.closeCycle })).toBeNull()
    expect(screen.queryByRole('button', { name: COPY.cycle.migrate })).toBeNull()
    await waitFor(() => expect(server.countFor('GET', '/api/sync/cycles')).toBeGreaterThan(0))
    expect(server.countFor('GET', '/api/cycles/local-77')).toBe(0)
    expect(server.countFor('GET', '/api/cycles/local-77/schedule')).toBe(0)
  })
})

describe('create offline then flush on reconnect (§4.6, FE-3)', () => {
  it('keeps the write on the device until the network returns', async () => {
    const server = farmServer()
    server.onJson('POST', '/api/cycles', { data: cycleRow({ rev: 1 }) }, 201)
    const { runtime, db } = installRuntime('cycles-create', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
    await upsertRecords(db, 'varieties', asDocs(varietyRow()))

    server.offline = true
    runtime.setToken('test-token')
    await waitFor(() => expect(runtime.sync.get().reachable).toBe(false))

    renderWithProviders(
      <>
        <Routes>
          <Route path="/cycles/new" element={<CycleNewScreen />} />
          <Route path="/cycles/:id" element={<p>profile-target</p>} />
        </Routes>
        <SyncBadge />
        <ToastHost />
      </>,
      '/cycles/new',
    )

    const user = userEvent.setup()
    await user.type(await screen.findByLabelText(requiredLabel(COPY.cycle.number)), '2026-06')
    await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.cycle.chamber)), '12')
    await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.cycle.variety)), '7')
    await user.type(screen.getByLabelText(requiredLabel(COPY.cycle.compostWeight)), '25')
    await user.click(screen.getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText('profile-target')).toBeInTheDocument()
    const pending = await db.outbox.where('state').equals('pending').toArray()
    expect(pending).toHaveLength(1)
    const docId = pending[0]?.doc_id ?? ''
    const seq = pending[0]?.seq
    expect(docId.startsWith('local-')).toBe(true)
    expect((await readRecord(db, 'cycles', docId))?.['batch_id']).toBeNull()
    expect(runtime.sync.get().pendingCount).toBe(1)
    expect(screen.getByText(COPY.sync.offline)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/cycles')).toBe(0)

    server.offline = false
    // The failed attempt scheduled a backoff; the reconnect lands after it, so the
    // row is made eligible again instead of the test waiting out a real second.
    if (seq !== undefined) {
      await db.outbox.update(seq, { next_retry_at: 0 })
    }
    await act(async () => {
      await runtime.pump()
    })

    expect(await db.outbox.count()).toBe(0)
    expect(server.countFor('POST', '/api/cycles')).toBe(1)
    // The server's document is stored under this device's id, which is why the list
    // has to collapse the twins once the next pull brings the server row (§4.5).
    expect((await readRecord(db, 'cycles', docId))?.['batch_id']).toBe('GH01-B2026-05')
    expect(screen.getByText(COPY.sync.idle)).toBeInTheDocument()
  })

  it('blocks a save with a missing weight or a future spawn date', async () => {
    const server = farmServer()
    server.onJson('POST', '/api/cycles', { data: cycleRow({ rev: 1 }) }, 201)
    const { db, runtime } = installRuntime('cycles-invalid', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
    await upsertRecords(db, 'varieties', asDocs(varietyRow()))
    runtime.setToken('test-token')

    renderWithProviders(<CycleNewScreen />, '/cycles/new')

    const user = userEvent.setup()
    await user.type(await screen.findByLabelText(requiredLabel(COPY.cycle.number)), '2026-08')
    await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.cycle.chamber)), '12')
    await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.cycle.variety)), '7')
    await user.click(screen.getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.cycle.errCompost)).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)

    await user.type(screen.getByLabelText(requiredLabel(COPY.cycle.compostWeight)), '25')
    // The form defaults the spawn date to today, so a future batch is a choice the
    // farmer has to make deliberately — and it is refused before anything is queued.
    const nextYear = String(Number(isoDateToday().slice(0, 4)) + 1)
    await user.selectOptions(screen.getByRole('combobox', { name: COPY.fields.year }), nextYear)
    await user.click(screen.getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.cycle.errFuture)).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)
    expect(server.countFor('POST', '/api/cycles')).toBe(0)
  })
})

describe('adopting a batch that already runs (§4.8)', () => {
  function renderMigrateAt(id: string): void {
    renderWithProviders(
      <>
        <Authenticated>
          <Routes>
            <Route path="/cycles/:id" element={<p>profile-target</p>} />
            <Route path="/cycles/:id/migrate" element={<CycleMigrateScreen />} />
          </Routes>
        </Authenticated>
        <ToastHost />
      </>,
      `/cycles/${id}/migrate`,
    )
  }

  it('patches the setup fields the farmer already recorded and flushes them', async () => {
    const server = farmServer()
    server.onJson('PATCH', '/api/cycles/41', {
      data: cycleRow({ compost_qty_g: 30000, current_phase: 'casing', rev: 4 }),
    })
    const { db } = installRuntime('cycles-migrate', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))

    renderMigrateAt('41')

    const user = userEvent.setup()
    await user.type(await screen.findByLabelText(requiredLabel(COPY.cycle.compostWeight)), '30')
    await user.selectOptions(screen.getByLabelText(COPY.cycle.phase), 'casing')
    await user.click(screen.getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText('profile-target')).toBeInTheDocument()
    await waitFor(() => expect(server.countFor('PATCH', '/api/cycles/41')).toBe(1))
    const call = server.calls.find((item) => item.method === 'PATCH' && item.path === '/api/cycles/41')
    // Only what the farmer typed travels: the cache row's own revision carries
    // `If-Match`, quoted the way `api/lib/guards.ts` unprefers it.
    expect(call?.body).toMatchObject({ compost_qty_g: 30000, current_phase: 'casing' })
    expect(call?.headers['if-match']).toBe('"3"')
    await waitFor(() => expect(db.outbox.count()).resolves.toBe(0))
    expect((await readRecord(db, 'cycles', '41'))?.['compost_qty_g']).toBe(30000)
  })

  it('holds a patch with no compost weight instead of queueing it', async () => {
    const server = farmServer()
    const { db } = installRuntime('cycles-migrate-empty', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))

    renderMigrateAt('41')

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.cycle.errCompost)).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)
    expect(server.countFor('PATCH', '/api/cycles/41')).toBe(0)
  })

  it('refuses to adopt a batch that only exists on this device', async () => {
    const server = farmServer()
    const { db } = installRuntime('cycles-migrate-local', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow({ id: 'local-77', batch_id: null })))

    renderMigrateAt('local-77')

    expect(await screen.findByText(COPY.cycle.localOnly)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: COPY.common.save })).toBeNull()
    expect(await db.outbox.count()).toBe(0)
    expect(server.countFor('PATCH', '/api/cycles/local-77')).toBe(0)
  })
})
