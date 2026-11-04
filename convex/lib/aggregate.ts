import { divRound } from './money'
import { matchesFilter, rowsForFilters, type GenericDb, type WhereFilter } from './db'

/**
 * Read-path aggregation over Convex tables.
 *
 * The row set is complete either way: `lib/db.ts:rowsForFilters` asks `convex/schema.ts` for an index
 * range when one can carry these filters, and falls back to the whole-table scan when none can, so a
 * cycle's totals never depend on how many rows the table happens to hold. Rows come back in scan order,
 * which is what the report code's output arrays are keyed off.
 */
export type AggregateRow = Record<string, unknown> & { id: string }

export async function listAll(
  db: GenericDb,
  collection: string,
  filters: WhereFilter[],
): Promise<AggregateRow[]> {
  const rows = (await rowsForFilters(db, collection, filters)) as AggregateRow[]
  return rows.filter((row) => {
    if (row['deleted_at'] !== null && row['deleted_at'] !== undefined) {
      return false
    }
    return filters.every((filter) => matchesFilter(row, filter))
  })
}

export interface GradeTotals {
  net_weight_g: number
  revenue_piastres: number
}

export interface CycleAggregates {
  netWeightG: number
  revenuePiastres: number
  materialsPiastres: number
  labourDirectPiastres: number
  maintenancePiastres: number
  otherExpensesPiastres: number
  byGrade: Record<'A' | 'B' | 'C', GradeTotals>
  flushes: number[]
}

/** Ids of invoices the owner has withdrawn; their lines are no longer revenue. */
export async function voidedInvoiceIds(db: GenericDb): Promise<Set<string>> {
  const invoices = await listAll(db, 'invoices', [
    { field: 'status', op: '==', value: 'void' },
  ])
  const ids = new Set<string>()
  for (const invoice of invoices) {
    if (typeof invoice['id'] === 'string') {
      ids.add(invoice['id'])
    }
  }
  return ids
}

function amount(row: Record<string, unknown>, field: string): number {
  const value = row[field]
  return typeof value === 'number' ? value : 0
}

export async function cycleAggregates(
  db: GenericDb,
  cycleId: string,
): Promise<CycleAggregates> {
  const byGrade: Record<'A' | 'B' | 'C', GradeTotals> = {
    A: { net_weight_g: 0, revenue_piastres: 0 },
    B: { net_weight_g: 0, revenue_piastres: 0 },
    C: { net_weight_g: 0, revenue_piastres: 0 },
  }
  let netWeightG = 0
  const flushes = new Set<number>()
  const production = await listAll(db, 'production', [
    { field: 'cycle_id', op: '==', value: cycleId },
  ])
  for (const row of production) {
    const weight = amount(row, 'net_weight_g')
    netWeightG += weight
    const grade = row['grade'] as 'A' | 'B' | 'C'
    byGrade[grade].net_weight_g += weight
    const flush = row['flush_no']
    if (typeof flush === 'number') {
      flushes.add(flush)
    }
  }

  let revenuePiastres = 0
  const transactions = await listAll(db, 'transactions', [
    { field: 'cycle_id', op: '==', value: cycleId },
  ])
  const voided = await voidedInvoiceIds(db)
  for (const line of transactions) {
    const invoiceId = line['invoice_id']
    if (typeof invoiceId === 'string' && voided.has(invoiceId)) {
      continue
    }
    const qty = amount(line, 'qty_milli')
    const price = amount(line, 'unit_price_piastres')
    const signedQty = line['is_return'] === true ? -qty : qty
    const value = divRound(signedQty * price, 1000)
    revenuePiastres += value
    const grade = line['grade'] as 'A' | 'B' | 'C'
    byGrade[grade].revenue_piastres += value
  }

  const movements = await listAll(db, 'inventory_movements', [
    { field: 'cycle_id', op: '==', value: cycleId },
    { field: 'type', op: 'in', value: ['issue', 'waste'] },
  ])
  let materialsPiastres = 0
  for (const movement of movements) {
    materialsPiastres += divRound(
      amount(movement, 'qty_milli') * amount(movement, 'unit_cost_piastres'),
      1000,
    )
  }

  const labour = await listAll(db, 'labour_entries', [
    { field: 'cycle_id', op: '==', value: cycleId },
  ])
  const labourDirectPiastres = labour.reduce((sum, row) => sum + amount(row, 'amount_piastres'), 0)

  // Maintenance has one money source: the approved expense ledger. `maintenance_logs` is the
  // maintenance *schedule* (PRD §7, "تتبع مواعيد الصيانة لكل معدة") — no approval step, no payment
  // method, and nothing in the app writes it. Summing its `cost_piastres` on top of the ledger
  // charged one workshop job twice. PLAN §13.28 records the deviation from PLAN §7.3.
  const maintenanceExpenses = await listAll(db, 'expenses', [
    { field: 'cycle_id', op: '==', value: cycleId },
    { field: 'expense_type', op: '==', value: 'maintenance' },
    { field: 'status', op: '==', value: 'approved' },
  ])
  const maintenancePiastres = maintenanceExpenses.reduce(
    (sum, row) => sum + amount(row, 'amount_piastres'),
    0,
  )

  const otherExpenses = await listAll(db, 'expenses', [
    { field: 'cycle_id', op: '==', value: cycleId },
    { field: 'expense_type', op: 'in', value: ['general', 'other'] },
    { field: 'status', op: '==', value: 'approved' },
  ])
  const otherExpensesPiastres = otherExpenses.reduce(
    (sum, row) => sum + amount(row, 'amount_piastres'),
    0,
  )

  return {
    netWeightG,
    revenuePiastres,
    materialsPiastres,
    labourDirectPiastres,
    maintenancePiastres,
    otherExpensesPiastres,
    byGrade,
    flushes: [...flushes].sort((a, b) => a - b),
  }
}

export interface MonthSlice {
  period: string
  overlap_days: number
}

/** Calendar months overlapped by an inclusive date range, with overlap days. */
export function monthsBetween(startDate: string, endDate: string): MonthSlice[] {
  const start = new Date(`${startDate.slice(0, 10)}T00:00:00.000Z`)
  const end = new Date(`${endDate.slice(0, 10)}T00:00:00.000Z`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return []
  }
  const out: MonthSlice[] = []
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1))
  while (cursor <= end) {
    const monthStart = new Date(cursor)
    const monthEnd = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0))
    const overlapStart = monthStart < start ? start : monthStart
    const overlapEnd = monthEnd > end ? end : monthEnd
    const overlap = Math.floor((overlapEnd.getTime() - overlapStart.getTime()) / 86_400_000) + 1
    if (overlap > 0) {
      out.push({
        period: `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`,
        overlap_days: overlap,
      })
    }
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  }
  return out
}

/** Latest active cycle for a chamber, by start_date (mirrors telemetry's helper). */
export async function activeCycleForChamber(
  db: GenericDb,
  chamberId: string,
): Promise<Record<string, unknown> | null> {
  const rows = await listAll(db, 'cycles', [
    { field: 'greenhouse_id', op: '==', value: chamberId },
    { field: 'status', op: '==', value: 'active' },
  ])
  let latest: Record<string, unknown> | null = null
  for (const row of rows) {
    if (latest === null || String(row['start_date'] ?? '') > String(latest['start_date'] ?? '')) {
      latest = row
    }
  }
  return latest
}

export interface PhaseLimits {
  air_temp_min_milli: number | null
  air_temp_max_milli: number | null
  humidity_min_milli: number | null
  humidity_max_milli: number | null
  co2_max_milli: number | null
}

/** Phase thresholds live under `settings.thresholds.thresholds[phase]`. */
export async function phaseLimitsForCycle(
  db: GenericDb,
  cycleId: string | null,
): Promise<PhaseLimits | null> {
  if (cycleId === null) {
    return null
  }
  const cycle = await findById(db, 'cycles', cycleId)
  if (cycle === null) {
    return null
  }
  const settings = await findById(db, 'settings', 'thresholds')
  if (settings === null) {
    return null
  }
  const thresholds = settings['thresholds'] as Record<string, unknown> | null | undefined
  const phase = String(cycle['current_phase'])
  const entry = thresholds?.[phase]
  return (entry as PhaseLimits | undefined) ?? null
}

export async function findById(
  db: GenericDb,
  collection: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const found = await db
    .query(collection)
    .withIndex('by_app_id', (q: any) => q.eq('id', id))
    .first()
  return (found as Record<string, unknown> | null) ?? null
}
