import { divRound } from './div-round'

/**
 * The cost engine (PLAN-backend.md §7). Every function here is pure and takes
 * integer piastres / grams; the only division is `divRound`, half-up.
 * Nothing in this module reads or writes storage, so the same numbers can be
 * asserted exactly in tests.
 */

export const DAYS_PER_MONTH = 30

export function monthlyRentPiastres(
  rentAmountPiastres: number | null,
  rentPeriod: 'monthly' | 'annual' | null,
): number | null {
  if (rentAmountPiastres === null || rentPeriod === null) {
    return null
  }
  return rentPeriod === 'monthly'
    ? rentAmountPiastres
    : divRound(rentAmountPiastres, 12)
}

export function rentForOperatingDays(
  monthlyRent: number | null,
  operatingDays: number,
): number {
  if (monthlyRent === null || operatingDays <= 0) {
    return 0
  }
  return divRound(monthlyRent * operatingDays, DAYS_PER_MONTH)
}

/** `be_bp = divRound(net × 10,000, dry)`; null when dry weight is unknown. */
export function beBasisPoints(
  netWeightG: number,
  compostDryWeightG: number | null | undefined,
): number | null {
  if (compostDryWeightG === null || compostDryWeightG === undefined || compostDryWeightG <= 0) {
    return null
  }
  return divRound(netWeightG * 10_000, compostDryWeightG)
}

/** Piastres per kg, from a total cost and a net weight in grams. */
export function costPerKgPiastres(totalCostPiastres: number, netWeightG: number): number {
  if (netWeightG <= 0) {
    return 0
  }
  return divRound(totalCostPiastres * 1000, netWeightG)
}

/**
 * Cost per kg for one grade. Cost is attributed pro rata by weight, so the
 * attributed cost of every grade over its own kilograms is the overall rate.
 */
export function gradeCostPerKgPiastres(
  totalCostPiastres: number,
  gradeNetWeightG: number,
  totalNetWeightG: number,
): number {
  if (totalNetWeightG <= 0 || gradeNetWeightG <= 0) {
    return 0
  }
  return costPerKgPiastres(totalCostPiastres, totalNetWeightG)
}

export interface CostPools {
  materials: number
  labour: number
  rent: number
  utilities: number
  depreciation: number
  maintenance: number
  other: number
}

export interface PnlInput extends CostPools {
  sales: number
}

export interface PnlResult {
  total_cost_piastres: number
  net_profit_piastres: number
  pools: CostPools
}

/** `net profit = sales − Σ pools` */
export function pnl(input: PnlInput): PnlResult {
  const pools: CostPools = {
    materials: input.materials,
    labour: input.labour,
    rent: input.rent,
    utilities: input.utilities,
    depreciation: input.depreciation,
    maintenance: input.maintenance,
    other: input.other,
  }
  const totalCost =
    pools.materials +
    pools.labour +
    pools.rent +
    pools.utilities +
    pools.depreciation +
    pools.maintenance +
    pools.other
  return {
    total_cost_piastres: totalCost,
    net_profit_piastres: input.sales - totalCost,
    pools,
  }
}

export interface OperatingDaysInput {
  startDate: string
  endDate: string | null
  now: Date
}

/** Inclusive calendar days the cycle ran (open cycles run through today). */
export function operatingDays(input: OperatingDaysInput): number {
  const start = Date.parse(`${input.startDate.slice(0, 10)}T00:00:00.000Z`)
  const endSource = input.endDate ?? input.now.toISOString()
  const end = Date.parse(`${endSource.slice(0, 10)}T00:00:00.000Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return 0
  }
  return Math.floor((end - start) / 86_400_000) + 1
}

/** Fraction of a 30-day month, apportioned to the cycle's overlap with it. */
export function monthlyOverlapPiastres(monthlyAmountPiastres: number, overlapDays: number): number {
  if (monthlyAmountPiastres <= 0 || overlapDays <= 0) {
    return 0
  }
  return divRound(monthlyAmountPiastres * overlapDays, DAYS_PER_MONTH)
}

/** Straight-line depreciation per month, rounded once. */
export function monthlyDepreciationPiastres(
  purchaseValuePiastres: number,
  salvageValuePiastres: number,
  usefulLifeMonths: number,
): number {
  if (usefulLifeMonths <= 0) {
    return 0
  }
  const depreciable = purchaseValuePiastres - salvageValuePiastres
  return depreciable <= 0 ? 0 : divRound(depreciable, usefulLifeMonths)
}
