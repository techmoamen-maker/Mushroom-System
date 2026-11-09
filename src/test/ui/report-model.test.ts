import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { farmDateAdd, isoDateToday, kgWithUnit, moneyPiastres, percentFromBp } from '@/src/lib/format'
import {
  REPORT_SOURCES,
  barsSummary,
  bioEfficiencyText,
  chamberBars,
  defaultReportRange,
  gradeLines,
  isBeInputMissing,
  nextRange,
  pnlGroups,
  wasteBars,
  wasteCategoryLabel,
} from '@/src/lib/reportModel'
import {
  chamberReportRow,
  cyclePerformancePayload,
  cyclePlPayload,
  wasteReportRow,
} from './farm'

/**
 * PLAN §4.20–§4.24's view models. Two properties hold every figure on a report screen up:
 * a number is either a field of the server payload or it is not shown (§FE-5), and the order
 * a table prints is the order the endpoint answered in (§FE-8). Both are decided here rather
 * than in a component, where a sum would look like a `map`.
 */

const PL = cyclePlPayload()
const CHAMBER_ROWS = [
  chamberReportRow({ chamber_id: '12', name: 'الصوبة الأولى', yield_g: 1_500, waste_g: 300 }),
  chamberReportRow({ chamber_id: '13', name: 'الصوبة التانية', yield_g: 30_000, waste_g: 900 }),
]

describe('pnlGroups (§4.21)', () => {
  it('builds the four blocks the plan names, in the plan order', () => {
    expect(pnlGroups(PL).map((block) => block.group)).toEqual(['revenue', 'direct', 'allocated', 'result'])
    expect(pnlGroups(PL).map((block) => block.title)).toEqual([
      COPY.reports.revenue,
      COPY.reports.directCosts,
      COPY.reports.overheadShare,
      COPY.reports.result,
    ])
  })

  it('takes every line straight out of a payload field and nowhere else', () => {
    const keys = pnlGroups(PL)
      .flatMap((block) => block.lines)
      .map((line) => line.key)
    expect(keys).toEqual([
      'sales',
      'materials',
      'labour',
      'fixed_labour',
      'rent',
      'utilities',
      'depreciation',
      'maintenance',
      'other',
      'total_cost',
      'net_profit',
    ])
    expect(
      pnlGroups(PL)
        .flatMap((block) => block.lines)
        .map((line) => line.piastres),
    ).toEqual([
      PL.sales_piastres,
      PL.pools.materials,
      PL.pools.labour,
      PL.fixed_labour_piastres,
      PL.pools.rent,
      PL.pools.utilities,
      PL.pools.depreciation,
      PL.pools.maintenance,
      PL.pools.other,
      PL.total_cost_piastres,
      PL.net_profit_piastres,
    ])
  })

  it('keeps the server total even though it is not the sum of the lines on screen', () => {
    const addedUp =
      PL.pools.materials +
      PL.pools.labour +
      PL.pools.rent +
      PL.pools.utilities +
      PL.pools.depreciation +
      PL.pools.maintenance +
      PL.pools.other +
      PL.fixed_labour_piastres
    const total = pnlGroups(PL)
      .flatMap((block) => block.lines)
      .find((line) => line.key === 'total_cost')
    expect(addedUp).not.toBe(PL.total_cost_piastres)
    expect(total?.piastres).toBe(PL.total_cost_piastres)
    expect(moneyPiastres(total?.piastres ?? 0)).not.toBe(moneyPiastres(addedUp))
  })

  it('marks only the server-totalled lines as strong', () => {
    const strong = pnlGroups(PL)
      .flatMap((block) => block.lines)
      .filter((line) => line.strong === true)
      .map((line) => line.key)
    expect(strong).toEqual(['total_cost', 'net_profit'])
  })
})

describe('gradeLines (§4.21)', () => {
  it('copies the server rows and leaves their order alone', () => {
    const unsorted = cyclePlPayload({
      by_grade: [
        { grade: 'B', net_weight_g: 3_000, revenue_piastres: 420_000, cost_per_kg_piastres: 120_000 },
        { grade: 'A', net_weight_g: 8_000, revenue_piastres: 780_000, cost_per_kg_piastres: 100_000 },
      ],
    })
    expect(gradeLines(unsorted).map((row) => row.grade)).toEqual(['B', 'A'])
    expect(gradeLines(PL)[0]).toEqual({
      grade: 'A',
      netWeightG: 8_000,
      revenuePiastres: 780_000,
      costPerKgPiastres: 100_000,
    })
  })
})

describe('the performance figures (§4.22)', () => {
  it('renders the published bio-efficiency as a percent and nothing as nothing', () => {
    expect(bioEfficiencyText(cyclePerformancePayload())).toBe(percentFromBp(4_200))
    expect(bioEfficiencyText(cyclePerformancePayload({ be_bp: null }))).toBeNull()
  })

  it('reads BE_INPUT_MISSING off the payload, and only when the server sends it', () => {
    expect(isBeInputMissing(cyclePerformancePayload())).toBe(false)
    expect(isBeInputMissing(cyclePerformancePayload({ be_bp: null, be_reason: 'BE_INPUT_MISSING' }))).toBe(true)
  })

  it('describes each card in plain Arabic — never a dev endpoint path', () => {
    expect(REPORT_SOURCES.pl).not.toMatch(/GET \//)
    expect(REPORT_SOURCES.pl).toBe('أرقام الدورة من قائمة الأرباح والخسائر')
    expect(REPORT_SOURCES.performance).toBe('كفاءة الدورة ومركز الملاعبة')
  })
})

describe('chamberBars and wasteBars (§4.23–§4.24)', () => {
  it('keeps the server order instead of ranking on the phone', () => {
    expect(chamberBars(CHAMBER_ROWS).map((bar) => bar.value)).toEqual([1_500, 30_000])
    expect(chamberBars(CHAMBER_ROWS)).toEqual([
      { id: '12', label: 'الصوبة الأولى', value: 1_500, secondary: 300 },
      { id: '13', label: 'الصوبة التانية', value: 30_000, secondary: 900 },
    ])
  })

  it('labels a cause the enum knows and shows the stored code when it does not', () => {
    const bars = wasteBars([wasteReportRow({ category: 'mold', qty_g: 4_000 }), wasteReportRow({ category: 'rogue', qty_g: 100 })])
    expect(bars.map((bar) => bar.label)).toEqual([COPY.harvest.wasteReasons.mold, 'rogue'])
    expect(bars.map((bar) => bar.secondary)).toEqual([null, null])
  })

  it('never drops an unmapped cause on the way to the table either', () => {
    expect(wasteCategoryLabel('smoke_test')).toBe('smoke_test')
    expect(wasteCategoryLabel('storage')).toBe(COPY.harvest.wasteReasons.storage)
  })
})

describe('barsSummary (§4.23–§4.24, a11y)', () => {
  it('says the same numbers the bars draw, in the server order, adding nothing', () => {
    const summary = barsSummary(chamberBars(CHAMBER_ROWS), COPY.reports.yieldTotal, COPY.reports.wasteTotal)
    expect(summary).toBe(
      [
        `الصوبة الأولى ${COPY.reports.yieldTotal} ${kgWithUnit(1_500)}`,
        `الصوبة الأولى ${COPY.reports.wasteTotal} ${kgWithUnit(300)}`,
        `الصوبة التانية ${COPY.reports.yieldTotal} ${kgWithUnit(30_000)}`,
        `الصوبة التانية ${COPY.reports.wasteTotal} ${kgWithUnit(900)}`,
      ].join(COPY.common.listJoin),
    )
    expect(summary).not.toContain(kgWithUnit(31_500))
  })

  it('leaves the second series out of a single-series chart', () => {
    const one = barsSummary(wasteBars([wasteReportRow({ qty_g: 4_000 })]), COPY.reports.wasteTotal)
    expect(one).toBe(`${COPY.harvest.wasteReasons.disease} ${COPY.reports.wasteTotal} ${kgWithUnit(4_000)}`)
    expect(barsSummary([], COPY.reports.wasteTotal)).toBe('')
  })
})

describe('the report window (§4.23–§4.24)', () => {
  it('opens month-to-date and always answers the server with from before to', () => {
    const range = defaultReportRange()
    expect(range.to).toBe(isoDateToday())
    expect(range.from < range.to).toBe(true)
  })

  it('moves the far edge with the near one rather than sending a pair the server refuses', () => {
    expect(nextRange('2026-10-01', '2026-10-28', 'from', '2026-10-05')).toEqual({ from: '2026-10-05', to: '2026-10-28' })
    expect(nextRange('2026-10-01', '2026-10-28', 'to', '2026-10-20')).toEqual({ from: '2026-10-01', to: '2026-10-20' })

    const pushed = nextRange('2026-10-01', '2026-10-28', 'from', '2026-11-02')
    expect(pushed).toEqual({ from: '2026-11-02', to: farmDateAdd('2026-11-02', 1) })

    const pulled = nextRange('2026-10-01', '2026-10-28', 'to', '2026-09-20')
    expect(pulled).toEqual({ from: farmDateAdd('2026-09-20', -1), to: '2026-09-20' })

    for (const range of [pushed, pulled]) {
      expect(range.from < range.to).toBe(true)
    }
  })
})
