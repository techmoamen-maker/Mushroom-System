import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { moneyEgp, kgWithUnit } from '@/src/lib/format'
import { ClientError } from '@/src/lib/errors'
import { OWNER_PIN, startSlice, type Slice, type SliceConnection } from './harness'

/**
 * The golden path with the money checked after the close (TEST-PLAN §5, §10 T5′). The pieces are all
 * tested apart — `/harvest` against a route-table mock, `/cycles/:id/close` in `p3`, the P&L in `p6`
 * against a pre-baked fixture — and no test has run one weigh-in typed on the real keypad into the
 * real server and then closed the cycle and read the same report twice. That is where a weight that
 * reaches the pools but not the grade table, or a close that moves a number it must not move, would
 * show up.
 *
 * The seed's farm has no rent, no stock and no expenses, so the journey gives the chamber one cost it
 * can predict by hand (125 000 piastres a month over the one day the cycle has run) and adds one
 * weigh-in. Every assertion below is then either a relation between the server's own fields
 * (`Σ pools = total`, `profit = sales − total`) or a figure the test computed from the PRD — never a
 * number re-derived from a fixture the test did not write.
 */

/** 12.5 kg gross, 12.345 kg net — the two readings the farmer distinguishes (PRD R13). */
const GROSS_KG = '12.5'
const NET_KG = '12.345'
const GROSS_G = 12500
const NET_G = 12345
/** `divRound(125000 × 1 day, 30)` — the rent of one day, rounded away from zero (PRD §9.3). */
const RENT_ONE_DAY = 4167

interface PlReport {
  cycle_id: string
  operating_days: number
  sales_piastres: number
  total_cost_piastres: number
  net_profit_piastres: number
  pools: Record<string, number>
  by_grade: Array<{ grade: string; net_weight_g: number; revenue_piastres: number }>
}

let slice: Slice
let conn: SliceConnection
let workerId = ''

beforeAll(async () => {
  slice = await startSlice('golden')
})

afterAll(async () => {
  await slice.close()
})

function requiredLabel(text: string): RegExp {
  return new RegExp(`^${text}\\(${COPY.common.required}\\)$`)
}

async function reconnect(): Promise<void> {
  conn = await slice.connect()
}

async function coldOpenAndSignIn(path: string): Promise<void> {
  slice.mountAt(path)
  expect(window.location.pathname).toBe('/lock')
  await userEvent.click(await screen.findByText(/مؤمن/))
  const keypad = screen.getByTestId('pin-keypad')
  await userEvent.click(within(keypad).getByRole('button', { name: COPY.lock.clear }))
  for (const digit of OWNER_PIN) {
    await userEvent.click(within(keypad).getByRole('button', { name: digit }))
  }
  await userEvent.click(screen.getByRole('button', { name: COPY.lock.enter }))
  await waitFor(() => expect(window.location.pathname).toBe(path === '/lock' ? '/' : path))
}

/** The signed-in app's own client: a real request with the real session token. */
function reportPl(): Promise<PlReport> {
  return conn.runtime.api.get<{ data: PlReport }>('/cycles/4/report/pl').then((body) => body.data)
}

async function serverProductionRows(): Promise<Array<Record<string, unknown>>> {
  const page = await slice.repo.list('production', {
    limit: 200,
    cursor: null,
    sortField: 'harvest_date',
    direction: 'desc',
    filters: [],
    includeDeleted: false,
  })
  return page.data
}

describe('the harvest-to-close journey on one device', () => {
  it('sends a weigh-in typed on the sheet to the server as grams, and the report reads the same grams', async () => {
    await reconnect()
    await coldOpenAndSignIn('/harvest')

    // Arrange through the API the app itself uses: the seed ships no workers, and a weigh-in needs
    // the hand that picked it. Then the app's own delta pull brings the row into the cache the
    // screen lists.
    const worker = await conn.runtime.api.post<{ data: { id: string } }>('/employees', {
      name: 'حسام القطاف',
      role_type: 'harvest',
      wage_type: 'piece',
      rate_piastres: 2000,
      is_active: true,
    })
    workerId = worker.data.id
    await conn.runtime.refresh({ collection: 'employees', silent: true })

    await userEvent.click(await screen.findByRole('button', { name: /هبل/ }))
    await userEvent.type(screen.getByLabelText(requiredLabel(COPY.harvest.gross)), GROSS_KG)
    await userEvent.type(screen.getByLabelText(requiredLabel(COPY.harvest.net)), NET_KG)
    await userEvent.selectOptions(screen.getByLabelText(requiredLabel(COPY.harvest.worker)), workerId)
    await userEvent.click(screen.getByRole('button', { name: COPY.harvest.submit }))

    expect(await screen.findByText(COPY.harvest.saved)).toBeInTheDocument()

    const rows = await serverProductionRows()
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row?.['net_weight_g']).toBe(NET_G)
    expect(row?.['gross_weight_g']).toBe(GROSS_G)
    expect(row?.['grade']).toBe('A')
    expect(row?.['cycle_id']).toBe('4')
    expect(row?.['worker_id']).toBe(workerId)

    // The number the P&L divides by is the number the sheet carried — net, never gross.
    const pl = await reportPl()
    const gradeA = pl.by_grade.find((entry) => entry.grade === 'A')
    expect(gradeA?.net_weight_g).toBe(NET_G)
    expect(pl.sales_piastres).toBe(0)
  })

  it('closes the cycle and the money the report prints does not move, and stays conserved', async () => {
    await coldOpenAndSignIn('/cycles/4')

    // A chamber with no rent has no money to check, so the journey gives it one: 125 000 piastres a
    // month, charged over the one day this cycle has run (`start_date 2026-07-18`, the frozen clock at
    // the same instant). TEST-PLAN §3 fixes that figure at divRound(125000 × 1, 30) = 4167.
    const chamber = await slice.repo.get('greenhouses', '1')
    await conn.runtime.api.patch(
      '/greenhouses/1',
      { rent_amount_piastres: 125000, rent_period: 'monthly' },
      { ifMatch: Number(chamber?.['rev']) },
    )

    const before = await reportPl()
    const beforeBytes = JSON.stringify(before)
    expect(before.pools['rent']).toBe(RENT_ONE_DAY)

    // The close card is the server's own state: it exists only while the cycle is open.
    const closeButton = await screen.findByRole('button', { name: COPY.cycle.closeCycle })
    await userEvent.type(
      screen.getByLabelText(new RegExp(`^${COPY.cycle.closeReason}`)),
      'خلصت القطافة',
    )
    await userEvent.click(closeButton)
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: COPY.cycle.closeCycle }))
    expect(await screen.findByText(COPY.cycle.closedDone)).toBeInTheDocument()

    // Twice after the close, and once against the pre-close bytes: the clock is frozen at the seeded
    // day, so closing the cycle at that instant may not change a single piastre.
    const first = await reportPl()
    const second = await reportPl()
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(JSON.stringify(first)).toBe(beforeBytes)

    // The report is its own arithmetic: the pools add up to the total, and the profit is sales minus cost.
    const poolSum = Object.values(first.pools).reduce((sum, value) => sum + value, 0)
    expect(poolSum).toBe(first.total_cost_piastres)
    expect(first.net_profit_piastres).toBe(first.sales_piastres - first.total_cost_piastres)
    expect(Number.isInteger(first.total_cost_piastres)).toBe(true)
    expect(first.total_cost_piastres).toBeGreaterThan(0)

    // The closed cycle refuses a late weigh-in with its own code, through the app's own client. The
    // row is complete (`api/lib/resources.ts:416` requires seven fields, and `/production/bulk` parses
    // before it guards), so CYCLE_CLOSED is the only reason left to reject it.
    const refused = await conn.runtime.api
      .post('/production/bulk', {
        rows: [
          {
            cycle_id: '4',
            grade: 'B',
            flush_no: 2,
            harvest_date: '2026-07-18',
            gross_weight_g: 1_000,
            net_weight_g: 950,
            worker_id: workerId,
            qty_unit: 'kg',
          },
        ],
      })
      .then(() => null, (err: unknown) => (err instanceof ClientError ? err.code : 'not-a-client-error'))
    expect(refused).toBe('CYCLE_CLOSED')

    // And the screen prints the server's number, not a number of its own making. The profit is scoped
    // to the period block because the total is also the rent line one-for-one on this fixture.
    await coldOpenAndSignIn('/reports/pl/4')
    const period = await screen.findByRole('region', { name: COPY.reports.period })
    expect(within(period).getByText(moneyEgp(first.net_profit_piastres))).toBeInTheDocument()
    expect(await screen.findByText(kgWithUnit(NET_G))).toBeInTheDocument()
  })
})
