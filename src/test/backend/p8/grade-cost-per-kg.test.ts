import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  costPerKgPiastres,
  gradeCostPerKgPiastres,
} from '../../../../api/lib/cost-engine'
import { addCycle4Costs, data, startFarm, type Farm } from './farm-harness'

/**
 * `cost_per_kg_piastres` is labelled «piastres per kg» in PLAN-backend.md:919-920 and in the
 * Arabic field dictionary. A per-kg rate must satisfy two independent properties:
 *   1. attributed cost of the grade ÷ that grade's kg;
 *   2. for a cycle whose whole harvest is one grade, it equals the overall rate.
 * The implementation returns `totalCost × gradeNetG / (totalNetG × 1000)`, i.e. the grade's
 * attributed PIASTRES divided by 1000 — a different quantity under the same field name.
 */

interface GradeRow {
  grade: string
  net_weight_g: number
  cost_per_kg_piastres: number
}
interface PlBody {
  total_cost_piastres: number
  sales_piastres: number
  by_grade: GradeRow[]
}
interface PerfBody {
  net_weight_g: number
  cost_per_kg_piastres: number
}

describe('gradeCostPerKgPiastres — a rate in piastres per kilogram', () => {
  // Guards the fix at api/lib/cost-engine.ts:51-65: a grade's cost per kg is the overall rate
  //   (total cost ÷ total net kg), which is what pro-rata attribution makes it. The function used
  //   to answer attributed piastres ÷ 1000 — 600 and 400 where every grade is 800.
  it('prices grade A per kilogram, not per thousandth of the pool', () => {
    // 1 000 000 piastres over 1 250 kg; A = 750 kg → attributed 600 000 pi ÷ 750 kg.
    expect(gradeCostPerKgPiastres(1000000, 750000, 1250000)).toBe(800)
  })

  it('prices grade B per kilogram, not per thousandth of the pool', () => {
    // B = 500 kg → attributed 400 000 pi ÷ 500 kg.
    expect(gradeCostPerKgPiastres(1000000, 500000, 1250000)).toBe(800)
  })

  it('equals the overall rate when the whole harvest is one grade', () => {
    expect(gradeCostPerKgPiastres(1000000, 1250000, 1250000)).toBe(
      costPerKgPiastres(1000000, 1250000),
    )
  })

  it('reconstructs the pool when its rates are multiplied back by kilograms', () => {
    const a = gradeCostPerKgPiastres(1000000, 750000, 1250000)
    const b = gradeCostPerKgPiastres(1000000, 500000, 1250000)
    const reconstructed = (a * 750000 + b * 500000) / 1000
    expect(Math.abs(reconstructed - 1000000)).toBeLessThanOrEqual(1)
  })
})

describe('the two endpoints agree on one cycle\'s cost per kg', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addCycle4Costs(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  // Cycle 4 with one material issue (4000 qty_milli @ 100 000) is 400 000 piastres of cost —
  // the only pool the seeded farm produces — over 1 234 567 g of grade A:
  // divRound(400 000 × 1000, 1 234 567) = 324 piastres/kg.
  it('reports the overall rate on /report/performance', async () => {
    const res = await farm.get('/cycles/4/report/performance')
    expect(res.status).toBe(200)
    const body = data<PerfBody>(res)
    expect(body.net_weight_g).toBe(1234567)
    expect(body.cost_per_kg_piastres).toBe(324)
  })

  it('reports the same rate for the only grade on /report/pl', async () => {
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status).toBe(200)
    const body = data<PlBody>(res)
    const gradeA = body.by_grade.find((row) => row.grade === 'A')
    expect(gradeA?.net_weight_g).toBe(1234567)
    // Guards INV-9 across the two report surfaces: `/report/pl` and `/report/performance` answer
    //   the same cost per kg for the same grade of the same cycle. They disagreed (400 vs 324)
    //   until the cost-engine fix.
    expect(gradeA?.cost_per_kg_piastres).toBe(324)
  })

  it('never contradicts itself across the two report routes for one cycle', async () => {
    const pl = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    const perf = data<PerfBody>(await farm.get('/cycles/4/report/performance'))
    const gradeA = pl.by_grade.find((row) => row.grade === 'A')
    expect(gradeA?.cost_per_kg_piastres).toBe(perf.cost_per_kg_piastres)
  })

  it('reconstructs total cost from the per-grade rates it publishes', async () => {
    const body = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    const reconstructed = body.by_grade.reduce(
      (sum, row) => sum + (row.cost_per_kg_piastres * row.net_weight_g) / 1000,
      0,
    )
    // One grade, so the rounding error is bounded by half a piastre per kg × 1234.567 kg.
    expect(Math.abs(reconstructed - body.total_cost_piastres)).toBeLessThanOrEqual(1000)
  })
})
