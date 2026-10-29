import { describe, expect, it } from 'vitest'
import {
  beBasisPoints,
  costPerKgPiastres,
  monthlyDepreciationPiastres,
  monthlyRentPiastres,
  pnl,
  rentForOperatingDays,
} from '../../../../api/lib/cost-engine'
import { allocatePool } from '../../../../api/lib/allocation'

describe('P6 — the six §7.5 golden cases', () => {
  it('cycle rent: 125000 monthly over 17 days = 70833', () => {
    expect(rentForOperatingDays(125000, 17)).toBe(70833)
  })

  it('BE: net 1234567 g over dry 5000000 g = 2469 bp', () => {
    expect(beBasisPoints(1234567, 5000000)).toBe(2469)
  })

  it('cost/kg: 1000000 piastres over 1250000 g = 800 piastres/kg', () => {
    expect(costPerKgPiastres(1000000, 1250000)).toBe(800)
  })

  it('P&L: sales 2000000, costs 750000, profit 1250000', () => {
    const result = pnl({
      sales: 2000000,
      materials: 400000,
      labour: 200000,
      rent: 70833,
      utilities: 50000,
      depreciation: 29167,
      maintenance: 0,
      other: 0,
    })
    expect(result.total_cost_piastres).toBe(750000)
    expect(result.net_profit_piastres).toBe(1250000)
    expect(result.pools).toEqual({
      materials: 400000,
      labour: 200000,
      rent: 70833,
      utilities: 50000,
      depreciation: 29167,
      maintenance: 0,
      other: 0,
    })
  })

  it('overhead exact split: pool 100000 over 6000/6000/1000 = 46154/46154/7692', () => {
    const result = allocatePool(100000, [
      { id: '1', weight: 6000 },
      { id: '2', weight: 6000 },
      { id: '3', weight: 1000 },
    ])
    expect(result.shares.map((share) => share.share_piastres)).toEqual([46154, 46154, 7692])
    expect(result.unallocated_piastres).toBe(0)
  })

  it('overhead remainder: pool 100000 over 1/1/1 = 33334/33333/33333', () => {
    const result = allocatePool(100000, [
      { id: '1', weight: 1 },
      { id: '2', weight: 1 },
      { id: '3', weight: 1 },
    ])
    expect(result.shares.map((share) => share.share_piastres)).toEqual([33334, 33333, 33333])
    expect(result.shares.reduce((sum, share) => sum + share.share_piastres, 0)).toBe(100000)
  })
})

describe('P6 — input gaps are reported, never invented', () => {
  it('BE is null when compost dry weight is missing', () => {
    expect(beBasisPoints(1234567, null)).toBeNull()
    expect(beBasisPoints(1234567, 0)).toBeNull()
  })

  it('an empty pool stays unallocated instead of dividing by zero', () => {
    const result = allocatePool(100000, [
      { id: '1', weight: 0 },
      { id: '2', weight: 0 },
    ])
    expect(result.shares.map((share) => share.share_piastres)).toEqual([0, 0])
    expect(result.unallocated_piastres).toBe(100000)
  })

  it('normalises annual rent to a monthly figure exactly once', () => {
    expect(monthlyRentPiastres(1500000, 'annual')).toBe(125000)
    expect(monthlyRentPiastres(125000, 'monthly')).toBe(125000)
    expect(monthlyRentPiastres(null, 'monthly')).toBeNull()
  })

  it('straight-line depreciation rounds once', () => {
    expect(monthlyDepreciationPiastres(350000, 0, 12)).toBe(29167)
    expect(monthlyDepreciationPiastres(350000, 50000, 12)).toBe(25000)
    expect(monthlyDepreciationPiastres(350000, 0, 0)).toBe(0)
  })
})
