import { Router } from 'express'
import type { ServerContext } from '../lib/context'
import { cycleAggregates, listAll, monthsBetween, voidedInvoiceIds } from '../lib/aggregate'
import { allocatePool } from '../lib/allocation'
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
} from '../lib/cost-engine'
import { ApiError, sendData } from '../lib/errors'
import { permissionMiddleware } from '../lib/guards'
import { asyncRoute } from '../lib/http'
import { divRound } from '../lib/div-round'
import type { WhereFilter } from '../lib/repo/repo'
import { GRADES, type Grade } from '../../src/lib/data/schema/conventions'
import type { AssetDoc, EmployeeDoc, GreenhouseDoc, PayrollEntryDoc, UtilityReadingDoc } from '../../src/lib/data/schema'
import type { CycleDoc } from '../../src/lib/data/schema'

interface CycleLike extends CycleDoc {
  id: string
}

async function loadCycle(ctx: ServerContext, id: string): Promise<CycleLike> {
  const doc = await ctx.repo.get('cycles', id)
  if (doc === null) {
    throw ApiError.make('NOT_FOUND')
  }
  return doc as unknown as CycleLike
}

async function loadGreenhouse(ctx: ServerContext, id: string): Promise<GreenhouseDoc> {
  const doc = await ctx.repo.get('greenhouses', id)
  if (doc === null) {
    throw ApiError.make('NOT_FOUND', { field: 'greenhouse_id' })
  }
  return doc as unknown as GreenhouseDoc
}

function cycleWindow(cycle: CycleLike, now: Date): { start: string; end: string } {
  return {
    start: cycle.start_date.slice(0, 10),
    end: (cycle.closed_at ?? now.toISOString()).slice(0, 10),
  }
}

async function utilitiesForChamber(
  ctx: ServerContext,
  chamberId: string,
  months: Array<{ period: string; overlap_days: number }>,
): Promise<number> {
  if (months.length === 0) {
    return 0
  }
  const readings = await listAll<UtilityReadingDoc>(ctx, 'utility_readings', [
    { field: 'chamber_id', op: '==', value: chamberId },
  ])
  const byPeriod = new Map<string, number>()
  for (const reading of readings) {
    byPeriod.set(reading.period, (byPeriod.get(reading.period) ?? 0) + reading.amount_piastres)
  }
  let total = 0
  for (const month of months) {
    total += monthlyOverlapPiastres(byPeriod.get(month.period) ?? 0, month.overlap_days)
  }
  return total
}

async function depreciationForChamber(
  ctx: ServerContext,
  chamberId: string,
  days: number,
): Promise<number> {
  const assets = await listAll<AssetDoc>(ctx, 'assets', [
    { field: 'chamber_id', op: '==', value: chamberId },
    { field: 'is_active', op: '==', value: true },
  ])
  let total = 0
  for (const asset of assets) {
    if (asset.depreciation_method !== 'straight_line') {
      continue
    }
    const monthly = monthlyDepreciationPiastres(
      asset.purchase_value_piastres,
      asset.salvage_value_piastres,
      asset.useful_life_months,
    )
    total += divRound(monthly * days, 30)
  }
  return total
}

async function fixedLabourForChamber(
  ctx: ServerContext,
  chamberId: string,
  months: Array<{ period: string; overlap_days: number }>,
): Promise<number> {
  const employees = await listAll<EmployeeDoc>(ctx, 'employees', [
    { field: 'chamber_id', op: '==', value: chamberId },
    { field: 'is_active', op: '==', value: true },
  ])
  let total = 0
  for (const employee of employees) {
    const payslips = await listAll<PayrollEntryDoc>(ctx, 'payroll_entries', [
      { field: 'employee_id', op: '==', value: employee.id },
    ])
    for (const payslip of payslips) {
      const month = months.find((entry) => entry.period === payslip.period)
      if (month !== undefined) {
        total += monthlyOverlapPiastres(payslip.amount_piastres, month.overlap_days)
      }
    }
  }
  return total
}

export function reportsRoute(ctx: ServerContext): Router {
  const router = Router()

  router.get(
    '/cycles/:id/report/pl',
    permissionMiddleware(ctx, 'reports.financial'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const cycle = await loadCycle(ctx, id)
      const greenhouse = await loadGreenhouse(ctx, cycle.greenhouse_id)
      const now = ctx.now()
      const window = cycleWindow(cycle, now)
      const days = operatingDays({ startDate: cycle.start_date, endDate: cycle.closed_at, now })
      const aggregates = await cycleAggregates(ctx, id)
      const months = monthsBetween(window.start, window.end)

      const monthlyRent = monthlyRentPiastres(greenhouse.rent_amount_piastres, greenhouse.rent_period)
      const rent = rentForOperatingDays(monthlyRent, days)
      const utilities = await utilitiesForChamber(ctx, cycle.greenhouse_id, months)
      const depreciation = await depreciationForChamber(ctx, cycle.greenhouse_id, days)
      const fixedLabour = await fixedLabourForChamber(ctx, cycle.greenhouse_id, months)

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

      sendData(res, {
        cycle_id: id,
        amended: cycle.amended_after_close === true,
        operating_days: days,
        initial_investment_piastres: cycle.initial_investment_piastres,
        sales_piastres: aggregates.revenuePiastres,
        pools: result.pools,
        fixed_labour_piastres: fixedLabour,
        total_cost_piastres: result.total_cost_piastres,
        net_profit_piastres: result.net_profit_piastres,
        by_grade: GRADES.map((grade: Grade) => ({
          grade,
          net_weight_g: aggregates.byGrade[grade].net_weight_g,
          revenue_piastres: aggregates.byGrade[grade].revenue_piastres,
          cost_per_kg_piastres: gradeCostPerKgPiastres(
            result.total_cost_piastres,
            aggregates.byGrade[grade].net_weight_g,
            aggregates.netWeightG,
          ),
        })),
      })
    }),
  )

  router.get(
    '/cycles/:id/report/performance',
    permissionMiddleware(ctx, 'reports.read'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const cycle = await loadCycle(ctx, id)
      const greenhouse = await loadGreenhouse(ctx, cycle.greenhouse_id)
      const now = ctx.now()
      const days = operatingDays({ startDate: cycle.start_date, endDate: cycle.closed_at, now })
      const aggregates = await cycleAggregates(ctx, id)
      const be = beBasisPoints(aggregates.netWeightG, cycle.compost_dry_weight_g)
      const months = monthsBetween(
        cycle.start_date.slice(0, 10),
        (cycle.closed_at ?? now.toISOString()).slice(0, 10),
      )
      const monthlyRent = monthlyRentPiastres(greenhouse.rent_amount_piastres, greenhouse.rent_period)
      const utilities = await utilitiesForChamber(ctx, cycle.greenhouse_id, months)
      const depreciation = await depreciationForChamber(ctx, cycle.greenhouse_id, days)
      const fixedLabour = await fixedLabourForChamber(ctx, cycle.greenhouse_id, months)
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

      sendData(res, {
        cycle_id: id,
        amended: cycle.amended_after_close === true,
        operating_days: days,
        net_weight_g: aggregates.netWeightG,
        be_bp: be,
        ...(be === null ? { be_reason: 'BE_INPUT_MISSING' } : {}),
        yield_g_per_m2:
          greenhouse.shelf_area_cm2 === null || greenhouse.shelf_area_cm2 === 0
            ? null
            : divRound(aggregates.netWeightG * 10_000, greenhouse.shelf_area_cm2),
        total_cost_piastres: result.total_cost_piastres,
        cost_per_kg_piastres: costPerKgPiastres(result.total_cost_piastres, aggregates.netWeightG),
        flushes: aggregates.flushes,
        net_profit_piastres: result.net_profit_piastres,
      })
    }),
  )

  router.get(
    '/reports/overhead-allocation',
    permissionMiddleware(ctx, 'reports.financial'),
    asyncRoute(async (req, res) => {
      const period = req.query['period']
      if (typeof period !== 'string' || !/^\d{4}-\d{2}$/.test(period)) {
        throw ApiError.make('PERIOD_INVALID')
      }
      const monthStart = `${period}-01T00:00:00.000Z`
      const endDate = new Date(`${period}-01T00:00:00.000Z`)
      endDate.setUTCMonth(endDate.getUTCMonth() + 1)
      endDate.setUTCDate(0)
      const monthEnd = `${endDate.toISOString().slice(0, 10)}T23:59:59.999Z`

      const overheadExpenses = await listAll<{ amount_piastres: number }>(ctx, 'expenses', [
        { field: 'allocated_from', op: '==', value: 'farm_overhead' },
        { field: 'occurred_at', op: '>=', value: monthStart },
        { field: 'occurred_at', op: '<=', value: monthEnd },
        { field: 'status', op: '==', value: 'approved' },
      ])
      const pool = overheadExpenses.reduce((sum, expense) => sum + expense.amount_piastres, 0)

      const greenhouses = await listAll<GreenhouseDoc>(ctx, 'greenhouses', [])
      const cycles = await listAll<CycleLike>(ctx, 'cycles', [])
      const recipients = greenhouses.map((greenhouse) => {
        let days = 0
        for (const cycle of cycles) {
          if (String(cycle.greenhouse_id) !== greenhouse.id) {
            continue
          }
          const overlapStart = cycle.start_date.slice(0, 10) > `${period}-01` ? cycle.start_date.slice(0, 10) : `${period}-01`
          const cycleEnd = (cycle.closed_at ?? ctx.now().toISOString()).slice(0, 10)
          const overlapEnd = cycleEnd < endDate.toISOString().slice(0, 10) ? cycleEnd : endDate.toISOString().slice(0, 10)
          if (overlapEnd >= overlapStart) {
            days += operatingDays({
              startDate: overlapStart,
              endDate: overlapEnd,
              now: ctx.now(),
            })
          }
        }
        const area = greenhouse.shelf_area_cm2 ?? 0
        return { id: greenhouse.id, weight: area * days, days, area_cm2: greenhouse.shelf_area_cm2 }
      })

      const allocation = allocatePool(
        pool,
        recipients.map((recipient) => ({ id: recipient.id, weight: recipient.weight })),
      )
      const byId = new Map(recipients.map((recipient) => [recipient.id, recipient]))
      sendData(res, {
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
      })
    }),
  )

  router.get(
    '/dashboard/kpis',
    permissionMiddleware(ctx, 'reports.read'),
    asyncRoute(async (req, res) => {
      const from = req.query['from']
      const to = req.query['to']
      if (typeof from !== 'string' || typeof to !== 'string') {
        throw ApiError.make('VALIDATION_FAILED', { field: 'from' })
      }
      const fromMs = Date.parse(from)
      const toMs = Date.parse(to)
      if (Number.isNaN(fromMs) || Number.isNaN(toMs) || toMs <= fromMs) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'from' })
      }
      if (toMs - fromMs > 31 * 86_400_000) {
        throw ApiError.make('RANGE_TOO_LARGE', { max_days: 31 })
      }

      const lines = await listAll<{
        invoice_id: string | null
        cycle_id: string
        qty_milli: number
        unit_price_piastres: number
        is_return: boolean
      }>(ctx, 'transactions', [
        { field: 'created_at', op: '>=', value: from },
        { field: 'created_at', op: '<=', value: to },
      ])
      const expenses = await listAll<{ cycle_id: string; amount_piastres: number }>(
        ctx,
        'expenses',
        [
          { field: 'occurred_at', op: '>=', value: from },
          { field: 'occurred_at', op: '<=', value: to },
          { field: 'status', op: '==', value: 'approved' },
        ],
      )
      const production = await listAll<{ cycle_id: string; net_weight_g: number }>(
        ctx,
        'production',
        [
          { field: 'harvest_date', op: '>=', value: from.slice(0, 10) },
          { field: 'harvest_date', op: '<=', value: to.slice(0, 10) },
        ],
      )

      const byCycle = new Map<string, { revenue: number; expenses: number }>()
      const voided = await voidedInvoiceIds(ctx)
      let revenue = 0
      for (const line of lines) {
        if (line.invoice_id !== null && voided.has(line.invoice_id)) {
          continue
        }
        const signed = line.is_return ? -line.qty_milli : line.qty_milli
        const value = divRound(signed * line.unit_price_piastres, 1000)
        revenue += value
        const entry = byCycle.get(line.cycle_id) ?? { revenue: 0, expenses: 0 }
        entry.revenue += value
        byCycle.set(line.cycle_id, entry)
      }
      let expenseTotal = 0
      for (const expense of expenses) {
        expenseTotal += expense.amount_piastres
        const entry = byCycle.get(expense.cycle_id) ?? { revenue: 0, expenses: 0 }
        entry.expenses += expense.amount_piastres
        byCycle.set(expense.cycle_id, entry)
      }
      const netWeight = production.reduce((sum, row) => sum + row.net_weight_g, 0)

      // Aggregate BE across the cycles that appeared in the window.
      let gross = 0
      let dry = 0
      const cycles = [...byCycle.keys()]
      for (const cycleId of cycles) {
        const cycle = await ctx.repo.get('cycles', cycleId)
        if (cycle === null || cycle['compost_dry_weight_g'] === null) {
          continue
        }
        const productionForCycle = production
          .filter((row) => row.cycle_id === cycleId)
          .reduce((sum, row) => sum + row.net_weight_g, 0)
        gross += productionForCycle
        dry += cycle['compost_dry_weight_g'] as number
      }

      // P1-10, decided 2026-11-03: this window subtracts only the approved expense ledger, while the
      // cycle P&L (`net_profit_piastres`, api/lib/cost-engine.ts) absorbs rent, depreciation,
      // utilities, labour and stock issues. The two answers are both wanted (PRD §14.1 vs §14.3), so
      // the window says `margin` and `net_profit_piastres` belongs to the P&L alone. PLAN §13.29.
      sendData(res, {
        from,
        to,
        revenue_piastres: revenue,
        expenses_piastres: expenseTotal,
        margin_piastres: revenue - expenseTotal,
        net_weight_g: netWeight,
        be_bp: dry > 0 ? beBasisPoints(gross, dry) : null,
        cycles: cycles.map((cycleId) => ({
          cycle_id: cycleId,
          revenue_piastres: byCycle.get(cycleId)?.revenue ?? 0,
          expenses_piastres: byCycle.get(cycleId)?.expenses ?? 0,
          margin_piastres:
            (byCycle.get(cycleId)?.revenue ?? 0) - (byCycle.get(cycleId)?.expenses ?? 0),
        })),
      })
    }),
  )

  router.get(
    '/chambers/by-code/:code',
    permissionMiddleware(ctx, 'cycles.read'),
    asyncRoute(async (req, res) => {
      const code = req.params['code'] as string
      const page = await ctx.repo.list('greenhouses', {
        limit: 1,
        cursor: null,
        sortField: 'created_at',
        direction: 'asc',
        filters: [{ field: 'code', op: '==', value: code }],
        includeDeleted: false,
      })
      const chamber = page.data[0]
      if (chamber === undefined) {
        throw ApiError.make('NOT_FOUND', { field: 'code' })
      }
      const chamberId = String(chamber['id'])
      const cycles = await ctx.repo.list('cycles', {
        limit: 1,
        cursor: null,
        sortField: 'start_date',
        direction: 'desc',
        filters: [
          { field: 'greenhouse_id', op: '==', value: chamberId },
          { field: 'status', op: '==', value: 'active' },
        ],
        includeDeleted: false,
      })
      sendData(res, { chamber, active_cycle: cycles.data[0] ?? null })
    }),
  )

  router.get(
    '/ai/forecast/harvest',
    permissionMiddleware(ctx, 'reports.read'),
    asyncRoute(async (req, res) => {
      const chamberId = req.query['chamber_id']
      if (typeof chamberId !== 'string') {
        throw ApiError.make('VALIDATION_FAILED', { field: 'chamber_id' })
      }
      const cycles = await listAll<CycleLike>(ctx, 'cycles', [
        { field: 'greenhouse_id', op: '==', value: chamberId },
      ])
      const now = ctx.now()
      const dayMs = 86_400_000
      let kg24 = 0
      let kg48 = 0
      let harvests = 0
      for (const cycle of cycles) {
        const rows = await listAll<{ harvest_date: string; net_weight_g: number }>(
          ctx,
          'production',
          [{ field: 'cycle_id', op: '==', value: cycle.id }],
        )
        for (const row of rows) {
          const age = now.getTime() - Date.parse(`${row.harvest_date}T00:00:00.000Z`)
          if (age >= -dayMs && age <= dayMs) {
            kg24 += row.net_weight_g
          }
          if (age >= -dayMs && age <= 2 * dayMs) {
            kg48 += row.net_weight_g
          }
          harvests += 1
        }
      }
      if (harvests < 3) {
        sendData(res, {
          kg_24h: null,
          kg_48h: null,
          basis_days: 0,
          confidence: 'low',
          reason: 'INSUFFICIENT_HISTORY',
        })
        return
      }
      sendData(res, {
        kg_24h: divRound(kg24, 1000),
        kg_48h: divRound(kg48, 1000),
        basis_days: 2,
        confidence: harvests >= 10 ? 'medium' : 'low',
      })
    }),
  )

  router.post(
    '/ai/diagnose',
    permissionMiddleware(ctx, 'ai.diagnose'),
    asyncRoute(async () => {
      throw ApiError.make('AI_NOT_CONFIGURED')
    }),
  )

  router.get(
    '/reports/chambers',
    permissionMiddleware(ctx, 'reports.read'),
    asyncRoute(async (req, res) => {
      const from = typeof req.query['from'] === 'string' ? req.query['from'] : '1970-01-01'
      const to = typeof req.query['to'] === 'string' ? req.query['to'] : '2999-12-31'
      const greenhouses = await listAll<GreenhouseDoc>(ctx, 'greenhouses', [])
      const cycles = await listAll<CycleLike>(ctx, 'cycles', [])
      const production = await listAll<{ cycle_id: string; net_weight_g: number }>(
        ctx,
        'production',
        [
          { field: 'harvest_date', op: '>=', value: from.slice(0, 10) },
          { field: 'harvest_date', op: '<=', value: to.slice(0, 10) },
        ],
      )
      const waste = await listAll<{ chamber_id: string; qty_g: number }>(ctx, 'waste_logs', [
        { field: 'occurred_at', op: '>=', value: from },
        { field: 'occurred_at', op: '<=', value: to },
      ])
      const out = greenhouses.map((greenhouse) => {
        const cycleIds = new Set(
          cycles.filter((cycle) => String(cycle.greenhouse_id) === greenhouse.id).map((c) => c.id),
        )
        return {
          chamber_id: greenhouse.id,
          name: greenhouse.name,
          cycles: cycleIds.size,
          yield_g: production
            .filter((row) => cycleIds.has(row.cycle_id))
            .reduce((sum, row) => sum + row.net_weight_g, 0),
          waste_g: waste
            .filter((row) => row.chamber_id === greenhouse.id)
            .reduce((sum, row) => sum + row.qty_g, 0),
        }
      })
      sendData(res, out)
    }),
  )

  router.get(
    '/reports/waste',
    permissionMiddleware(ctx, 'reports.read'),
    asyncRoute(async (req, res) => {
      const from = typeof req.query['from'] === 'string' ? req.query['from'] : '1970-01-01'
      const to = typeof req.query['to'] === 'string' ? req.query['to'] : '2999-12-31'
      const category = req.query['category']
      const filters: WhereFilter[] = [
        { field: 'occurred_at', op: '>=', value: from },
        { field: 'occurred_at', op: '<=', value: to },
      ]
      if (typeof category === 'string') {
        filters.push({ field: 'category', op: '==', value: category })
      }
      const waste = await listAll<{ category: string; qty_g: number }>(ctx, 'waste_logs', filters)
      const byCategory = new Map<string, number>()
      for (const row of waste) {
        byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + row.qty_g)
      }
      sendData(
        res,
        [...byCategory.entries()].map(([key, qty]) => ({ category: key, qty_g: qty })),
      )
    }),
  )

  return router
}
