import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { listRecords, readRecord, upsertRecords, type MushroomDb } from '@/src/lib/data/db'
import { InventoryScreen } from '@/src/screens/Inventory'
import { InventoryIssueScreen } from '@/src/screens/InventoryIssue'
import { InventoryReceiveScreen } from '@/src/screens/InventoryReceive'
import { ItemProfileScreen } from '@/src/screens/ItemProfile'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
import { ToastHost } from '@/src/components/primitives/Toast'
import type { StockAlert } from '@/src/hooks/api'
import type { MovementRow, StockItemRow } from '@/src/lib/inventoryModel'
import {
  errorResponse,
  installRuntime,
  jsonResponse,
  teardownRuntime,
  type MockCall,
  type MockServer,
} from './mock-server'
import { renderWithProviders } from './render'
import {
  asDocs,
  Authenticated,
  cycleRow,
  farmServer,
  greenhouseRow,
  INVENTORY_COLLECTIONS,
  movementRow,
  requiredLabel,
  stockItemRow,
  supplierRow,
} from './farm'

/**
 * PLAN §9 F4 — the inventory half. `qty_on_hand` is the server's balance and it is
 * published only for the items it flags, so an item the alerts never mention shows «—»
 * instead of a client-side sum of the cached movements (FE-5). A stock movement is an
 * action endpoint, not a document: `inventoryMovementConfig.create` is null, so every
 * refusal here leaves nothing in the outbox and nothing in the cache.
 */

const SERVER_TIME = '2026-10-24T10:00:00.000Z'
const COMPOST = stockItemRow()
const CHEMICAL = stockItemRow({ id: '32', name: 'مبيد فطري', category: 'chemical' })
const SPAWN = stockItemRow({ id: '33', name: 'أكياس تحضين', category: 'spawn' })
const SUPPLIER = supplierRow()

/** The wire shape of `GET /inventory/alerts`: only the short items are on it. */
function stockAlert(item: StockItemRow, qtyOnHand: number): StockAlert {
  return {
    item_id: item.id,
    name: item.name,
    qty_on_hand: qtyOnHand,
    safety_stock_qty: item.safety_stock_qty,
    reorder_qty: item.safety_stock_qty - qtyOnHand,
  }
}

function inventoryServer(alerts: readonly StockAlert[]): MockServer {
  const server = farmServer(INVENTORY_COLLECTIONS)
  server.on('GET', '/api/inventory/alerts', () => jsonResponse({ data: alerts, server_time: SERVER_TIME }))
  return server
}

async function seedInventory(db: MushroomDb): Promise<void> {
  await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
  await upsertRecords(db, 'cycles', asDocs(cycleRow()))
  await upsertRecords(db, 'inventory_items', asDocs(COMPOST, CHEMICAL, SPAWN))
  await upsertRecords(db, 'suppliers', asDocs(SUPPLIER))
}

/**
 * `withSession: false` is the offline case: `Authenticated` cannot sign in without a
 * network, so those tests set the token directly, as the harvest tests do.
 */
function renderInventory(route: string, withSession = true): void {
  const routes = (
    <Routes>
      <Route path="/inventory" element={<InventoryScreen />} />
      <Route path="/inventory/issue" element={<InventoryIssueScreen />} />
      <Route path="/inventory/receive" element={<InventoryReceiveScreen />} />
      <Route path="/inventory/item/:id" element={<ItemProfileScreen />} />
    </Routes>
  )
  renderWithProviders(
    <>
      {withSession ? <Authenticated>{routes}</Authenticated> : routes}
      <SyncBadge />
      <ToastHost />
    </>,
    route,
  )
}

/** The item list is the Dexie cache, and its live query settles a tick after mount. */
async function pickItem(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await waitFor(() => expect(screen.getAllByRole('option', { name: new RegExp(COMPOST.name) })).toHaveLength(1))
  await user.selectOptions(screen.getByLabelText(requiredLabel(COPY.inventory.name)), COMPOST.id)
}

async function pickCompost(user: ReturnType<typeof userEvent.setup>, qty: string): Promise<void> {
  await pickItem(user)
  await user.type(screen.getByLabelText(requiredLabel(COPY.inventory.qty)), qty)
}

/** The card renders one panel per write action, so both fields share a label. */
function entry(items: HTMLElement[], index: number): HTMLElement {
  const item = items[index]
  if (item === undefined) {
    throw new Error(`expected an entry at ${index}`)
  }
  return item
}

function callTo(server: MockServer, path: string): MockCall | undefined {
  return server.calls.find((call) => call.path === path)
}

beforeEach(() => {
  teardownRuntime()
})

describe('stock list (§4.11)', () => {
  it('shows the server balance, «—» where it said nothing, and the short list on one tap', async () => {
    const server = inventoryServer([stockAlert(COMPOST, 3_000), stockAlert(CHEMICAL, 0)])
    const { db } = installRuntime('inventory-list', server, INVENTORY_COLLECTIONS)
    await seedInventory(db)
    renderInventory('/inventory')

    // 3.00 and 0.00 are the server's figures, shown as it sent them.
    expect(await screen.findByText('3.00 كجم')).toBeInTheDocument()
    expect(screen.getByText('0.00 كجم')).toBeInTheDocument()
    expect(screen.getByText('2.00 كجم')).toBeInTheDocument()
    expect(screen.getByText(COPY.inventory.statusLow)).toBeInTheDocument()
    expect(screen.getByText(COPY.inventory.statusOut)).toBeInTheDocument()
    // An item the alerts never mentioned has no balance to show, so no invented one.
    expect(screen.getByText(COPY.inventory.statusOk)).toBeInTheDocument()
    expect(screen.getAllByText(COPY.common.notAvailable)).toHaveLength(1)

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /صنف تحت حد الأمان/ }))
    // Header plus the two short items; the well-stocked one is out of the view.
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3))
    expect(screen.queryByText(SPAWN.name)).toBeNull()

    await user.click(screen.getByRole('button', { name: COPY.common.all }))
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(4))
    expect(screen.getByText(SPAWN.name)).toBeInTheDocument()
  })

  it('keeps the cached list and says the alerts need a connection, then recovers', async () => {
    const server = inventoryServer([stockAlert(COMPOST, 3_000)])
    const { db, runtime } = installRuntime('inventory-offline', server, INVENTORY_COLLECTIONS)
    await seedInventory(db)

    server.offline = true
    runtime.setToken('test-token')
    await waitFor(() => expect(runtime.sync.get().reachable).toBe(false))
    renderInventory('/inventory', false)

    // The list survives, marked as a cached view; the balance column goes to «—».
    expect(await screen.findByText(COMPOST.name)).toBeInTheDocument()
    expect(screen.getByText(COPY.inventory.offline)).toBeInTheDocument()
    expect(screen.getByText(COPY.common.offlineCached)).toBeInTheDocument()
    expect(screen.getByText(COPY.inventory.needsConnection)).toBeInTheDocument()
    // Nothing is added up on the device to fill the gap: no quantity is shown at all.
    expect(screen.queryAllByText(/كجم/)).toHaveLength(0)
    // The alert chip is the server's count, so offline there is no count to offer.
    expect(screen.queryByRole('button', { name: /صنف تحت حد الأمان/ })).toBeNull()

    server.offline = false
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.common.retry }))
    expect(await screen.findByText('3.00 كجم')).toBeInTheDocument()
    expect(screen.getByText(COPY.inventory.statusLow)).toBeInTheDocument()
  })
})

describe('issue (§4.12)', () => {
  it('refuses an over-issue with the server’s guard copy, and leaves nothing behind', async () => {
    const server = inventoryServer([])
      .on('POST', '/api/inventory/issue', () => errorResponse('STOCK_INSUFFICIENT', 'الكمية أكبر من رصيد المخزن', 409))
    const { db, runtime } = installRuntime('inventory-insufficient', server, INVENTORY_COLLECTIONS)
    await seedInventory(db)
    runtime.setToken('test-token')
    renderInventory('/inventory/issue', false)

    const user = userEvent.setup()
    await pickCompost(user, '9')

    // The destination is the cycle, and the route requires it: no chip, no post.
    await user.click(screen.getByRole('button', { name: COPY.inventory.issue }))
    expect(await screen.findByText(COPY.inventory.pickCycle)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/inventory/issue')).toBe(0)

    await user.click(screen.getByRole('button', { name: /GH01-B2026-05/ }))
    await user.click(screen.getByRole('button', { name: COPY.inventory.issue }))

    // The named Arabic copy for the guard, with the trace id the server sent.
    const refusal = await screen.findByText(new RegExp(COPY.inventory.stockInsufficient))
    expect(refusal).toHaveTextContent('corr-test')
    expect(screen.queryByText('الكمية أكبر من رصيد المخزن')).toBeNull()

    // No optimistic shelf move: nothing queued, nothing cached, no navigation, field intact.
    expect(await db.outbox.count()).toBe(0)
    expect(await listRecords(db, 'inventory_movements')).toHaveLength(0)
    expect(screen.queryByText(COPY.inventory.movements)).toBeNull()
    expect(screen.getByLabelText(requiredLabel(COPY.inventory.qty))).toHaveValue('9')

    // The refusal is the server's answer, not a dead form: asking again posts again.
    await user.click(screen.getByRole('button', { name: COPY.inventory.issue }))
    expect(server.countFor('POST', '/api/inventory/issue')).toBe(2)
  })

  it('refuses the movement with no network and posts nothing', async () => {
    const server = inventoryServer([])
    const { db, runtime } = installRuntime('inventory-issue-offline', server, INVENTORY_COLLECTIONS)
    await seedInventory(db)

    server.offline = true
    runtime.setToken('test-token')
    await waitFor(() => expect(runtime.sync.get().reachable).toBe(false))
    renderInventory('/inventory/issue', false)

    // The reason is stated before anything is typed: a stock move is the server's to record.
    expect(await screen.findByText(COPY.inventory.movementsNeedConnection)).toBeInTheDocument()

    const user = userEvent.setup()
    await pickCompost(user, '1')
    await user.click(screen.getByRole('button', { name: /GH01-B2026-05/ }))
    await user.click(screen.getByRole('button', { name: COPY.inventory.issue }))

    const notes = screen.getAllByText(COPY.inventory.movementsNeedConnection)
    // The sticky toast is announced; the other copy of the text is the page subtitle.
    expect(notes.filter((node) => node.closest('[aria-live="polite"]') !== null)).toHaveLength(1)
    expect(server.countFor('POST', '/api/inventory/issue')).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await listRecords(db, 'inventory_movements')).toHaveLength(0)
  })
})

describe('receive and the item card (§4.13, §4.14)', () => {
  /** A server that records every movement it is told about, and pulls them back. */
  function movementServer(): { server: MockServer; pulled: Array<Record<string, unknown>> } {
    const pulled: Array<Record<string, unknown>> = []
    const server = inventoryServer([])
    const kinds = ['receive', 'issue', 'adjust', 'waste'] as const
    const types: Record<(typeof kinds)[number], MovementRow['type']> = {
      receive: 'purchase',
      issue: 'issue',
      adjust: 'adjustment',
      waste: 'waste',
    }
    for (const kind of kinds) {
      server.on('POST', `/api/inventory/${kind}`, (call) => {
        const body = call.body as Record<string, unknown>
        const doc = {
          ...movementRow({ id: String(88 + pulled.length), occurred_at: SERVER_TIME, reason: 'سبب من السيرفر' }),
          ...body,
          type: types[kind],
          occurred_at: SERVER_TIME,
        }
        pulled.push(doc)
        return jsonResponse({ data: { ...doc, value_piastres: 120_000 } }, 201)
      })
    }
    server.on('GET', '/api/sync/inventory_movements', () =>
      jsonResponse({ data: pulled, next_cursor: null, server_time: SERVER_TIME }),
    )
    return { server, pulled }
  }

  it('prefills the unit cost from the item and lands on the card with the pulled movement', async () => {
    const { server } = movementServer()
    const { db, runtime } = installRuntime('inventory-receive', server, INVENTORY_COLLECTIONS)
    await seedInventory(db)
    runtime.setToken('test-token')
    renderInventory('/inventory/receive', false)

    const user = userEvent.setup()
    await pickItem(user)
    // The one-tap preset: the item's own stored cost, editable — the average stays the server's.
    expect(screen.getByLabelText(requiredLabel(COPY.inventory.unitCost))).toHaveValue('120.00')

    await user.type(screen.getByLabelText(requiredLabel(COPY.inventory.qty)), '10')
    await waitFor(() => expect(screen.getAllByRole('option', { name: SUPPLIER.name })).toHaveLength(1))
    await user.selectOptions(screen.getByLabelText(COPY.inventory.supplier), SUPPLIER.id)
    await user.click(screen.getByRole('button', { name: COPY.inventory.receive }))

    expect(await screen.findByText(COPY.inventory.receiveDone)).toBeInTheDocument()
    expect(callTo(server, '/api/inventory/receive')?.body).toMatchObject({
      item_id: COMPOST.id,
      qty_milli: 10_000,
      unit_cost_piastres: 12_000,
      supplier_id: SUPPLIER.id,
    })
    expect(await db.outbox.count()).toBe(0)

    // Landed on the card, showing the row the server just recorded — the pull, not a local write.
    // The pull runs before the navigate, so the card is awaited, not assumed.
    expect(await screen.findByRole('heading', { level: 1, name: COMPOST.name })).toBeInTheDocument()
    expect(await screen.findByText('+10.00 كجم')).toBeInTheDocument()
    expect(screen.getByText(COPY.movementTypes.purchase)).toBeInTheDocument()
    expect((await readRecord(db, 'inventory_movements', '88'))?.['qty_milli']).toBe(10_000)
  })

  it('orders the movements newest first, and gates a settlement on direction and reason', async () => {
    const { server, pulled } = movementServer()
    const { db } = installRuntime('inventory-profile', server, INVENTORY_COLLECTIONS)
    await seedInventory(db)
    await upsertRecords(
      db,
      'inventory_movements',
      asDocs(
        movementRow({ id: '77', type: 'issue', qty_milli: 2_000, occurred_at: '2026-10-20T08:00:00.000Z' }),
        movementRow({ id: '78', type: 'purchase', qty_milli: 8_000, occurred_at: '2026-10-22T08:00:00.000Z' }),
      ),
    )
    renderInventory('/inventory/item/31')

    expect(await screen.findByText('+8.00 كجم')).toBeInTheDocument()
    const rows = screen.getAllByRole('row')
    // The sign follows the server's own type table: an issue takes stock away.
    expect(rows[1]?.textContent).toContain(COPY.movementTypes.purchase)
    expect(rows[1]?.textContent).toContain('+8.00 كجم')
    expect(rows[2]?.textContent).toContain('-2.00 كجم')
    // The cached `users` collection names the actor; here it is the session holder.
    expect(rows[1]?.textContent).toContain('المالك')
    // The card never adds these two rows into a balance of its own (FE-5).
    expect(screen.queryByText('6.00 كجم')).toBeNull()

    const user = userEvent.setup()
    const qtyFields = screen.getAllByLabelText(requiredLabel(COPY.inventory.qty))
    const reasonFields = screen.getAllByLabelText(requiredLabel(COPY.inventory.reason))
    await user.type(entry(qtyFields, 0), '0.5')

    await user.click(screen.getByRole('button', { name: COPY.inventory.adjust }))
    expect(await screen.findByText(COPY.inventory.errDirection)).toBeInTheDocument()
    expect(screen.getByText(COPY.inventory.reasonRequired)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/inventory/adjust')).toBe(0)

    await user.click(screen.getByRole('button', { name: COPY.inventory.adjustOut }))
    await user.type(entry(reasonFields, 0), 'جرد شهري')
    await user.click(screen.getByRole('button', { name: COPY.inventory.adjust }))

    expect(await screen.findByText(COPY.inventory.adjustDone)).toBeInTheDocument()
    expect(callTo(server, '/api/inventory/adjust')?.body).toMatchObject({
      item_id: COMPOST.id,
      qty_milli: 500,
      direction: 'out',
      reason: 'جرد شهري',
    })
    // A posted settlement clears the panel, and the row arrives from the server, negative.
    await waitFor(() => expect(entry(qtyFields, 0)).toHaveValue(''))
    expect(await screen.findByText('-0.50 كجم')).toBeInTheDocument()
    expect(screen.queryByText(COPY.inventory.errDirection)).toBeNull()
    expect(pulled).toHaveLength(1)
    expect(await db.outbox.count()).toBe(0)
  })
})
