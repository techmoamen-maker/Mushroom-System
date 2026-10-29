import { COPY } from '@/src/lib/i18n'
import { farmDateAdd, isoDateShift, isoDateToday, isoMonthStart, kgWithUnit, percentFromBp } from '@/src/lib/format'
import type { WasteCategory } from '@/src/lib/data/schema/group-cycles'
import type { Grade } from '@/src/lib/data/schema/conventions'
import type { ChamberReportRow, CyclePerformance, CyclePl, WasteReportRow } from '@/src/hooks/api'

/**
 * The report view models (PLAN-frontend.md §4.20–§4.24). Every number here is read out of a
 * server payload field — the client adds nothing, averages nothing and sorts nothing (FE-5, FE-8),
 * so a figure the endpoint does not publish stays absent instead of being worked out on the phone.
 */

export interface MoneyLine {
  key: string
  label: string
  /** The server's own integer piastres, never a sum of two lines. */
  piastres: number
  strong?: boolean
}

export type MoneyGroup = 'revenue' | 'direct' | 'allocated' | 'result'

export interface MoneyGroupBlock {
  group: MoneyGroup
  title: string
  lines: MoneyLine[]
}

/**
 * §4.21 names four blocks and the server publishes a field for each of them:
 * `sales_piastres` (الإيرادات), `pools.materials` + `pools.labour` + `fixed_labour_piastres`
 * (التكاليف المباشرة), the four allocation pools (المنصرفات المخصصة), and the two figures the
 * server totalled for us (النتيجة). The pools are shown individually because their *sum* is the
 * server's `total_cost_piastres`, never a client addition (FE-5).
 */
export function pnlGroups(pl: CyclePl): MoneyGroupBlock[] {
  const blocks: Array<{ group: MoneyGroup; title: string; lines: MoneyLine[] }> = [
    {
      group: 'revenue',
      title: COPY.reports.revenue,
      lines: [{ key: 'sales', label: COPY.sales.title, piastres: pl.sales_piastres }],
    },
    {
      group: 'direct',
      title: COPY.reports.directCosts,
      lines: [
        { key: 'materials', label: COPY.reports.materials, piastres: pl.pools.materials },
        { key: 'labour', label: COPY.reports.labour, piastres: pl.pools.labour },
        { key: 'fixed_labour', label: COPY.reports.fixedLabour, piastres: pl.fixed_labour_piastres },
      ],
    },
    {
      group: 'allocated',
      title: COPY.reports.overheadShare,
      lines: [
        { key: 'rent', label: COPY.reports.rent, piastres: pl.pools.rent },
        { key: 'utilities', label: COPY.reports.utilities, piastres: pl.pools.utilities },
        { key: 'depreciation', label: COPY.reports.depreciation, piastres: pl.pools.depreciation },
        { key: 'maintenance', label: COPY.reports.maintenance, piastres: pl.pools.maintenance },
        { key: 'other', label: COPY.reports.otherExpenses, piastres: pl.pools.other },
      ],
    },
    {
      group: 'result',
      title: COPY.reports.result,
      lines: [
        { key: 'total_cost', label: COPY.reports.totalCost, piastres: pl.total_cost_piastres, strong: true },
        { key: 'net_profit', label: COPY.reports.net, piastres: pl.net_profit_piastres, strong: true },
      ],
    },
  ]
  return blocks
}

/** §4.21: the grade split is the server's own `by_grade` rows. */
export function gradeLines(pl: CyclePl): Array<{ grade: Grade; netWeightG: number; revenuePiastres: number; costPerKgPiastres: number }> {
  return pl.by_grade.map((row) => ({
    grade: row.grade,
    netWeightG: row.net_weight_g,
    revenuePiastres: row.revenue_piastres,
    costPerKgPiastres: row.cost_per_kg_piastres,
  }))
}

/** §4.22: the biological efficiency the server publishes, in percent, or nothing. */
export function bioEfficiencyText(performance: CyclePerformance): string | null {
  return performance.be_bp === null ? null : percentFromBp(performance.be_bp)
}

/**
 * `BE_INPUT_MISSING` is the server's own reason for a null BE (`api/routes/reports.ts:213`).
 * It arrives only on `/report/performance` — `/report/pl` never answers with it, which is why the
 * note lives on this screen and not on the P&L table.
 */
export function isBeInputMissing(performance: CyclePerformance): boolean {
  return performance.be_reason === 'BE_INPUT_MISSING'
}

export interface BarDatum {
  id: string
  label: string
  /** Grams, exactly as the server sent them; the chart formats at its own edges. */
  value: number
  secondary: number | null
}

/**
 * §4.23 — the comparison chart. Server order is kept: the payload arrives in `created_at` order
 * and re-sorting by value on the phone would be the client deciding the ranking (FE-8).
 */
export function chamberBars(rows: readonly ChamberReportRow[]): BarDatum[] {
  return rows.map((row) => ({
    id: row.chamber_id,
    label: row.name,
    value: row.yield_g,
    secondary: row.waste_g,
  }))
}

/** §4.24 — one bar per cause, the cause already grouped by the server. */
export function wasteBars(rows: readonly WasteReportRow[]): BarDatum[] {
  return rows.map((row) => ({
    id: row.category,
    label: wasteCategoryLabel(row.category),
    value: row.qty_g,
    secondary: null,
  }))
}

/**
 * `waste_logs.category` is the server's enum; the labels are the ones the weigh-in sheet uses.
 * A value outside the enum is shown as the code the server stored rather than dropped, so a
 * report never hides a cause nobody mapped.
 */
export const WASTE_CATEGORIES: readonly WasteCategory[] = ['disease', 'mold', 'environmental', 'transport', 'storage', 'other']

export function wasteCategoryLabel(category: string): string {
  return WASTE_CATEGORIES.includes(category as WasteCategory)
    ? COPY.harvest.wasteReasons[category as WasteCategory]
    : category
}

/**
 * recharts draws bars with no text a screen reader can reach, so the plot's `role="img"`
 * label carries the same figures. Built only from rows already on screen — a caption that
 * totalled or averaged them would be the client inventing a number (FE-5).
 */
export function barsSummary(rows: readonly BarDatum[], primaryLabel: string, secondaryLabel: string | null = null): string {
  const parts: string[] = []
  for (const row of rows) {
    parts.push(`${row.label} ${primaryLabel} ${kgWithUnit(row.value)}`)
    if (row.secondary !== null && secondaryLabel !== null) {
      parts.push(`${row.label} ${secondaryLabel} ${kgWithUnit(row.secondary)}`)
    }
  }
  return parts.join(COPY.common.listJoin)
}

/**
 * The month-to-date window every range screen opens with (§4.23/§4.24). The server rejects
 * `to <= from`, so on the first of a month the window opens one day back.
 */
export function defaultReportRange(): { from: string; to: string } {
  const today = isoDateToday()
  const monthStart = isoMonthStart()
  return { from: monthStart === today ? isoDateShift(-1) : monthStart, to: today }
}

export type RangeEdge = 'from' | 'to'
/**
 * The date window both range reports send. `api/routes/reports.ts` rejects `to <= from`, so the
 * far edge moves with the near one instead of the screen sending a pair the server refuses.
 */
export function nextRange(from: string, to: string, edge: RangeEdge, picked: string): { from: string; to: string } {
  if (edge === 'from') {
    return picked > to ? { from: picked, to: farmDateAdd(picked, 1) ?? to } : { from: picked, to }
  }
  return picked < from ? { from: farmDateAdd(picked, -1) ?? from, to: picked } : { from, to: picked }
}

/** §4.20: each hub card names the endpoint its numbers come from. */
export const REPORT_SOURCES = {
  pl: 'GET /cycles/:id/report/pl',
  performance: 'GET /cycles/:id/report/performance',
  chambers: 'GET /reports/chambers',
  waste: 'GET /reports/waste',
} as const
