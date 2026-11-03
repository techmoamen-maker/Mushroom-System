import type { ServerContext } from './context'
import { divRound } from './div-round'
import type { ListResult, WhereFilter } from './repo/repo'
import type { Grade } from '../../src/lib/data/schema/conventions'

/**
 * Read-path aggregation (INV-2, §7.6). Nothing is cached or stored; every number
 * is produced here from rows or from `repo.sum` over an indexed range.
 */

export async function listAll<T = Record<string, unknown>>(
  ctx: ServerContext,
  collection: string,
  filters: WhereFilter[],
): Promise<Array<T & { id: string }>> {
  // Firestore requires the first ordering field to be the field of a range filter, so a
  // range query cannot be paged by `created_at`. The plan's index list carries none of the
  // `(equality..., created_at)` shapes either, so only the range field is ever forced here.
  const rangeField = filters.find(
    (filter) =>
      filter.op === '<' || filter.op === '<=' || filter.op === '>' || filter.op === '>=',
  )?.field
  const sortField = rangeField ?? 'created_at'
  const out: Array<T & { id: string }> = []
  let cursor: string | null = null
  for (;;) {
    const page: ListResult<T & { id: string }> = await ctx.repo.list<T & { id: string }>(
      collection,
      {
      limit: 200,
      cursor,
      sortField,
      direction: 'asc',
      filters,
        includeDeleted: false,
      },
    )
    out.push(...page.data)
    cursor = page.next_cursor
    if (cursor === null) {
      return out
    }
  }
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
  byGrade: Record<Grade, GradeTotals>
  flushes: number[]
}

interface ProductionRow {
  grade: Grade
  flush_no: number
  net_weight_g: number
}

interface TransactionRow {
  invoice_id: string | null
  grade: Grade
  qty_milli: number
  unit_price_piastres: number
  is_return: boolean
}

/** Ids of invoices the owner has withdrawn; their lines are no longer revenue. */
export async function voidedInvoiceIds(ctx: ServerContext): Promise<Set<string>> {
  const invoices = await listAll<{ status: string }>(ctx, 'invoices', [
    { field: 'status', op: '==', value: 'void' },
  ])
  const ids = new Set<string>()
  for (const invoice of invoices) {
    if (typeof invoice.id === 'string') {
      ids.add(invoice.id)
    }
  }
  return ids
}

export async function cycleAggregates(
  ctx: ServerContext,
  cycleId: string,
): Promise<CycleAggregates> {
  const byGrade: Record<Grade, GradeTotals> = {
    A: { net_weight_g: 0, revenue_piastres: 0 },
    B: { net_weight_g: 0, revenue_piastres: 0 },
    C: { net_weight_g: 0, revenue_piastres: 0 },
  }
  let netWeightG = 0
  const flushes = new Set<number>()
  const production = await listAll<ProductionRow>(ctx, 'production', [
    { field: 'cycle_id', op: '==', value: cycleId },
  ])
  for (const row of production) {
    netWeightG += row.net_weight_g
    byGrade[row.grade].net_weight_g += row.net_weight_g
    flushes.add(row.flush_no)
  }

  let revenuePiastres = 0
  const transactions = await listAll<TransactionRow>(ctx, 'transactions', [
    { field: 'cycle_id', op: '==', value: cycleId },
  ])
  const voided = await voidedInvoiceIds(ctx)
  for (const line of transactions) {
    if (line.invoice_id !== null && voided.has(line.invoice_id)) {
      continue
    }
    const signedQty = line.is_return ? -line.qty_milli : line.qty_milli
    const value = divRound(signedQty * line.unit_price_piastres, 1000)
    revenuePiastres += value
    byGrade[line.grade].revenue_piastres += value
  }

  // Materials are the stock issues/waste that carry a frozen unit cost (§7.3).
  const movements = await listAll<{
    type: string
    qty_milli: number
    unit_cost_piastres: number
  }>(ctx, 'inventory_movements', [
    { field: 'cycle_id', op: '==', value: cycleId },
    { field: 'type', op: 'in', value: ['issue', 'waste'] },
  ])
  let materialsPiastres = 0
  for (const movement of movements) {
    materialsPiastres += divRound(
      movement.qty_milli * movement.unit_cost_piastres,
      1000,
    )
  }

  const labour = await listAll<{ amount_piastres: number }>(ctx, 'labour_entries', [
    { field: 'cycle_id', op: '==', value: cycleId },
  ])
  const labourDirectPiastres = labour.reduce((sum, row) => sum + row.amount_piastres, 0)

  // Maintenance has one money source: the approved expense ledger. `maintenance_logs` is the
  // maintenance *schedule* the PRD asks for (§7, prd.md:223 "تتبع مواعيد الصيانة لكل معدة") — no
  // approval step, no payment method, no screen writes it. Summing its `cost_piastres` on top of
  // the ledger charged one workshop job twice. PLAN §7.3 asked for a direct sum of both; PLAN
  // §13.28 records the deviation.
  const maintenanceExpenses = await listAll<{ amount_piastres: number }>(ctx, 'expenses', [
    { field: 'cycle_id', op: '==', value: cycleId },
    { field: 'expense_type', op: '==', value: 'maintenance' },
    { field: 'status', op: '==', value: 'approved' },
  ])
  const maintenancePiastres = maintenanceExpenses.reduce((sum, row) => sum + row.amount_piastres, 0)

  // Approved general/other spend tied to the cycle has no dedicated pool, and
  // the dashboard already counts it; leaving it out overstates the profit (INV-9).
  const otherExpenses = await listAll<{ amount_piastres: number }>(ctx, 'expenses', [
    { field: 'cycle_id', op: '==', value: cycleId },
    { field: 'expense_type', op: 'in', value: ['general', 'other'] },
    { field: 'status', op: '==', value: 'approved' },
  ])
  const otherExpensesPiastres = otherExpenses.reduce((sum, row) => sum + row.amount_piastres, 0)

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

/** `Σ divRound(qty_milli × unit_cost_piastres, 1000)` for one collection range. */
export async function materialsInRange(
  ctx: ServerContext,
  fromIso: string,
  toIso: string,
): Promise<number> {
  // A range filter on `occurred_at` must be the query's first ordering field, and the
  // `type` filter is applied here instead: an `in` filter on another field would need a
  // composite index, while the range alone is served by the automatic single-field index.
  const movements = await listAll<{
    type: string
    qty_milli: number
    unit_cost_piastres: number
  }>(ctx, 'inventory_movements', [
    { field: 'occurred_at', op: '>=', value: fromIso },
    { field: 'occurred_at', op: '<=', value: toIso },
  ])
  return movements.reduce(
    (sum, movement) =>
      movement.type === 'issue' || movement.type === 'waste'
        ? sum + divRound(movement.qty_milli * movement.unit_cost_piastres, 1000)
        : sum,
    0,
  )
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
