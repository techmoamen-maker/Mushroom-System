import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { readRecord, upsertRecords } from '@/src/lib/data/db'
import { HarvestScreen } from '@/src/screens/Harvest'
import { HarvestHistoryScreen } from '@/src/screens/HarvestHistory'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
import { ToastHost } from '@/src/components/primitives/Toast'
import { installRuntime, jsonResponse, teardownRuntime, type MockCall, type TestRuntime } from './mock-server'
import { renderWithProviders } from './render'
import {
  asDoc,
  asDocs,
  cycleRow,
  employeeRow,
  farmServer,
  greenhouseRow,
  HARVEST_COLLECTIONS,
  productionRow,
  requiredLabel,
  wasteLogRow,
} from './farm'

/**
 * PLAN §9 F4 — the harvest half. A sheet is all-or-nothing: one bad weight refuses the
 * whole thing and leaves the outbox empty, while a clean sheet typed with no network
 * becomes one queueable create per row (`/production/bulk` is an action endpoint the
 * outbox cannot carry) and the server's own rows replace the local twins after the flush.
 */

const SERVER_TIME = '2026-10-24T10:00:00.000Z'
const WASTE_CHIP = `${COPY.harvest.waste} · ${COPY.harvest.wasteReasons.disease}`

function harvestServer(): ReturnType<typeof farmServer> {
  const server = farmServer(HARVEST_COLLECTIONS)
  const created: Array<Record<string, unknown>> = []
  const createdWaste: Array<Record<string, unknown>> = []
  const mint = (fixture: Record<string, unknown>, call: MockCall, id: string): Record<string, unknown> => ({
    ...fixture,
    ...(call.body as Record<string, unknown>),
    id,
  })
  return server
    .on('POST', '/api/production', (call) => {
      const doc = mint(asDoc(productionRow()), call, String(501 + created.length))
      created.push(doc)
      return jsonResponse({ data: doc }, 201)
    })
    .on('POST', '/api/waste-logs', (call) => {
      const doc = mint(asDoc(wasteLogRow()), call, String(701 + createdWaste.length))
      createdWaste.push(doc)
      return jsonResponse({ data: doc }, 201)
    })
    .on('GET', '/api/sync/production', () =>
      jsonResponse({ data: created, next_cursor: null, server_time: SERVER_TIME }),
    )
    .on('GET', '/api/sync/waste_logs', () =>
      jsonResponse({ data: createdWaste, next_cursor: null, server_time: SERVER_TIME }),
    )
}

function renderHarvest(): void {
  renderWithProviders(
    <>
      <Routes>
        <Route path="/harvest" element={<HarvestScreen />} />
        <Route path="/harvest/history" element={<HarvestHistoryScreen />} />
      </Routes>
      <SyncBadge />
      <ToastHost />
    </>,
    '/harvest',
  )
}

async function seedFarm({ db }: TestRuntime): Promise<void> {
  await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
  await upsertRecords(db, 'cycles', asDocs(cycleRow({ current_phase: 'harvesting' })))
  await upsertRecords(db, 'employees', asDocs(employeeRow()))
}

function entry(items: HTMLElement[], index: number): HTMLElement {
  const item = items[index]
  if (item === undefined) {
    throw new Error(`expected an entry at ${index}`)
  }
  return item
}

/** The row fields are repeated per weigh-in, so every lookup is by position. */
function gross(index: number): HTMLElement {
  return entry(screen.getAllByLabelText(requiredLabel(COPY.harvest.gross)), index)
}

function net(index: number): HTMLElement {
  return entry(screen.getAllByLabelText(requiredLabel(COPY.harvest.net)), index)
}

async function fillRow(user: ReturnType<typeof userEvent.setup>, index: number, full: string, clean: string): Promise<void> {
  await user.type(gross(index), full)
  await user.type(net(index), clean)
  await user.selectOptions(
    entry(screen.getAllByLabelText(requiredLabel(COPY.harvest.worker)), index),
    '7',
  )
}

async function pickCycle(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const chip = await screen.findByRole('button', { name: /GH01-B2026-05/ })
  // A batch id is a Latin run inside an RTL paragraph: it has to sit in `<bdi dir="ltr">`.
  expect(chip.querySelector('bdi')?.getAttribute('dir')).toBe('ltr')
  await user.click(chip)
  await waitFor(() => expect(chip).toHaveAttribute('aria-pressed', 'true'))
}

async function addRow(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(entry(screen.getAllByRole('button', { name: /ضيف صف قطف جديد/ }), 0))
}

beforeEach(() => {
  teardownRuntime()
})

describe('harvest sheet (§4.9)', () => {
  it('refuses the whole sheet on one bad weight and queues nothing', async () => {
    const server = harvestServer()
    const fixtures = installRuntime('harvest-invalid', server, HARVEST_COLLECTIONS)
    await seedFarm(fixtures)
    fixtures.runtime.setToken('test-token')

    renderHarvest()
    const user = userEvent.setup()
    await pickCycle(user)

    await fillRow(user, 0, '12.5', '11.25')
    await addRow(user)
    await fillRow(user, 1, '10', '20')
    await addRow(user)
    await fillRow(user, 2, '14', '13')

    await user.click(screen.getByRole('button', { name: COPY.harvest.submit }))

    expect(await screen.findByText(COPY.harvest.errNetAbove)).toBeInTheDocument()
    expect(net(1)).toHaveAttribute('aria-invalid', 'true')
    expect(net(0)).toHaveAttribute('aria-invalid', 'false')
    expect(gross(1)).toHaveAttribute('aria-invalid', 'false')
    expect(await fixtures.db.outbox.count()).toBe(0)
    expect(server.countFor('POST', '/api/production/bulk')).toBe(0)
    expect(server.countFor('POST', '/api/production')).toBe(0)
  })

  it('sends one atomic bulk request while the network is up', async () => {
    const server = farmServer(HARVEST_COLLECTIONS)
    server.onJson('POST', '/api/production/bulk', { data: [productionRow()] }, 201)
    const fixtures = installRuntime('harvest-bulk', server, HARVEST_COLLECTIONS)
    await seedFarm(fixtures)
    fixtures.runtime.setToken('test-token')
    await waitFor(() => expect(fixtures.runtime.sync.get().reachable).toBe(true))

    renderHarvest()
    const user = userEvent.setup()
    await pickCycle(user)
    await fillRow(user, 0, '12.5', '11.25')
    await addRow(user)
    await fillRow(user, 1, '10', '9')

    await user.click(screen.getByRole('button', { name: COPY.harvest.submit }))

    expect(await screen.findByText(COPY.harvest.saved)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/production/bulk')).toBe(1)
    const call = server.calls.find((item) => item.path === '/api/production/bulk')
    // Both rows go in one message, in the order they were typed, with the grams the
    // kg field produced and the cycle the chips picked.
    expect(call?.body).toMatchObject({
      rows: [
        { grade: 'A', flush_no: 1, gross_weight_g: 12_500, net_weight_g: 11_250, worker_id: '7', cycle_id: '41' },
        { gross_weight_g: 10_000, net_weight_g: 9_000 },
      ],
    })
    expect(await fixtures.db.outbox.count()).toBe(0)
  })

  it('keeps a clean sheet on the device, then shows the server rows once the network returns', async () => {
    const server = harvestServer()
    const { db, runtime } = installRuntime('harvest-offline', server, HARVEST_COLLECTIONS)
    await seedFarm({ db, runtime, server })

    server.offline = true
    runtime.setToken('test-token')
    await waitFor(() => expect(runtime.sync.get().reachable).toBe(false))

    renderHarvest()
    const user = userEvent.setup()
    await pickCycle(user)

    await fillRow(user, 0, '12.5', '11.25')
    await addRow(user)
    await fillRow(user, 1, '10', '9')
    await addRow(user)
    await fillRow(user, 2, '14', '13')

    // A loss is its own document, so it goes through the outbox too.
    await user.click(entry(screen.getAllByRole('button', { name: COPY.harvest.logWaste }), 2))
    await user.type(entry(screen.getAllByLabelText(requiredLabel(COPY.harvest.waste)), 0), '0.4')
    await user.click(screen.getByRole('button', { name: COPY.harvest.wasteReasons.disease }))

    await user.click(screen.getByRole('button', { name: COPY.harvest.submit }))

    // Each row is its own Dexie transaction, so the queue is awaited on its own terms.
    await waitFor(() => expect(runtime.sync.get().pendingCount).toBe(4))
    expect(await db.outbox.count()).toBe(4)
    expect(screen.getByText(COPY.sync.offline)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/production')).toBe(0)

    await user.click(screen.getByRole('button', { name: COPY.common.cancel }))
    // Header row plus the four queued documents, as the live cache query settles.
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(5))
    expect(screen.getByText(WASTE_CHIP)).toBeInTheDocument()
    // The cycle is already on the server, so a queued weigh-in still names its batch.
    expect(screen.queryAllByText(COPY.cycle.batchPending)).toHaveLength(0)
    expect(screen.getAllByText(COPY.sync.pendingCount).length).toBeGreaterThan(0)

    server.offline = false
    // The offline attempt left the head of the queue on a backoff; a pump that runs
    // before that elapses stops at the head, so the row is made eligible first.
    await act(async () => {
      for (const row of await db.outbox.toArray()) {
        if (row.seq !== undefined) {
          await db.outbox.update(row.seq, { next_retry_at: 0 })
        }
      }
      await runtime.pump()
    })
    expect(server.countFor('POST', '/api/production')).toBe(3)
    expect(server.countFor('POST', '/api/waste-logs')).toBe(1)
    expect(await db.outbox.count()).toBe(0)

    await act(async () => {
      await runtime.refresh({ collection: 'production' })
    })
    await act(async () => {
      await runtime.refresh({ collection: 'waste_logs' })
    })

    // The flush keeps the device id on each row and the pull brings the server's twin,
    // so the feed has to collapse them: three weigh-ins and one loss, nothing repeated.
    // Weights render at one decimal (PLAN Q-6), which is the display, not the stored grams.
    const merged = await screen.findAllByText('11.3 كجم')
    expect(merged).toHaveLength(1)
    expect(screen.getByText('9.0 كجم')).toBeInTheDocument()
    expect(screen.getByText('13.0 كجم')).toBeInTheDocument()
    expect(screen.getByText('0.4 كجم')).toBeInTheDocument()
    expect(screen.getAllByText('GH01-B2026-05')).toHaveLength(4)
    expect(screen.getAllByText(WASTE_CHIP)).toHaveLength(1)
    await waitFor(() => expect(screen.queryAllByText(COPY.sync.pendingCount)).toHaveLength(0))
    expect(screen.getByText(COPY.sync.idle)).toBeInTheDocument()
    expect((await readRecord(db, 'production', '501'))?.['net_weight_g']).toBe(11_250)
    expect((await readRecord(db, 'waste_logs', '701'))?.['qty_g']).toBe(400)
  })
})
