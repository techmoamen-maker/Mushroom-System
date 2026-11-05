import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  costPerKgPiastres,
  gradeCostPerKgPiastres,
} from '../../../../convex/lib/cost_engine'
import {
  addCycle4Costs,
  data,
  describeResult,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/grade-cost-per-kg.test.ts`, case for case.
 *
 * `cost_per_kg_piastres` is labelled «piastres per kg» — PLAN-backend.md:919-920 and the Arabic field
 * dictionary — and PLAN-backend.md:939 fixes the worked value: 1 000 000 piastres over 1 250 000 g is
 * **800 pi/kg**. A per-kg rate has to satisfy two independent properties at once:
 * 1. attributed cost of the grade ÷ that grade's kg;
 * 2. for a cycle whose whole harvest is one grade, it equals the overall rate.
 * Under pro-rata attribution those two collapse into one answer — every grade of one cycle carries the
 * *same* pi/kg, `divRound(total_cost × 1000, total_net_g)` — and the bug this suite guards (the rate
 * coming back as attributed piastres ÷ 1000, i.e. 600 and 400 where every grade is 800) is the one
 * `api/lib/cost-engine.ts:51-65` fixed on the Express side. `convex/lib/cost_engine.ts:46-55` carries
 * the same fixed shape: `gradeCostPerKgPiastres` returns `costPerKgPiastres(total, totalNetG)`. So this
 * file is a regression guard on the Convex port, not a description of a live defect.
 *
 * The PLAN's own per-grade line, `divRound(total × grade_net_g, total_net_g × 1000)`, is the attributed
 * **piastres** divided by 1000 — it cannot be a pi/kg figure for any grade, and it contradicts the
 * worked value two lines below it in §7.5. Both backends follow §7.5's number and the field's label.
 * That is a documentation defect (PLAN-backend.md:919), not a backend-shape difference, and it is why
 * every expected value below is computed from §7.5 by hand rather than copied from either engine.
 *
 * Port delta — nothing here softens an assertion:
 * 1. **One fixture, two grades.** `addCycle4Costs` (this harness, line 183) is the Convex twin of the
 *    Express helper: 4 000 milli issued at 100 000 piastres → materials
 *    `divRound(4000 × 100000, 1000)` = **400 000**, and one grade-A harvest of **1 234 567 g** net.
 *    The convex seed writes no asset, employee, utility reading or rent (greenhouse 1's
 *    `rent_amount_piastres` is `null`, `convex/seed.ts:70`), so rent, utilities, depreciation and fixed
 *    labour are all zero and the cycle's total cost is exactly the materials pool. That is what lets
 *    this file assert absolute piastres on a backend whose clock is not frozen — the rate does not
 *    contain `operating_days`.
 * 2. **`/report/pl` names all three grades.** `convex/reports_ops.ts:203` maps `['A','B','C']`, so a
 *    cycle that harvested only A still answers B and C with `net_weight_g: 0`. p8 read the same shape;
 *    the added zero-grade cases below exist because on Convex those rows are *present*, and a rate of
 *    `0` for a grade with no kilograms is the division-by-zero half of the same rule.
 */

const MATERIALS_PIASTRES = 400_000
/** `net_weight_g` of the single grade-A harvest the fixture records. */
const GRADE_A_NET_G = 1_234_567
/** `divRound(400 000 × 1000, 1 234 567)` = 324 (1 234 567 × 324 = 399 999 708, remainder 292). */
const COST_PER_KG_PIA = 324

interface GradeRow {
  grade: string
  net_weight_g: number
  revenue_piastres: number
  cost_per_kg_piastres: number
}
interface PlBody {
  total_cost_piastres: number
  sales_piastres: number
  by_grade: GradeRow[]
}
interface PerfBody {
  net_weight_g: number
  total_cost_piastres: number
  cost_per_kg_piastres: number
}

function gradeOf(body: PlBody, grade: string): GradeRow | undefined {
  return body.by_grade.find((row) => row.grade === grade)
}

/** Σ (rate × kg) over the published rows — the property that makes the rates mean the pool. */
function reconstructPool(body: PlBody): number {
  return body.by_grade.reduce(
    (sum, row) => sum + (row.cost_per_kg_piastres * row.net_weight_g) / 1000,
    0,
  )
}

describe('gradeCostPerKgPiastres — a rate in piastres per kilogram', () => {
  it('prices grade A per kilogram, not per thousandth of the pool', () => {
    // 1 000 000 piastres over 1 250 kg; A = 750 kg → 800 pi/kg (PLAN-backend.md:939).
    expect(gradeCostPerKgPiastres(1000000, 750000, 1250000)).toBe(800)
  })

  it('prices grade B per kilogram, not per thousandth of the pool', () => {
    // B = 500 kg. The old answer was attributed piastres ÷ 1000 = 400 for this row.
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

  it('answers no rate for a grade with no kilograms behind it', () => {
    // A grade the cycle never harvested must not divide by zero and must not invent a price.
    expect(gradeCostPerKgPiastres(1000000, 0, 1250000)).toBe(0)
  })

  it('answers no rate for a cycle that has not harvested at all', () => {
    expect(gradeCostPerKgPiastres(1000000, 750000, 0)).toBe(0)
    expect(costPerKgPiastres(1000000, 0)).toBe(0)
  })
})

describe('the two Convex report endpoints agree on one cycle\'s cost per kg', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('reports the overall rate on /report/performance', async () => {
    const res = await farm.get('/cycles/4/report/performance')
    expect(res.status, describeResult(res)).toBe(200)
    const body = data<PerfBody>(res)
    expect(body.net_weight_g).toBe(GRADE_A_NET_G)
    expect(body.total_cost_piastres).toBe(MATERIALS_PIASTRES)
    expect(body.cost_per_kg_piastres).toBe(COST_PER_KG_PIA)
  })

  it('reports the same rate for the only grade on /report/pl', async () => {
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status, describeResult(res)).toBe(200)
    const body = data<PlBody>(res)
    expect(body.total_cost_piastres).toBe(MATERIALS_PIASTRES)
    const gradeA = gradeOf(body, 'A')
    expect(gradeA?.net_weight_g).toBe(GRADE_A_NET_G)
    // INV-9 across the two report surfaces: `/report/pl` and `/report/performance` answer the same
    // cost per kg for the same grade of the same cycle.
    expect(gradeA?.cost_per_kg_piastres).toBe(COST_PER_KG_PIA)
  })

  it('never contradicts itself across the two report routes for one cycle', async () => {
    const pl = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    const perf = data<PerfBody>(await farm.get('/cycles/4/report/performance'))
    const gradeA = gradeOf(pl, 'A')
    expect(gradeA?.cost_per_kg_piastres).toBe(perf.cost_per_kg_piastres)
  })

  it('reconstructs total cost from the per-grade rates it publishes', async () => {
    const body = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    // One grade with a harvest, so the rounding error is bounded by half a piastre per kg × 1234.567 kg.
    expect(Math.abs(reconstructPool(body) - body.total_cost_piastres)).toBeLessThanOrEqual(1000)
  })

  it('prices an unharvested grade at nothing and still names it', async () => {
    const body = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    expect([...body.by_grade.map((row) => row.grade)].sort()).toEqual(['A', 'B', 'C'])
    for (const grade of ['B', 'C']) {
      const row = gradeOf(body, grade)
      expect(row?.net_weight_g, `${grade} has no harvest row`).toBe(0)
      expect(row?.cost_per_kg_piastres, `${grade} has no cost to attribute`).toBe(0)
    }
  })
})

describe('one cycle with two grades carries one pi/kg into every row', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
    // A second grade on the same cycle: 500 kg of B, gross = net so `productionConfig.validate`
    // (`convex/lib/resources.ts:434`) has nothing to refuse.
    const gradeB = await farm.post('/production', {
      cycle_id: '4',
      grade: 'B',
      flush_no: 1,
      harvest_date: '2026-07-18',
      gross_weight_g: 500000,
      net_weight_g: 500000,
      worker_id: '1',
      qty_unit: 'kg',
    })
    expect(gradeB.status, describeResult(gradeB)).toBe(201)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('attributes the same piastres per kilogram to both grades', async () => {
    // Total net is now 1 234 567 + 500 000 = 1 734 567 g over the same 400 000 piastres:
    // divRound(400 000 × 1000, 1 734 567) = 231 (1 734 567 × 231 = 400 684 977 ÷ 1000-scale).
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status, describeResult(res)).toBe(200)
    const body = data<PlBody>(res)
    expect(body.total_cost_piastres).toBe(MATERIALS_PIASTRES)
    const gradeA = gradeOf(body, 'A')
    const gradeB = gradeOf(body, 'B')
    expect(gradeA?.net_weight_g).toBe(GRADE_A_NET_G)
    expect(gradeB?.net_weight_g).toBe(500000)
    expect(gradeA?.cost_per_kg_piastres).toBe(231)
    expect(gradeB?.cost_per_kg_piastres).toBe(231)
  })

  it('keeps the per-grade rate and the overall rate the same number', async () => {
    const pl = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    const perf = data<PerfBody>(await farm.get('/cycles/4/report/performance'))
    expect(perf.net_weight_g).toBe(GRADE_A_NET_G + 500000)
    expect(perf.cost_per_kg_piastres).toBe(231)
    for (const row of pl.by_grade) {
      if (row.net_weight_g > 0) {
        expect(row.cost_per_kg_piastres, `grade ${row.grade}`).toBe(perf.cost_per_kg_piastres)
      }
    }
  })

  it('still lets its published rates be multiplied back into the cost pool', async () => {
    const body = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    // 231 × 1 734.567 kg = 400 684.977 piastres against a 400 000 pool: half a piastre per kg on each
    // of two grades is the only error a single rounded rate can carry.
    expect(Math.abs(reconstructPool(body) - body.total_cost_piastres)).toBeLessThanOrEqual(1000)
  })
})
