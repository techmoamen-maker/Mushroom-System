import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import type { ReactElement } from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { kgWithUnit, moneyEgp, percentFromBp } from '@/src/lib/format'
import { upsertRecords, type MushroomDb } from '@/src/lib/data/db'
import { REPORT_SOURCES, barsSummary, chamberBars, defaultReportRange } from '@/src/lib/reportModel'
import type { ChamberReportRow, CyclePl, WasteReportRow } from '@/src/hooks/api'
import { ReportsScreen } from '@/src/screens/Reports'
import { ReportPlScreen } from '@/src/screens/ReportPl'
import { ReportPerformanceScreen } from '@/src/screens/ReportPerformance'
import { ReportChambersScreen } from '@/src/screens/ReportChambers'
import { ReportWasteScreen } from '@/src/screens/ReportWaste'
import { ToastHost } from '@/src/components/primitives/Toast'
import {
  asDocs,
  Authenticated,
  chamberReportRow,
  cyclePerformancePayload,
  cyclePlPayload,
  cycleRow,
  FARM_COLLECTIONS,
  farmServer,
  greenhouseRow,
  wasteReportRow,
} from './farm'
import { errorResponse, installRuntime, teardownRuntime, type MockServer } from './mock-server'
import { LEAD_USER, OWNER_USER, renderWithProviders, type FixtureUser } from './render'

/**
 * PLAN §4.20–§4.24 on screen. A report is where a client is most tempted to be useful — add up
 * a column, rank the chambers, divide to get a break-even — so every test here is a claim that
 * the screen shows what the endpoint answered and stops when it did not answer (§FE-5, §FE-8).
 * The hub is gated on each endpoint's own permission, not the plan's grouping (deviation,
 * reported with F6).
 */

/** jsdom has no ResizeObserver, and the report plot sizes itself through `ResponsiveContainer`. */
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const PL_PATH = '/api/cycles/41/report/pl'
const PERF_PATH = '/api/cycles/41/report/performance'
const CHAMBERS_PATH = '/api/reports/chambers'
const WASTE_PATH = '/api/reports/waste'

function renderAt(route: string, ui: ReactElement, user: FixtureUser = OWNER_USER): void {
  renderWithProviders(
    <>
      <Authenticated user={user}>{ui}</Authenticated>
      <ToastHost />
    </>,
    route,
  )
}

function hubServer(): MockServer {
  return farmServer(FARM_COLLECTIONS)
    .onJson('GET', CHAMBERS_PATH, { data: [] })
    .onJson('GET', WASTE_PATH, { data: [] })
}

function cardOf(title: string): HTMLElement {
  const card = screen.getByRole('heading', { level: 2, name: title }).closest('li')
  if (card === null) {
    throw new Error('a report card is not the list item that titles it')
  }
  return card as HTMLElement
}

async function seedFarm(db: MushroomDb): Promise<void> {
  await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
  await upsertRecords(db, 'cycles', asDocs(cycleRow()))
}

const HUB = (
  <Routes>
    <Route path="/reports" element={<ReportsScreen />} />
  </Routes>
)

beforeEach(() => {
  teardownRuntime()
})

describe('/reports hub (§4.20)', () => {
  it('shows the owner all four cards and each one names the endpoint behind it', async () => {
    const server = hubServer()
    const { db } = installRuntime('hub-owner', server, FARM_COLLECTIONS)
    await seedFarm(db)
    renderAt('/reports', HUB)

    for (const source of Object.values(REPORT_SOURCES)) {
      expect(await screen.findByText(source)).toBeInTheDocument()
    }
    await waitFor(() => expect(screen.getAllByRole('link', { name: COPY.common.open })).toHaveLength(4))
  })

  it('hides the P&L from a harvesting lead and says what is missing', async () => {
    const server = farmServer(FARM_COLLECTIONS, LEAD_USER)
      .onJson('GET', CHAMBERS_PATH, { data: [] })
      .onJson('GET', WASTE_PATH, { data: [] })
    const { db } = installRuntime('hub-lead', server, FARM_COLLECTIONS)
    await seedFarm(db)
    renderAt('/reports', HUB, LEAD_USER)

    await waitFor(() => expect(screen.getByText(COPY.reports.needsFinancial)).toBeInTheDocument())
    expect(screen.queryByRole('heading', { level: 2, name: COPY.reports.pl })).toBeNull()
    expect(screen.queryByText(REPORT_SOURCES.pl)).toBeNull()
    expect(screen.getByText(REPORT_SOURCES.performance)).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByRole('link', { name: COPY.common.open })).toHaveLength(3))
  })

  it('keeps a per-cycle card shut until there is a cycle to ask the server about', async () => {
    const server = hubServer()
    installRuntime('hub-empty', server, FARM_COLLECTIONS)
    renderAt('/reports', HUB)

    expect(await screen.findByText(REPORT_SOURCES.chambers)).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: COPY.common.open })).toHaveLength(2)
    expect(within(cardOf(COPY.reports.pl)).getByText(COPY.reports.pickCycle)).toBeInTheDocument()
    expect(within(cardOf(COPY.reports.performance)).getByText(COPY.reports.pickCycle)).toBeInTheDocument()
  })

  it('links a card to the cycle the picker holds, not to an id the screen made up', async () => {
    const server = hubServer()
    const { db } = installRuntime('hub-link', server, FARM_COLLECTIONS)
    await seedFarm(db)
    renderAt('/reports', HUB)

    await waitFor(() => expect(within(cardOf(COPY.reports.pl)).getByRole('link', { name: COPY.common.open })).toHaveAttribute(
      'href',
      '/reports/pl/41',
    ))
  })
})

describe('/reports/pl/:cycleId (§4.21)', () => {
  async function renderPl(payload: CyclePl, tag: string): Promise<void> {
    const server = farmServer(FARM_COLLECTIONS).onJson('GET', PL_PATH, { data: payload })
    const { db } = installRuntime(tag, server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))
    renderAt(
      '/reports/pl/41',
      <Routes>
        <Route path="/reports/pl/:cycleId" element={<ReportPlScreen />} />
      </Routes>,
    )
  }

  it('shows the server total even though it is not the sum of the lines printed beside it', async () => {
    await renderPl(cyclePlPayload(), 'pl-totals')

    expect(await screen.findByText(moneyEgp(870_000))).toBeInTheDocument()
    expect(screen.getByText(moneyEgp(1_200_000))).toBeInTheDocument()
    expect(screen.getAllByText(moneyEgp(330_000)).length).toBeGreaterThan(0)
    expect(screen.queryByText(moneyEgp(900_000))).toBeNull()
  })

  it('prints the four blocks the plan names and the grade split the server grouped', async () => {
    await renderPl(cyclePlPayload(), 'pl-blocks')
    await screen.findByText(moneyEgp(870_000))

    for (const title of [
      COPY.reports.revenue,
      COPY.reports.directCosts,
      COPY.reports.overheadShare,
      COPY.reports.result,
      COPY.reports.byGrade,
    ]) {
      expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument()
    }
    const gradeBlock = screen.getByRole('heading', { level: 2, name: COPY.reports.byGrade })
    const section = gradeBlock.closest('section')
    expect(section).not.toBeNull()
    expect(within(section as HTMLElement).getByText(COPY.grades.A)).toBeInTheDocument()
    expect(within(section as HTMLElement).getByText(kgWithUnit(8_000))).toBeInTheDocument()
    expect(within(section as HTMLElement).getByText(moneyEgp(780_000))).toBeInTheDocument()
  })

  it('leaves an investment the server did not publish a dash, and cites where the numbers came from', async () => {
    await renderPl(cyclePlPayload({ initial_investment_piastres: null, amended: true }), 'pl-missing')
    await screen.findByText(moneyEgp(870_000))

    expect(screen.getByText(COPY.common.notAvailable)).toBeInTheDocument()
    expect(screen.getByText(COPY.cycle.amend)).toBeInTheDocument()
    expect(screen.getByText(`${COPY.reports.source}: ${REPORT_SOURCES.pl}`)).toBeInTheDocument()
  })

  it('draws no number when the server answers no, and keeps the refusal somewhere it can be retried', async () => {
    const server = farmServer(FARM_COLLECTIONS).on('GET', PL_PATH, () =>
      errorResponse('FORBIDDEN', 'مفيش صلاحية للتقرير ده', 403, { correlationId: 'corr-pl' }),
    )
    const { db } = installRuntime('pl-forbidden', server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))
    renderAt(
      '/reports/pl/41',
      <Routes>
        <Route path="/reports/pl/:cycleId" element={<ReportPlScreen />} />
      </Routes>,
    )

    const live = await screen.findByText(COPY.states.errorGeneric)
    const box = live.closest('div')
    expect(box).not.toBeNull()
    expect(within(box as HTMLElement).getByRole('button', { name: COPY.common.retry })).toBeInTheDocument()
    expect(within(box as HTMLElement).getByText('corr-pl')).toBeInTheDocument()
    expect(screen.queryByText(moneyEgp(870_000))).toBeNull()
  })
})

describe('/reports/performance/:cycleId (§4.22)', () => {
  async function renderPerformance(payload = cyclePerformancePayload()): Promise<void> {
    const server = farmServer(FARM_COLLECTIONS).onJson('GET', PERF_PATH, { data: payload })
    const { db } = installRuntime(`perf-${Math.random().toString(36).slice(2, 7)}`, server, FARM_COLLECTIONS)
    await upsertRecords(db, 'cycles', asDocs(cycleRow()))
    renderAt(
      '/reports/performance/41',
      <Routes>
        <Route path="/reports/performance/:cycleId" element={<ReportPerformanceScreen />} />
      </Routes>,
    )
    await screen.findByText(moneyEgp(330_000))
  }

  it('shows a dash for the break-even the endpoint does not publish, and says why', async () => {
    await renderPerformance()

    expect(screen.getByText(COPY.reports.beNotPublished)).toBeInTheDocument()
    const beCard = screen.getByRole('heading', { level: 3, name: COPY.reports.be }).closest('section')
    expect(beCard).not.toBeNull()
    expect(within(beCard as HTMLElement).getByText(COPY.common.notAvailable)).toBeInTheDocument()
    expect(screen.getByText(percentFromBp(4_200))).toBeInTheDocument()
  })

  it('raises the missing-input notice only when the server sent the reason', async () => {
    await renderPerformance(cyclePerformancePayload({ be_bp: null, be_reason: 'BE_INPUT_MISSING' }))
    expect(screen.getByText(COPY.reports.inputMissing)).toBeInTheDocument()
    expect(screen.getAllByText(COPY.common.notAvailable).length).toBeGreaterThan(1)
  })

  it('hides the notice when the server answered the figure', async () => {
    await renderPerformance()
    expect(screen.queryByText(COPY.reports.inputMissing)).toBeNull()
  })

  it('draws no per-flush chart, because the payload carries flush numbers only', async () => {
    await renderPerformance()

    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText(COPY.reports.noPerFlushSeries)).toBeInTheDocument()
    const list = screen.getByRole('list', { name: COPY.reports.flushes })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(within(list).getByText('1')).toBeInTheDocument()
  })

  it('leaves a null yield per m² a null rather than a zero', async () => {
    await renderPerformance(cyclePerformancePayload({ yield_g_per_m2: null }))

    const netCard = screen.getByRole('heading', { level: 3, name: COPY.dash.netWeight }).closest('section')
    expect(netCard).not.toBeNull()
    expect(within(netCard as HTMLElement).getByText('11.0')).toBeInTheDocument()
    expect(screen.queryByText('0.0')).toBeNull()
    expect(screen.getAllByText(COPY.common.notAvailable).length).toBeGreaterThan(1)
  })
})

describe('/reports/chambers (§4.23)', () => {
  async function renderChambers(rows: readonly ChamberReportRow[], tag: string): Promise<MockServer> {
    const server = farmServer(FARM_COLLECTIONS).onJson('GET', CHAMBERS_PATH, { data: [...rows] })
    installRuntime(tag, server, FARM_COLLECTIONS)
    renderAt(
      '/reports/chambers',
      <Routes>
        <Route path="/reports/chambers" element={<ReportChambersScreen />} />
      </Routes>,
    )
    return server
  }

  it('asks the server for the window instead of cutting the rows on the phone', async () => {
    const range = defaultReportRange()
    const server = await renderChambers([chamberReportRow()], 'chambers-window')
    await screen.findByRole('table')

    const call = server.calls.find((entry) => entry.path === CHAMBERS_PATH)
    expect(call?.search).toContain(`from=${range.from}`)
    expect(call?.search).toContain(`to=${range.to}`)
  })

  it('keeps the table in the order the endpoint answered, however unflattering that is', async () => {
    await renderChambers(
      [
        chamberReportRow({ chamber_id: '12', name: 'الصوبة الأولى', yield_g: 1_500 }),
        chamberReportRow({ chamber_id: '13', name: 'الصوبة التانية', yield_g: 30_000 }),
      ],
      'chambers-order',
    )
    const table = await screen.findByRole('table')
    const names = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row as HTMLElement).getAllByRole('cell')[0]?.textContent)
    expect(names).toEqual(['الصوبة الأولى', 'الصوبة التانية'])
    expect(within(table).queryByText(kgWithUnit(31_500))).toBeNull()
  })

  it('gives the plot a caption with the same figures and no total of its own', async () => {
    const rows = [
      chamberReportRow({ chamber_id: '12', name: 'الصوبة الأولى', yield_g: 1_500, waste_g: 300 }),
      chamberReportRow({ chamber_id: '13', name: 'الصوبة التانية', yield_g: 30_000, waste_g: 900 }),
    ]
    await renderChambers(rows, 'chambers-caption')
    const plot = await screen.findByRole('img')

    expect(plot).toHaveAccessibleName(barsSummary(chamberBars(rows), COPY.reports.yieldTotal, COPY.reports.wasteTotal))
    expect(plot.getAttribute('aria-label')).not.toContain(kgWithUnit(31_500))
  })

  it('shows the empty window the server reported rather than a chart of nothing', async () => {
    await renderChambers([], 'chambers-empty')
    expect((await screen.findAllByText(COPY.reports.emptyRange)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('moves the window the farmer moves and asks the server again', async () => {
    const user = userEvent.setup()
    const range = defaultReportRange()
    const server = await renderChambers([chamberReportRow()], 'chambers-repick')
    await screen.findByRole('table')

    await user.selectOptions(screen.getAllByRole('combobox', { name: COPY.fields.day })[0] as HTMLElement, '5')
    const expected = `${range.from.slice(0, 8)}05`
    await waitFor(() =>
      expect(server.calls.filter((entry) => entry.path === CHAMBERS_PATH).at(-1)?.search).toContain(`from=${expected}`),
    )
    // Which `to` goes out is `nextRange`'s rule, unit-tested at a fixed date (report-model.test.ts:195). What
    // this screen owes the farmer is that the window it prints is the window it asked the server for — so the
    // label is read back off the request instead of being predicted from today's day of the month. Picking
    // the 5th while the window ends on the 2nd pushes the near edge past the far one, and `nextRange` carries
    // the far edge with it rather than sending a pair `api/routes/reports.ts` would refuse.
    const sent = new URLSearchParams(
      server.calls.filter((entry) => entry.path === CHAMBERS_PATH).at(-1)?.search ?? '',
    )
    const askedFrom = sent.get('from')
    const askedTo = sent.get('to')
    expect([askedFrom, askedTo], 'the last request carries both edges').toEqual([
      expected,
      expect.any(String),
    ])
    // The order the reports endpoint accepts (`to <= from` is a 400) survives the pick, whichever way the
    // far edge had to move.
    expect((askedTo as string) >= (askedFrom as string)).toBe(true)
    expect(screen.getByText(`${askedFrom} → ${askedTo}`)).toBeInTheDocument()
  })
})

describe('/reports/waste (§4.24)', () => {
  async function renderWaste(rows: readonly WasteReportRow[], tag: string): Promise<MockServer> {
    const server = farmServer(FARM_COLLECTIONS).onJson('GET', WASTE_PATH, { data: [...rows] })
    installRuntime(tag, server, FARM_COLLECTIONS)
    renderAt(
      '/reports/waste',
      <Routes>
        <Route path="/reports/waste" element={<ReportWasteScreen />} />
      </Routes>,
    )
    return server
  }

  it('names each cause in the words the weigh-in sheet uses and keeps the server grams', async () => {
    await renderWaste(
      [wasteReportRow({ category: 'mold', qty_g: 4_000 }), wasteReportRow({ category: 'transport', qty_g: 250 })],
      'waste-rows',
    )
    const table = await screen.findByRole('table')

    expect(within(table).getByText(COPY.harvest.wasteReasons.mold)).toBeInTheDocument()
    expect(within(table).getByText(kgWithUnit(4_000))).toBeInTheDocument()
    expect(within(table).queryByText('mold')).toBeNull()
    expect(within(table).queryByText(kgWithUnit(4_250))).toBeNull()
  })

  it('sends the chosen cause to the endpoint instead of hiding rows on the device', async () => {
    const user = userEvent.setup()
    const server = await renderWaste([wasteReportRow({ category: 'mold' })], 'waste-filter')
    await screen.findByRole('table')

    await user.selectOptions(screen.getByRole('combobox', { name: COPY.reports.wasteCategory }), 'mold')
    await waitFor(() =>
      expect(server.calls.filter((entry) => entry.path === WASTE_PATH).at(-1)?.search).toContain('category=mold'),
    )
  })

  it('keeps a cause the enum does not know on the screen as the code the server stored', async () => {
    await renderWaste([wasteReportRow({ category: 'heat_stress', qty_g: 1_000 })], 'waste-unknown')
    const table = await screen.findByRole('table')
    expect(within(table).getByText('heat_stress')).toBeInTheDocument()
  })

  it('says there is no waste when the server found none', async () => {
    await renderWaste([], 'waste-empty')
    expect((await screen.findAllByText(COPY.reports.emptyWaste)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('img')).toBeNull()
  })
})
