import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { farmInstant, isoDateToday, moneyEgp } from '@/src/lib/format'
import { upsertRecords, type MushroomDb } from '@/src/lib/data/db'
import type { ExpenseRow } from '@/src/lib/expenseModel'
import { ExpensesScreen } from '@/src/screens/Expenses'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
import { ToastHost } from '@/src/components/primitives/Toast'
import type { Runtime } from '@/src/hooks/runtime'
import {
  asDocs,
  Authenticated,
  cycleRow,
  expenseRow,
  EXPENSE_COLLECTIONS,
  farmServer,
  greenhouseRow,
  pettyCashRow,
  requiredLabel,
} from './farm'
import {
  errorResponse,
  installRuntime,
  jsonResponse,
  teardownRuntime,
  type MockCall,
  type MockServer,
} from './mock-server'
import { LEAD_USER, OWNER_USER, renderWithProviders, type FixtureUser } from './render'

/**
 * PLAN §9 F5 — the expense half. An entry is a document, so it rides the durable outbox and
 * is editable offline; a decision is an action, so offline it is refused with the real reason
 * instead of a faked local success (FE-4). The till balance and both business guards come out
 * of the server's own mouth or §4.19's own wording — never a figure added up on the device (FE-5).
 */

const SERVER_TIME = '2026-10-24T10:00:00.000Z'
const CYCLE = cycleRow()
const CASH = pettyCashRow()
/** The seven figures `GET /petty-cash/:id/balance` publishes for one till. */
const BALANCE = {
  opening_balance_piastres: 200_000,
  transfers_in_piastres: 50_000,
  transfers_out_piastres: 0,
  cash_payments_piastres: 0,
  cash_expenses_piastres: 15_000,
  current_balance_piastres: 185_000,
}

async function seedExpenses(db: MushroomDb, rows: readonly ExpenseRow[]): Promise<void> {
  await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
  await upsertRecords(db, 'cycles', asDocs(CYCLE))
  await upsertRecords(db, 'petty_cash', asDocs(CASH))
  if (rows.length > 0) {
    await upsertRecords(db, 'expenses', asDocs(...rows))
  }
}

/** The screen gates the decision cell on the session, so the session is taken first. */
function renderExpenses(user: FixtureUser | null = OWNER_USER): void {
  const routes = (
    <Routes>
      <Route path="/expenses" element={<ExpensesScreen />} />
    </Routes>
  )
  renderWithProviders(
    <>
      {user === null ? routes : <Authenticated user={user}>{routes}</Authenticated>}
      <SyncBadge />
      <ToastHost />
    </>,
    '/expenses',
  )
}

async function loseConnection(server: MockServer, runtime: Runtime): Promise<void> {
  server.offline = true
  await waitFor(async () => {
    await runtime.refresh()
    expect(runtime.sync.get().reachable).toBe(false)
  })
}

/**
 * The sign-in sweep is still running when the cached rows first paint, and `refresh` ignores a
 * call that arrives while one is in flight — so an action fired too early re-reads nothing and
 * the queue never empties. Every collection answering once is the line being free.
 */
async function afterFirstSweep(server: MockServer): Promise<void> {
  await waitFor(() =>
    expect(
      EXPENSE_COLLECTIONS.reduce((pulled, collection) => pulled + server.countFor('GET', `/api/sync/${collection}`), 0),
    ).toBeGreaterThanOrEqual(EXPENSE_COLLECTIONS.length),
  )
}

/** The header toggle and the submit share the words «+ مصروف», so the submit is read in its own section. */
function expenseForm(): HTMLElement {
  const heading = screen.getByRole('heading', { level: 2, name: COPY.expense.entry })
  const section = heading.parentElement
  if (section === null) {
    throw new Error('the entry form is not wrapped in the section that titles it')
  }
  return section
}

async function openForm(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  // The session is taken by the harness before the screen mounts, so the header is the mount signal.
  await screen.findByRole('heading', { level: 1, name: COPY.expense.title })
  await user.click(screen.getByRole('button', { name: COPY.expense.entry }))
  return expenseForm()
}

/** The shortest entry the form takes: a kind, the cycle it is charged to, a sum, and cash. */
async function fillExpense(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const form = await openForm(user)
  await user.click(within(form).getByRole('button', { name: COPY.expenseTypes.utilities }))
  await user.selectOptions(within(form).getByLabelText(requiredLabel(COPY.expense.cycle)), CYCLE.id)
  await user.type(within(form).getByLabelText(requiredLabel(COPY.expense.amount)), '300')
  await user.click(within(form).getByRole('button', { name: COPY.paymentMethods.cash }))
  return form
}

function allChip(): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${COPY.common.all}`) })
}

function callTo(server: MockServer, path: string, method = 'POST'): MockCall | undefined {
  return server.calls.find((call) => call.method === method && call.path === path)
}

beforeEach(() => {
  teardownRuntime()
})

describe('expense list (§4.19)', () => {
  it('shows every status the queue holds, each priced in its own LTR run', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS)
    const { db } = installRuntime('expense-list', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [
      expenseRow(),
      expenseRow({ id: '82', status: 'approved', amount_piastres: 5_000, expense_type: 'utilities', approved_by: '1' }),
      expenseRow({ id: '83', status: 'rejected', amount_piastres: 9_000, expense_type: 'rent' }),
    ])
    renderExpenses()

    // The list is the cache, and a live query settles a tick after mount.
    expect(await screen.findByText(moneyEgp(42_000))).toBeInTheDocument()
    const table = screen.getByRole('table')
    for (const status of ['pending_approval', 'approved', 'rejected'] as const) {
      expect(within(table).getByText(COPY.expenseStatus[status])).toBeInTheDocument()
    }
    // A Latin or digit run never sits in the Arabic sentence unguarded (FE-1).
    for (const node of screen.getAllByText(moneyEgp(42_000))) {
      expect(node.closest('bdi[dir="ltr"]')).not.toBeNull()
    }
    expect(within(table).getByText(COPY.expenseTypes.materials)).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(4))
    expect(allChip()).toHaveTextContent('3')
    expect(screen.getByRole('button', { name: COPY.expenseStatus.pending_approval })).toBeInTheDocument()
  })

  it('filters to the rows still waiting on a decision', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS)
    const { db } = installRuntime('expense-filter', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [
      expenseRow(),
      expenseRow({ id: '84', amount_piastres: 12_000, expense_type: 'utilities' }),
      expenseRow({ id: '82', status: 'approved', amount_piastres: 5_000 }),
    ])
    renderExpenses()

    await screen.findByText(moneyEgp(42_000))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.expenseStatus.pending_approval }))
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3))
    expect(screen.queryByText(moneyEgp(5_000))).toBeNull()
    // A status with no row never offers a filter that would show an empty table.
    expect(screen.queryByRole('button', { name: COPY.expenseStatus.rejected })).toBeNull()

    await user.click(allChip())
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(4))
  })

  it('hides the decision and the entry from a role the server did not grant', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS, LEAD_USER)
    const { db } = installRuntime('expense-lead', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [expenseRow()])
    renderExpenses(LEAD_USER)

    expect(await screen.findByText(moneyEgp(42_000))).toBeInTheDocument()
    // `api/lib/permissions.ts` gives a harvesting lead no `expenses.approve` and no `expenses.create`,
    // so what disappears is the write, never the row the lead is allowed to read.
    expect(screen.queryByRole('button', { name: COPY.expense.approve })).toBeNull()
    expect(screen.queryByRole('button', { name: COPY.expense.reject })).toBeNull()
    expect(screen.queryByRole('button', { name: COPY.expense.entry })).toBeNull()
    expect(within(screen.getByRole('table')).getByText(COPY.expenseStatus.pending_approval)).toBeInTheDocument()
    expect(screen.getAllByText(COPY.common.notAvailable).length).toBeGreaterThan(0)
  })
})

describe('new entry (§4.19)', () => {
  it('refuses an incomplete entry and names every field that is missing', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS)
    const { db } = installRuntime('expense-incomplete', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [])
    renderExpenses()

    const user = userEvent.setup()
    const form = await openForm(user)
    await user.click(within(form).getByRole('button', { name: COPY.expense.entry }))

    expect(within(form).getAllByRole('alert')).toHaveLength(4)
    expect(within(form).getByText(COPY.expense.pickType)).toBeInTheDocument()
    expect(within(form).getByText(COPY.expense.pickMethod)).toBeInTheDocument()
    const cycleField = within(form).getByLabelText(requiredLabel(COPY.expense.cycle))
    expect(cycleField).toHaveAttribute('aria-describedby', 'expense-cycle-error')
    expect(document.getElementById('expense-cycle-error')?.textContent).toBe(COPY.expense.pickCycle)
    const amountField = within(form).getByLabelText(requiredLabel(COPY.expense.amount))
    expect(amountField).toHaveAttribute('aria-invalid', 'true')
    expect(document.getElementById('expense-amount-error')?.textContent).toBe(COPY.expense.errAmount)
    // A refused form is not a queued write.
    expect(await db.outbox.count()).toBe(0)
    expect(callTo(server, '/api/expenses')).toBeUndefined()
  })

  it('queues an offline entry, marks it pending, and posts the server’s field names when the link returns', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS).on('POST', '/api/expenses', () =>
      jsonResponse({ data: expenseRow({ id: '88', amount_piastres: 30_000 }), server_time: SERVER_TIME }, 201),
    )
    const { db, runtime } = installRuntime('expense-queue', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [])
    renderExpenses()
    await loseConnection(server, runtime)

    const user = userEvent.setup()
    const form = await fillExpense(user)
    // A farm-level cost is still charged somewhere, and the till it leaves is named.
    await user.click(within(form).getByRole('button', { name: COPY.expense.overhead }))
    await user.selectOptions(within(form).getByLabelText(COPY.expense.pettyCash), CASH.id)
    await user.type(within(form).getByLabelText(COPY.expense.note), 'فوم بديل')
    await user.click(within(form).getByRole('button', { name: COPY.expense.entry }))

    expect(await screen.findByText(COPY.expense.queued)).toBeInTheDocument()
    expect(await screen.findByText(moneyEgp(30_000))).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getByText(COPY.expenseStatus.pending_approval)).toBeInTheDocument()
    // The row says it is unsent, in every cell the list shows for it (FE-3).
    expect((await screen.findAllByText(COPY.sync.pendingCount)).length).toBeGreaterThan(0)

    const queued = await db.outbox.toArray()
    expect(queued).toHaveLength(1)
    expect(queued[0]?.payload).toMatchObject({
      cycle_id: CYCLE.id,
      expense_type: 'utilities',
      allocated_from: 'farm_overhead',
      amount_piastres: 30_000,
      occurred_at: farmInstant(isoDateToday()),
      payment_method: 'cash',
      petty_cash_id: CASH.id,
      status: 'pending_approval',
      note: 'فوم بديل',
    })

    server.offline = false
    // Submitting while the network was down spent the row's first attempt, so it is due only
    // after the 1 s base backoff — the flush order is the plan's, not the test's to skip.
    await new Promise((resolve) => setTimeout(resolve, 1_100))
    await runtime.pump()
    expect(await db.outbox.count()).toBe(0)
    expect(callTo(server, '/api/expenses')?.body).toMatchObject({ expense_type: 'utilities', amount_piastres: 30_000 })
  })
})

describe('petty-cash balance (§4.19)', () => {
  it('takes the till figure from the server, and says so when the link is gone', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS).on('GET', '/api/petty-cash/81/balance', () =>
      jsonResponse({ data: BALANCE, server_time: SERVER_TIME }),
    )
    const { db, runtime } = installRuntime('expense-balance', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [])
    renderExpenses()

    const user = userEvent.setup()
    await fillExpense(user)
    const form = expenseForm()
    await user.selectOptions(within(form).getByLabelText(COPY.expense.pettyCash), CASH.id)

    expect(await screen.findByText(COPY.expense.balance)).toBeInTheDocument()
    const figure = screen.getByText(moneyEgp(BALANCE.current_balance_piastres))
    expect(figure.closest('bdi[dir="ltr"]')).not.toBeNull()

    await loseConnection(server, runtime)
    // The number is the server's, so it is not held on screen as if the device still knew it.
    expect(await screen.findByText(COPY.expense.balanceNeedsConnection)).toBeInTheDocument()
    expect(screen.queryByText(moneyEgp(BALANCE.current_balance_piastres))).toBeNull()
    expect(screen.queryByText(COPY.expense.balance)).toBeNull()
  })
})

describe('decision (§4.19)', () => {
  it('approves a pending entry and the row leaves the queue', async () => {
    // `/sync/:collection` serves raw documents, the same shape the cache is filled from.
    let served: ExpenseRow[] = [expenseRow()]
    const server = farmServer(EXPENSE_COLLECTIONS)
      .on('GET', '/api/sync/expenses', () =>
        jsonResponse({ data: served, next_cursor: null, server_time: SERVER_TIME }),
      )
      .on('POST', '/api/expenses/80/approve', () => {
        const decided = expenseRow({ status: 'approved', approved_by: '1', approved_at: SERVER_TIME, rev: 2 })
        served = [decided]
        return jsonResponse({ data: decided, server_time: SERVER_TIME })
      })
    const { db } = installRuntime('expense-approve', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [expenseRow()])
    renderExpenses()

    await screen.findByText(moneyEgp(42_000))
    await afterFirstSweep(server)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.expense.approve }))

    expect(callTo(server, '/api/expenses/80/approve')?.body).toEqual({ decision: 'approve' })
    expect(await screen.findByText(COPY.expense.decided)).toBeInTheDocument()
    // The action pulled the collection back, so the cache carries the server's decision.
    await waitFor(() =>
      expect(within(screen.getByRole('table')).getByText(COPY.expenseStatus.approved)).toBeInTheDocument(),
    )
    expect(screen.queryByRole('button', { name: COPY.expense.approve })).toBeNull()
    expect(screen.queryByText(COPY.expense.reject)).toBeNull()
  })

  it('rejects at the same endpoint with the other word', async () => {
    let served: ExpenseRow[] = [expenseRow()]
    const server = farmServer(EXPENSE_COLLECTIONS)
      .on('GET', '/api/sync/expenses', () =>
        jsonResponse({ data: served, next_cursor: null, server_time: SERVER_TIME }),
      )
      .on('POST', '/api/expenses/80/approve', () => {
        const decided = expenseRow({ status: 'rejected', approved_by: '1', rev: 2 })
        served = [decided]
        return jsonResponse({ data: decided, server_time: SERVER_TIME })
      })
    const { db } = installRuntime('expense-reject', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [expenseRow()])
    renderExpenses()

    await screen.findByText(moneyEgp(42_000))
    await afterFirstSweep(server)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.expense.reject }))

    expect(callTo(server, '/api/expenses/80/approve')?.body).toEqual({ decision: 'reject' })
    expect(await screen.findByText(COPY.expense.decided)).toBeInTheDocument()
    await waitFor(() =>
      expect(within(screen.getByRole('table')).getByText(COPY.expenseStatus.rejected)).toBeInTheDocument(),
    )
  })

  it('shows the approval-limit guard §4.19 fixed, and keeps the row in the queue', async () => {
    // The server's own sentence differs on purpose: the wording the plan fixed is what shows.
    const server = farmServer(EXPENSE_COLLECTIONS).on('POST', '/api/expenses/80/approve', () =>
      errorResponse('APPROVAL_LIMIT_EXCEEDED', 'القيمة دي فوق حد موافقتك', 403),
    )
    const { db } = installRuntime('expense-limit', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [expenseRow()])
    renderExpenses()

    await screen.findByText(moneyEgp(42_000))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.expense.approve }))

    // The toast carries the sentence and the correlation id in one run, so the guard is matched inside it.
    expect(await screen.findByText(new RegExp(COPY.expense.limitExceeded))).toBeInTheDocument()
    expect(screen.queryByText(new RegExp('القيمة دي فوق'))).toBeNull()
    expect(screen.getByText('corr-test')).toBeInTheDocument()
    expect(screen.queryByText(COPY.expense.decided)).toBeNull()
    expect(within(screen.getByRole('table')).getByText(COPY.expenseStatus.pending_approval)).toBeInTheDocument()
  })

  it('shows the already-decided guard rather than a second success', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS).on('POST', '/api/expenses/80/approve', () =>
      errorResponse('ALREADY_DECIDED', 'القرار مسجل من قبل', 409),
    )
    const { db } = installRuntime('expense-decided', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [expenseRow()])
    renderExpenses()

    await screen.findByText(moneyEgp(42_000))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.expense.approve }))

    expect(await screen.findByText(new RegExp(COPY.expense.alreadyDecided))).toBeInTheDocument()
    expect(screen.queryByText(new RegExp('القرار مسجل'))).toBeNull()
    expect(screen.queryByText(COPY.expense.decided)).toBeNull()
  })

  it('refuses a decision offline instead of faking one', async () => {
    const server = farmServer(EXPENSE_COLLECTIONS)
    const { db, runtime } = installRuntime('expense-offline-decision', server, EXPENSE_COLLECTIONS)
    await seedExpenses(db, [expenseRow()])
    renderExpenses()

    await screen.findByText(moneyEgp(42_000))
    await loseConnection(server, runtime)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: COPY.expense.approve }))

    // A decision is not a document: the outbox cannot carry it, so the screen says what is missing.
    expect(await screen.findByText(COPY.expense.balanceNeedsConnection)).toBeInTheDocument()
    expect(screen.queryByText(COPY.expense.decided)).toBeNull()
    expect(server.countFor('POST', '/api/expenses/80/approve')).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })
})
