import { v } from 'convex/values'
import { internalQuery } from './_generated/server'
import {
  activeCycleForChamber,
  cycleAggregates,
  findById,
  listAll,
  monthsBetween,
  voidedInvoiceIds,
} from './lib/aggregate'
import { allocatePool } from './lib/allocation'
import type { GenericDb } from './lib/db'
import { findRowByAppId, genericDb, withoutSystemFields } from './lib/db'
import { ApiError } from './lib/errors'
import {
  beBasisPoints,
  costPerKgPiastres,
  gradeCostPerKgPiastres,
  monthlyDepreciationPiastres,
  monthlyOverlapPiastres,
  monthlyRentPiastres,
  operatingDays,
  pnl,
  rentForOperatingDays,
} from './lib/cost_engine'
import { divRound } from './lib/money'
import { requirePermission, type AuthUser } from './lib/guards'
import { guard, resultValidator } from './lib/result'
import type { UserRole } from './lib/constants'

const GRADES = ['A', 'B', 'C'] as const

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const outcomeValidator = v.object({
  status: v.number(),
  body: v.any(),
  replayed: v.boolean(),
})

function authFrom(args: { userId: string; role: string }): AuthUser {
  return { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }
}

async function loadCycle(db: GenericDb, id: string): Promise<Record<string, unknown>> {
  const row = await findRowByAppId(db, 'cycles', id)
  if (row === null) {
    throw ApiError.make('NOT_FOUND')
  }
  if (row.doc['deleted_at'] !== null && row.doc['deleted_at'] !== undefined) {
    throw ApiError.make('NOT_FOUND')
  }
  return row.doc
}

async function loadGreenhouse(
  db: GenericDb,
  id: string,
): Promise<Record<string, unknown>> {
  const row = await findRowByAppId(db, 'greenhouses', id)
  if (row === null) {
    throw ApiError.make('NOT_FOUND', { field: 'greenhouse_id' })
  }
  if (row.doc['deleted_at'] !== null && row.doc['deleted_at'] !== undefined) {
    throw ApiError.make('NOT_FOUND', { field: 'greenhouse_id' })
  }
  return row.doc
}

function amount(row: Record<string, unknown>, field: string): number {
  return typeof row[field] === 'number' ? (row[field] as number) : 0
}

async function utilitiesForChamber(
  db: GenericDb,
  chamberId: string,
  months: Array<{ period: string; overlap_days: number }>,
): Promise<number> {
  if (months.length === 0) {
    return 0
  }
  const readings = await listAll(db, 'utility_readings', [
    { field: 'chamber_id', op: '==', value: chamberId },
  ])
  const byPeriod = new Map<string, number>()
  for (const reading of readings) {
    const period = String(reading['period'])
    byPeriod.set(period, (byPeriod.get(period) ?? 0) + amount(reading, 'amount_piastres'))
  }
  let total = 0
  for (const month of months) {
    total += monthlyOverlapPiastres(byPeriod.get(month.period) ?? 0, month.overlap_days)
  }
  return total
}

async function depreciationForChamber(
  db: GenericDb,
  chamberId: string,
  days: number,
): Promise<number> {
  const assets = await listAll(db, 'assets', [
    { field: 'chamber_id', op: '==', value: chamberId },
    { field: 'is_active', op: '==', value: true },
  ])
  let total = 0
  for (const asset of assets) {
    if (asset['depreciation_method'] !== 'straight_line') {
      continue
    }
    const monthly = monthlyDepreciationPiastres(
      amount(asset, 'purchase_value_piastres'),
      amount(asset, 'salvage_value_piastres'),
      amount(asset, 'useful_life_months'),
    )
    total += divRound(monthly * days, 30)
  }
  return total
}

async function fixedLabourForChamber(
  db: GenericDb,
  chamberId: string,
  months: Array<{ period: string; overlap_days: number }>,
): Promise<number> {
  const employees = await listAll(db, 'employees', [
    { field: 'chamber_id', op: '==', value: chamberId },
    { field: 'is_active', op: '==', value: true },
  ])
  let total = 0
  for (const employee of employees) {
    const payslips = await listAll(db, 'payroll_entries', [
      { field: 'employee_id', op: '==', value: employee['id'] },
    ])
    for (const payslip of payslips) {
      const month = months.find((entry) => entry.period === payslip['period'])
      if (month !== undefined) {
        total += monthlyOverlapPiastres(amount(payslip, 'amount_piastres'), month.overlap_days)
      }
    }
  }
  return total
}

export const cyclePl = internalQuery({
  args: { userId: v.string(), role: roleValidator, id: v.string() },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'reports.financial')
      const db = genericDb(ctx)
      const cycle = await loadCycle(db, args.id)
      const greenhouse = await loadGreenhouse(db, String(cycle['greenhouse_id']))
      const now = new Date()
      const start = String(cycle['start_date']).slice(0, 10)
      const end = String(cycle['closed_at'] ?? now.toISOString()).slice(0, 10)
      const days = operatingDays({
        startDate: String(cycle['start_date']),
        endDate: (cycle['closed_at'] as string | null) ?? null,
        now,
      })
      const aggregates = await cycleAggregates(db, args.id)
      const months = monthsBetween(start, end)
      const monthlyRent = monthlyRentPiastres(
        typeof greenhouse['rent_amount_piastres'] === 'number'
          ? greenhouse['rent_amount_piastres']
          : null,
        (greenhouse['rent_period'] as 'monthly' | 'annual' | null) ?? null,
      )
      const rent = rentForOperatingDays(monthlyRent, days)
      const utilities = await utilitiesForChamber(db, String(cycle['greenhouse_id']), months)
      const depreciation = await depreciationForChamber(db, String(cycle['greenhouse_id']), days)
      const fixedLabour = await fixedLabourForChamber(db, String(cycle['greenhouse_id']), months)
      const result = pnl({
        sales: aggregates.revenuePiastres,
        materials: aggregates.materialsPiastres,
        labour: aggregates.labourDirectPiastres + fixedLabour,
        rent,
        utilities,
        depreciation,
        maintenance: aggregates.maintenancePiastres,
        other: aggregates.otherExpensesPiastres,
      })
      return {
        status: 200,
        body: {
          data: {
            cycle_id: args.id,
            amended: cycle['amended_after_close'] === true,
            operating_days: days,
            initial_investment_piastres: cycle['initial_investment_piastres'] ?? null,
            sales_piastres: aggregates.revenuePiastres,
            pools: result.pools,
            fixed_labour_piastres: fixedLabour,
            total_cost_piastres: result.total_cost_piastres,
            net_profit_piastres: result.net_profit_piastres,
            by_grade: GRADES.map((grade) => ({
              grade,
              net_weight_g: aggregates.byGrade[grade].net_weight_g,
              revenue_piastres: aggregates.byGrade[grade].revenue_piastres,
              cost_per_kg_piastres: gradeCostPerKgPiastres(
                result.total_cost_piastres,
                aggregates.byGrade[grade].net_weight_g,
                aggregates.netWeightG,
              ),
            })),
          },
        },
        replayed: false,
      }
    })
  },
})

export const cyclePerformance = internalQuery({
  args: { userId: v.string(), role: roleValidator, id: v.string() },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'reports.read')
      const db = genericDb(ctx)
      const cycle = await loadCycle(db, args.id)
      const greenhouse = await loadGreenhouse(db, String(cycle['greenhouse_id']))
      const now = new Date()
      const days = operatingDays({
        startDate: String(cycle['start_date']),
        endDate: (cycle['closed_at'] as string | null) ?? null,
        now,
      })
      const aggregates = await cycleAggregates(db, args.id)
      const be = beBasisPoints(
        aggregates.netWeightG,
        typeof cycle['compost_dry_weight_g'] === 'number'
          ? cycle['compost_dry_weight_g']
          : null,
      )
      const months = monthsBetween(
        String(cycle['start_date']).slice(0, 10),
        String(cycle['closed_at'] ?? now.toISOString()).slice(0, 10),
      )
      const monthlyRent = monthlyRentPiastres(
        typeof greenhouse['rent_amount_piastres'] === 'number'
          ? greenhouse['rent_amount_piastres']
          : null,
        (greenhouse['rent_period'] as 'monthly' | 'annual' | null) ?? null,
      )
      const utilities = await utilitiesForChamber(db, String(cycle['greenhouse_id']), months)
      const depreciation = await depreciationForChamber(db, String(cycle['greenhouse_id']), days)
      const fixedLabour = await fixedLabourForChamber(db, String(cycle['greenhouse_id']), months)
      const result = pnl({
        sales: aggregates.revenuePiastres,
        materials: aggregates.materialsPiastres,
        labour: aggregates.labourDirectPiastres + fixedLabour,
        rent: rentForOperatingDays(monthlyRent, days),
        utilities,
        depreciation,
        maintenance: aggregates.maintenancePiastres,
        other: aggregates.otherExpensesPiastres,
      })
      const shelfArea =
        typeof greenhouse['shelf_area_cm2'] === 'number' ? greenhouse['shelf_area_cm2'] : null
      return {
        status: 200,
        body: {
          data: {
            cycle_id: args.id,
            amended: cycle['amended_after_close'] === true,
            operating_days: days,
            net_weight_g: aggregates.netWeightG,
            be_bp: be,
            ...(be === null ? { be_reason: 'BE_INPUT_MISSING' } : {}),
            yield_g_per_m2:
              shelfArea === null || shelfArea === 0
                ? null
                : divRound(aggregates.netWeightG * 10_000, shelfArea),
            total_cost_piastres: result.total_cost_piastres,
            cost_per_kg_piastres: costPerKgPiastres(
              result.total_cost_piastres,
              aggregates.netWeightG,
            ),
            flushes: aggregates.flushes,
            net_profit_piastres: result.net_profit_piastres,
          },
        },
        replayed: false,
      }
    })
  },
})

export const overheadAllocation = internalQuery({
  args: { userId: v.string(), role: roleValidator, period: v.union(v.string(), v.null()) },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'reports.financial')
      const period = args.period
      if (period === null || !/^\d{4}-\d{2}$/.test(period)) {
        throw ApiError.make('PERIOD_INVALID')
      }
      const db = genericDb(ctx)
      const now = new Date()
      const monthStart = `${period}-01T00:00:00.000Z`
      const endDate = new Date(`${period}-01T00:00:00.000Z`)
      endDate.setUTCMonth(endDate.getUTCMonth() + 1)
      endDate.setUTCDate(0)
      const monthEnd = `${endDate.toISOString().slice(0, 10)}T23:59:59.999Z`
      const overheadExpenses = await listAll(db, 'expenses', [
        { field: 'allocated_from', op: '==', value: 'farm_overhead' },
        { field: 'occurred_at', op: '>=', value: monthStart },
        { field: 'occurred_at', op: '<=', value: monthEnd },
        { field: 'status', op: '==', value: 'approved' },
      ])
      const pool = overheadExpenses.reduce(
        (sum, expense) => sum + amount(expense, 'amount_piastres'),
        0,
      )
      const greenhouses = await listAll(db, 'greenhouses', [])
      const cycles = await listAll(db, 'cycles', [])
      const recipients = greenhouses.map((greenhouse) => {
        let days = 0
        for (const cycle of cycles) {
          if (String(cycle['greenhouse_id']) !== String(greenhouse['id'])) {
            continue
          }
          const cycleStart = String(cycle['start_date']).slice(0, 10)
          const overlapStart = cycleStart > `${period}-01` ? cycleStart : `${period}-01`
          const cycleEnd = String(cycle['closed_at'] ?? now.toISOString()).slice(0, 10)
          const monthEndDay = endDate.toISOString().slice(0, 10)
          const overlapEnd = cycleEnd < monthEndDay ? cycleEnd : monthEndDay
          if (overlapEnd >= overlapStart) {
            days += operatingDays({
              startDate: overlapStart,
              endDate: overlapEnd,
              now,
            })
          }
        }
        const area =
          typeof greenhouse['shelf_area_cm2'] === 'number' ? greenhouse['shelf_area_cm2'] : 0
        return {
          id: String(greenhouse['id']),
          weight: area * days,
          days,
          area_cm2: greenhouse['shelf_area_cm2'] ?? null,
        }
      })
      const allocation = allocatePool(
        pool,
        recipients.map((recipient) => ({ id: recipient.id, weight: recipient.weight })),
      )
      const byId = new Map(recipients.map((recipient) => [recipient.id, recipient]))
      return {
        status: 200,
        body: {
          data: {
            period,
            basis: 'area_days',
            pool_piastres: pool,
            total_weight: allocation.total_weight,
            unallocated_piastres: allocation.unallocated_piastres,
            chambers: allocation.shares.map((share) => ({
              chamber_id: share.id,
              shelf_area_cm2: byId.get(share.id)?.area_cm2 ?? null,
              operating_days: byId.get(share.id)?.days ?? 0,
              weight: share.weight,
              share_piastres: share.share_piastres,
            })),
          },
        },
        replayed: false,
      }
    })
  },
})

export const dashboardKpis = internalQuery({
  args: {
    userId: v.string(),
    role: roleValidator,
    from: v.union(v.string(), v.null()),
    to: v.union(v.string(), v.null()),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'reports.read')
      if (args.from === null || args.to === null) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'from' })
      }
      const fromMs = Date.parse(args.from)
      const toMs = Date.parse(args.to)
      if (Number.isNaN(fromMs) || Number.isNaN(toMs) || toMs <= fromMs) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'from' })
      }
      if (toMs - fromMs > 31 * 86_400_000) {
        throw ApiError.make('RANGE_TOO_LARGE', { max_days: 31 })
      }
      const db = genericDb(ctx)
      const lines = await listAll(db, 'transactions', [
        { field: 'created_at', op: '>=', value: args.from },
        { field: 'created_at', op: '<=', value: args.to },
      ])
      const expenses = await listAll(db, 'expenses', [
        { field: 'occurred_at', op: '>=', value: args.from },
        { field: 'occurred_at', op: '<=', value: args.to },
        { field: 'status', op: '==', value: 'approved' },
      ])
      const production = await listAll(db, 'production', [
        { field: 'harvest_date', op: '>=', value: args.from.slice(0, 10) },
        { field: 'harvest_date', op: '<=', value: args.to.slice(0, 10) },
      ])
      const byCycle = new Map<string, { revenue: number; expenses: number }>()
      const voided = await voidedInvoiceIds(db)
      let revenue = 0
      for (const line of lines) {
        const invoiceId = line['invoice_id']
        if (typeof invoiceId === 'string' && voided.has(invoiceId)) {
          continue
        }
        const qty = amount(line, 'qty_milli')
        const price = amount(line, 'unit_price_piastres')
        const signed = line['is_return'] === true ? -qty : qty
        const value = divRound(signed * price, 1000)
        revenue += value
        const cycleKey = String(line['cycle_id'])
        const entry = byCycle.get(cycleKey) ?? { revenue: 0, expenses: 0 }
        entry.revenue += value
        byCycle.set(cycleKey, entry)
      }
      let expenseTotal = 0
      for (const expense of expenses) {
        const value = amount(expense, 'amount_piastres')
        expenseTotal += value
        const cycleKey = String(expense['cycle_id'])
        const entry = byCycle.get(cycleKey) ?? { revenue: 0, expenses: 0 }
        entry.expenses += value
        byCycle.set(cycleKey, entry)
      }
      const netWeight = production.reduce((sum, row) => sum + amount(row, 'net_weight_g'), 0)
      let gross = 0
      let dry = 0
      const cycleIds = [...byCycle.keys()]
      for (const cycleId of cycleIds) {
        const cycle = await findById(db, 'cycles', cycleId)
        if (cycle === null || cycle['compost_dry_weight_g'] === null) {
          continue
        }
        const productionForCycle = production
          .filter((row) => row['cycle_id'] === cycleId)
          .reduce((sum, row) => sum + amount(row, 'net_weight_g'), 0)
        gross += productionForCycle
        dry += typeof cycle['compost_dry_weight_g'] === 'number' ? cycle['compost_dry_weight_g'] : 0
      }
      return {
        status: 200,
        body: {
          data: {
            from: args.from,
            to: args.to,
            revenue_piastres: revenue,
            expenses_piastres: expenseTotal,
            // P1-10, decided 2026-11-03: this window subtracts only the approved expense ledger, while
            // the cycle P&L (`net_profit_piastres`, lib/cost_engine.ts) absorbs rent, depreciation,
            // utilities, labour and stock issues. The window says `margin`; PLAN §13.29.
            margin_piastres: revenue - expenseTotal,
            net_weight_g: netWeight,
            be_bp: dry > 0 ? beBasisPoints(gross, dry) : null,
            cycles: cycleIds.map((cycleId) => ({
              cycle_id: cycleId,
              revenue_piastres: byCycle.get(cycleId)?.revenue ?? 0,
              expenses_piastres: byCycle.get(cycleId)?.expenses ?? 0,
              margin_piastres:
                (byCycle.get(cycleId)?.revenue ?? 0) - (byCycle.get(cycleId)?.expenses ?? 0),
            })),
          },
        },
        replayed: false,
      }
    })
  },
})

export const chamberByCode = internalQuery({
  args: { userId: v.string(), role: roleValidator, code: v.string() },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'cycles.read')
      const db = genericDb(ctx)
      const matches = await listAll(db, 'greenhouses', [
        { field: 'code', op: '==', value: args.code },
      ])
      matches.sort((a, b) => String(a['created_at']).localeCompare(String(b['created_at'])))
      const chamber = matches[0]
      if (chamber === undefined) {
        throw ApiError.make('NOT_FOUND', { field: 'code' })
      }
      const active = await activeCycleForChamber(db, String(chamber['id']))
      return {
        status: 200,
        body: {
          data: {
            chamber: withoutSystemFields(chamber),
            active_cycle: active === null ? null : withoutSystemFields(active),
          },
        },
        replayed: false,
      }
    })
  },
})

export const forecastHarvest = internalQuery({
  args: { userId: v.string(), role: roleValidator, chamberId: v.union(v.string(), v.null()) },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'reports.read')
      if (args.chamberId === null) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'chamber_id' })
      }
      const db = genericDb(ctx)
      const cycles = await listAll(db, 'cycles', [
        { field: 'greenhouse_id', op: '==', value: args.chamberId },
      ])
      const now = new Date()
      const dayMs = 86_400_000
      let kg24 = 0
      let kg48 = 0
      let harvests = 0
      for (const cycle of cycles) {
        const rows = await listAll(db, 'production', [
          { field: 'cycle_id', op: '==', value: cycle['id'] },
        ])
        for (const row of rows) {
          const age = now.getTime() - Date.parse(`${String(row['harvest_date'])}T00:00:00.000Z`)
          const weight = amount(row, 'net_weight_g')
          if (age >= -dayMs && age <= dayMs) {
            kg24 += weight
          }
          if (age >= -dayMs && age <= 2 * dayMs) {
            kg48 += weight
          }
          harvests += 1
        }
      }
      if (harvests < 3) {
        return {
          status: 200,
          body: {
            data: {
              kg_24h: null,
              kg_48h: null,
              basis_days: 0,
              confidence: 'low',
              reason: 'INSUFFICIENT_HISTORY',
            },
          },
          replayed: false,
        }
      }
      return {
        status: 200,
        body: {
          data: {
            kg_24h: divRound(kg24, 1000),
            kg_48h: divRound(kg48, 1000),
            basis_days: 2,
            confidence: harvests >= 10 ? 'medium' : 'low',
          },
        },
        replayed: false,
      }
    })
  },
})

export const chambersReport = internalQuery({
  args: {
    userId: v.string(),
    role: roleValidator,
    from: v.union(v.string(), v.null()),
    to: v.union(v.string(), v.null()),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'reports.read')
      const from = args.from ?? '1970-01-01'
      const to = args.to ?? '2999-12-31'
      const db = genericDb(ctx)
      const greenhouses = await listAll(db, 'greenhouses', [])
      const cycles = await listAll(db, 'cycles', [])
      const production = await listAll(db, 'production', [
        { field: 'harvest_date', op: '>=', value: from.slice(0, 10) },
        { field: 'harvest_date', op: '<=', value: to.slice(0, 10) },
      ])
      const waste = await listAll(db, 'waste_logs', [
        { field: 'occurred_at', op: '>=', value: from },
        { field: 'occurred_at', op: '<=', value: to },
      ])
      const out = greenhouses.map((greenhouse) => {
        const cycleIds = new Set(
          cycles
            .filter((cycle) => String(cycle['greenhouse_id']) === String(greenhouse['id']))
            .map((cycle) => String(cycle['id'])),
        )
        return {
          chamber_id: greenhouse['id'],
          name: greenhouse['name'],
          cycles: cycleIds.size,
          yield_g: production
            .filter((row) => cycleIds.has(String(row['cycle_id'])))
            .reduce((sum, row) => sum + amount(row, 'net_weight_g'), 0),
          waste_g: waste
            .filter((row) => row['chamber_id'] === greenhouse['id'])
            .reduce((sum, row) => sum + amount(row, 'qty_g'), 0),
        }
      })
      return { status: 200, body: { data: out }, replayed: false }
    })
  },
})

export const wasteReport = internalQuery({
  args: {
    userId: v.string(),
    role: roleValidator,
    from: v.union(v.string(), v.null()),
    to: v.union(v.string(), v.null()),
    category: v.union(v.string(), v.null()),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'reports.read')
      const from = args.from ?? '1970-01-01'
      const to = args.to ?? '2999-12-31'
      const db = genericDb(ctx)
      const filters: Array<{ field: string; op: '>=' | '<=' | '=='; value: unknown }> = [
        { field: 'occurred_at', op: '>=', value: from },
        { field: 'occurred_at', op: '<=', value: to },
      ]
      if (args.category !== null) {
        filters.push({ field: 'category', op: '==', value: args.category })
      }
      const waste = await listAll(db, 'waste_logs', filters)
      const byCategory = new Map<string, number>()
      for (const row of waste) {
        const category = String(row['category'])
        byCategory.set(category, (byCategory.get(category) ?? 0) + amount(row, 'qty_g'))
      }
      return {
        status: 200,
        body: {
          data: [...byCategory.entries()].map(([category, qty]) => ({
            category,
            qty_g: qty,
          })),
        },
        replayed: false,
      }
    })
  },
})
