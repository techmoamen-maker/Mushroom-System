import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { apportionLargestRemainder } from '../../../../convex/lib/money'
import { allocatePool } from '../../../../convex/lib/allocation'
import {
  data,
  describeResult,
  errorCode,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/allocation-conservation.test.ts`: every case the Express file
 * pins is here, at the same piastres, against the Convex implementation (`convex/lib/money.ts` — the
 * same largest-remainder function the Express `api/lib/money.ts` carries), and then the same rule again
 * through the HTTP surface that actually spends it.
 *
 * Oracle: PLAN-backend.md §7.1 (line 886, «the pool is apportioned by largest remainder on top of
 * `divRound` so the parts sum exactly to the pool») and §7.4 steps 4-5 (lines 929-930) — «Share =
 * `divRound(pool × weight_i, Σweights)`, then apply largest remainder so **Σ share = pool**» and
 * «Zero total weight → the pool stays unallocated and the report shows it as `unallocated_piastres`
 * (never divided by zero, never silently dropped)». PRD §15.4 INV-2 (no stored aggregates) is why the
 * figure is computed on read here.
 * `0 ≤ unallocated < recipients.length` in practice means `unallocated === 0` whenever any weight is
 * positive: floor each share, then hand the remaining piastres out by remainder rank (ties: lower
 * index first). Rounding the base share half-up instead of flooring is what breaks conservation —
 * the overshoot is invented piastres.
 *
 * The pinned vectors of PLAN-backend.md §7.5 (`100000 / [6000,6000,1000] → 46154/46154/7692`,
 * `100000 / [1,1,1] → 33334/33333/33333`) are reproduced below, so nothing here contradicts the plan.
 *
 * Route-level note for the chambers below: the queried months sit in the deep past (January/February
 * 2000), so a chamber's `operating_days` is clipped by the month end and not by the wall clock — which
 * is exactly why no absolute day count or absolute `weight` is asserted (the harness header, rule 1:
 * the clock is real). Conservation, weight *equality*, and the split of one pool are date-independent,
 * and that is what this file asserts.
 */

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0)

describe('apportionLargestRemainder — the pool is never overshot', () => {
  // The Convex twin of the guard p8 pins at `api/lib/money.ts:52-73`: base shares are floored
  // (`convex/lib/money.ts:33` `floorDivide`) and the deficit is handed out through
  // `convex/lib/money.ts:48` `order.slice(0, Math.max(0, leftover))`, so Σ share == pool and
  // `unallocated` is 0. A half-up base or an unclamped slice fails here — the overshoot is
  // invented piastres.
  it('splits an odd pool between two equal recipients without inventing piastres', () => {
    const { shares, unallocated } = apportionLargestRemainder(100001, [1, 1])
    expect(shares).toEqual([50001, 50000])
    expect(unallocated).toBe(0)
  })

  it('splits an odd pool three ways without inventing piastres', () => {
    const { shares, unallocated } = apportionLargestRemainder(100001, [1, 1, 1])
    expect(shares).toEqual([33334, 33334, 33333])
    expect(unallocated).toBe(0)
  })

  it('splits an odd pool by area weights 6000/6000 without inventing piastres', () => {
    const { shares, unallocated } = apportionLargestRemainder(100001, [6000, 6000])
    expect(shares).toEqual([50001, 50000])
    expect(unallocated).toBe(0)
  })

  it('splits an odd pool unevenly 1/2/3 by remainder rank', () => {
    const { shares, unallocated } = apportionLargestRemainder(100001, [1, 2, 3])
    expect(shares).toEqual([16667, 33334, 50000])
    expect(unallocated).toBe(0)
  })

  it('gives a zero-weight recipient nothing and still conserves an odd pool', () => {
    const { shares, unallocated } = apportionLargestRemainder(100001, [6000, 6000, 0])
    expect(shares).toEqual([50001, 50000, 0])
    expect(unallocated).toBe(0)
  })

  it('never allocates more than the pool for any pool in 100000..100010', () => {
    const weightSets = [[1, 1], [1, 1, 1], [6000, 6000], [1, 2, 3], [6000, 6000, 0]]
    const breaches: string[] = []
    for (let pool = 100000; pool <= 100010; pool += 1) {
      for (const weights of weightSets) {
        const { shares, unallocated } = apportionLargestRemainder(pool, weights)
        if (sum(shares) > pool || unallocated < 0) {
          breaches.push(`pool ${pool} weights [${weights}] → Σ ${sum(shares)} unallocated ${unallocated}`)
        }
      }
    }
    expect(breaches).toEqual([])
  })

  it('control: still reproduces the two pinned even-pool splits', () => {
    expect(apportionLargestRemainder(100000, [6000, 6000, 1000]).shares).toEqual([
      46154, 46154, 7692,
    ])
    expect(apportionLargestRemainder(100000, [1, 1, 1]).shares).toEqual([33334, 33333, 33333])
  })

  it('control: a zero total weight leaves the whole pool unallocated, never a division by zero', () => {
    const { shares, unallocated } = apportionLargestRemainder(100000, [0, 0, 0])
    expect(shares).toEqual([0, 0, 0])
    expect(unallocated).toBe(100000)
  })
})

/**
 * `convex/lib/allocation.ts` is the wrapper the overhead report actually calls: it clamps and truncates
 * the caller's weights, keeps the recipient ids attached to their shares, and reports the pool back.
 * The vector rules above are the function's; what is worth pinning here is that the wrapper neither
 * loses a share's identity nor invents a piastre while doing it.
 */
describe('allocatePool — the wrapper the report calls', () => {
  it('keeps each recipient with its own share and conserves the pool', () => {
    const result = allocatePool(100001, [
      { id: '2', weight: 6000 },
      { id: '3', weight: 6000 },
      { id: '1', weight: 0 },
    ])
    expect(result.pool_piastres).toBe(100001)
    expect(result.total_weight).toBe(12000)
    expect(result.unallocated_piastres).toBe(0)
    expect(result.shares).toEqual([
      { id: '2', weight: 6000, share_piastres: 50001 },
      { id: '3', weight: 6000, share_piastres: 50000 },
      { id: '1', weight: 0, share_piastres: 0 },
    ])
    expect(sum(result.shares.map((share) => share.share_piastres))).toBe(100001)
  })

  it('reports the whole pool as unallocated when nobody is eligible', () => {
    const result = allocatePool(100000, [
      { id: '1', weight: 0 },
      { id: '2', weight: 0 },
    ])
    expect(result.unallocated_piastres).toBe(100000)
    expect(sum(result.shares.map((share) => share.share_piastres))).toBe(0)
  })

  it('truncates a fractional weight instead of rounding the pool away', () => {
    // `Math.trunc` at `convex/lib/allocation.ts:20`: a fractional area-days weight must not turn the
    // integer-piastre pool into fractional arithmetic.
    const result = allocatePool(100001, [
      { id: '2', weight: 6000.7 },
      { id: '3', weight: 6000.2 },
    ])
    expect(result.total_weight).toBe(12000)
    expect(result.shares.map((share) => share.share_piastres)).toEqual([50001, 50000])
    expect(result.unallocated_piastres).toBe(0)
  })
})

interface Chamber {
  chamber_id: string
  shelf_area_cm2: number | null
  operating_days: number
  weight: number
  share_piastres: number
}

interface AllocationBody {
  period: string
  basis: string
  pool_piastres: number
  total_weight: number
  unallocated_piastres: number
  chambers: Chamber[]
}

/** `convex/seed.ts:66` gives the seeded chamber `shelf_area_cm2: null`, so its weight is always zero. */
const SEEDED_CHAMBER_ID = '1'

function allocationOf(farm: Farm, period: string): Promise<ApiResult> {
  return farm.get(`/reports/overhead-allocation?period=${period}`)
}

async function bodyOf(result: ApiResult): Promise<AllocationBody> {
  expect(result.status, describeResult(result)).toBe(200)
  return data<AllocationBody>(result)
}

/**
 * An operating chamber: `POST /api/greenhouses` plus `POST /api/cycles`, both through the router.
 * Cycles are not generically creatable (`convex/lib/resources.ts:383` `create: null`), so the cycle
 * goes through `cycles_ops.create`, which is also the only way a chamber gets an `operating_days`
 * figure the report can weight. Every chamber in one scenario shares `start_date` and area, which is
 * what makes its weight provably equal to its sibling's without naming an absolute number.
 */
async function addChamber(
  farm: Farm,
  code: string,
  shelfAreaCm2: number,
  startDate: string,
): Promise<{ chamberId: string; cycleId: string }> {
  const greenhouse = await farm.post('/greenhouses', {
    code,
    name: `صوبة ${code}`,
    shelf_area_cm2: shelfAreaCm2,
    is_owned: true,
  })
  expect(greenhouse.status, describeResult(greenhouse)).toBe(201)
  const chamberId = String(data<Record<string, unknown>>(greenhouse)['id'])

  const cycle = await farm.post('/cycles', {
    cycle_number: code,
    variety_id: '1',
    greenhouse_id: chamberId,
    start_date: startDate,
    setup_mode: 'new',
  })
  expect(cycle.status, describeResult(cycle)).toBe(201)
  return { chamberId, cycleId: String(data<Record<string, unknown>>(cycle)['id']) }
}

/**
 * One approved farm-overhead cost in `period`. `allocated_from` is the pool selector
 * (`convex/reports_ops.ts:315`), and an approved row is the only kind that is money at all
 * (`convex/lib/resources.ts:579` refuses a client-written `status: 'approved'`), so the cost is created
 * `pending_approval` and approved over the route — the same two writes a farmer makes.
 */
async function addCost(
  farm: Farm,
  body: {
    cycle_id: string
    allocated_from: 'farm_overhead' | 'direct'
    amount_piastres: number
    occurred_at: string
    note: string
  },
): Promise<string> {
  const created = await farm.post('/expenses', {
    expense_type: 'general',
    payment_method: 'cash',
    status: 'pending_approval',
    ...body,
  })
  if (created.status !== 201) {
    throw new Error(`expense create failed: ${describeResult(created)}`)
  }
  return String(data<Record<string, unknown>>(created)['id'])
}

async function approveCost(farm: Farm, id: string): Promise<void> {
  const approved = await farm.post(`/expenses/${id}/approve`, { decision: 'approve' })
  expect(approved.status, describeResult(approved)).toBe(200)
  expect(data<Record<string, unknown>>(approved)['status']).toBe('approved')
}

async function addApprovedOverhead(
  farm: Farm,
  cycleId: string,
  amountPiastres: number,
  occurredAt: string,
): Promise<void> {
  await approveCost(
    farm,
    await addCost(farm, {
      cycle_id: cycleId,
      allocated_from: 'farm_overhead',
      amount_piastres: amountPiastres,
      occurred_at: occurredAt,
      note: `overhead-${String(amountPiastres)}`,
    }),
  )
}

/** The shares as a sorted vector, so the pinned piastres are asserted without trusting row order. */
const sortedShares = (body: AllocationBody): number[] =>
  body.chambers.map((chamber) => chamber.share_piastres).sort((a, b) => a - b)

function shareOf(body: AllocationBody, chamberId: string): Chamber {
  const chamber = body.chambers.find((row) => row.chamber_id === chamberId)
  expect(chamber, `chambers: ${JSON.stringify(body.chambers)}`).toBeDefined()
  return chamber as Chamber
}

describe('the overhead allocation report conserves the pool it was given', () => {
  // January and February 2000: deep enough in the past that the month end, not `new Date()`, clips the
  // overlap, so the two chambers below always carry the same non-zero weight.
  const START = '2000-01-05'
  const ODD_POOL = 100001
  const EVEN_POOL = 100000

  let farm: Farm
  let firstChamber: string
  let secondChamber: string
  let firstCycle: string

  beforeAll(async () => {
    farm = await startConvexFarm()
    const first = await addChamber(farm, 'AL01', 10000, START)
    const second = await addChamber(farm, 'AL02', 10000, START)
    firstChamber = first.chamberId
    secondChamber = second.chamberId
    firstCycle = first.cycleId
    await addApprovedOverhead(farm, firstCycle, ODD_POOL, '2000-01-15T09:00:00.001Z')
    await addApprovedOverhead(farm, firstCycle, EVEN_POOL, '2000-02-15T09:00:00.001Z')
  })

  afterAll(async () => {
    await farm.close()
  })

  it('splits one odd pool between two equal chambers without inventing a piastre', async () => {
    const body = await bodyOf(await allocationOf(farm, '2000-01'))
    expect(body.period).toBe('2000-01')
    expect(body.basis).toBe('area_days')
    expect(body.pool_piastres).toBe(ODD_POOL)

    // The two equal chambers carry the same weight by construction, so neither can be favoured.
    expect(shareOf(body, firstChamber).weight).toBe(shareOf(body, secondChamber).weight)
    expect(shareOf(body, firstChamber).weight).toBeGreaterThan(0)

    expect(sum(body.chambers.map((chamber) => chamber.share_piastres))).toBe(ODD_POOL)
    expect(body.unallocated_piastres).toBe(0)
    // p8's `100001 / [6000, 6000, 0]` vector: 50001 + 50000, and nothing for the zero-weight chamber.
    expect(sortedShares(body)).toEqual([0, 50000, 50001])
    expect(shareOf(body, SEEDED_CHAMBER_ID).share_piastres).toBe(0)
  })

  it('splits one even pool exactly down the middle, with nothing left over', async () => {
    const body = await bodyOf(await allocationOf(farm, '2000-02'))
    expect(body.pool_piastres).toBe(EVEN_POOL)
    expect(sum(body.chambers.map((chamber) => chamber.share_piastres))).toBe(EVEN_POOL)
    expect(body.unallocated_piastres).toBe(0)
    expect(sortedShares(body)).toEqual([0, 50000, 50000])
  })

  it('splits an odd pool of 100003 so the parts still sum to the pool', async () => {
    // 100003 is one piastre past two equal halves: `floor(100003/2) = 50001` each, one leftover, and
    // the remainder rank hands it to the first recipient. A half-up base share would answer 50002 +
    // 50002 = 100004 — an invented piastre.
    await addApprovedOverhead(farm, firstCycle, 100003, '2000-03-15T09:00:00.001Z')
    const body = await bodyOf(await allocationOf(farm, '2000-03'))
    expect(body.pool_piastres).toBe(100003)
    expect(sortedShares(body)).toEqual([0, 50001, 50002])
    expect(sum(body.chambers.map((chamber) => chamber.share_piastres))).toBe(100003)
    expect(
      body.chambers.every((chamber) => Number.isSafeInteger(chamber.share_piastres)),
      `shares: ${JSON.stringify(body.chambers)}`,
    ).toBe(true)
  })

  it('keeps a cost the owner has not approved out of the pool', async () => {
    // PLAN §7.4 step 1: the pool is the set of *approved* farm-overhead facts. A pending row is not
    // money yet, so it must not be apportioned — and the moment it is approved the same pool must be
    // conserved exactly, which is what the second read proves.
    const pendingId = await addCost(farm, {
      cycle_id: firstCycle,
      allocated_from: 'farm_overhead',
      amount_piastres: ODD_POOL,
      occurred_at: '2000-04-15T09:00:00.001Z',
      note: 'overhead-not-yet-approved',
    })

    const empty = await bodyOf(await allocationOf(farm, '2000-04'))
    expect(empty.pool_piastres).toBe(0)
    expect(empty.unallocated_piastres).toBe(0)
    expect(sortedShares(empty)).toEqual([0, 0, 0])

    await approveCost(farm, pendingId)

    const afterApproval = await bodyOf(await allocationOf(farm, '2000-04'))
    expect(afterApproval.pool_piastres).toBe(ODD_POOL)
    expect(
      sum(afterApproval.chambers.map((chamber) => chamber.share_piastres)) +
        afterApproval.unallocated_piastres,
    ).toBe(ODD_POOL)
    expect(sortedShares(afterApproval)).toEqual([0, 50000, 50001])
  })

  it('keeps an approved cost that is charged directly out of the overhead pool', async () => {
    // A `direct` row is its cycle's own money (PRD §9, PLAN §7.3), so `allocated_from` selects the pool
    // (`convex/reports_ops.ts:315`). Approval alone must not promote it into the shared overhead.
    const directId = await addCost(farm, {
      cycle_id: firstCycle,
      allocated_from: 'direct',
      amount_piastres: 700000,
      occurred_at: '2000-05-16T09:00:00.001Z',
      note: 'direct-cost',
    })
    await approveCost(farm, directId)

    const withoutOverhead = await bodyOf(await allocationOf(farm, '2000-05'))
    expect(withoutOverhead.pool_piastres).toBe(0)
    expect(sortedShares(withoutOverhead)).toEqual([0, 0, 0])

    await addApprovedOverhead(farm, firstCycle, EVEN_POOL, '2000-05-20T09:00:00.001Z')

    const body = await bodyOf(await allocationOf(farm, '2000-05'))
    // The pool is the overhead row alone: 700 000 of directly-charged cost contributes nothing.
    expect(body.pool_piastres).toBe(EVEN_POOL)
    expect(
      sum(body.chambers.map((chamber) => chamber.share_piastres)) + body.unallocated_piastres,
    ).toBe(EVEN_POOL)
  })
})

describe('one pool split three ways is still exactly the pool', () => {
  // The route-level twin of p8's `100001 / [1, 1, 1]` and of the pinned PLAN-backend.md §7.5 remainder
  // row `100000 / [1,1,1] → 33334 / 33333 / 33333`: three chambers of one area and one start date, so
  // their weights are equal by construction and the leftover piastres are the whole question.
  const START = '2000-01-05'

  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    const chambers = [
      await addChamber(farm, 'AL11', 10000, START),
      await addChamber(farm, 'AL12', 10000, START),
      await addChamber(farm, 'AL13', 10000, START),
    ]
    const cycleId = chambers[0]?.cycleId as string
    await addApprovedOverhead(farm, cycleId, 100001, '2000-01-15T09:00:00.001Z')
    await addApprovedOverhead(farm, cycleId, 100000, '2000-02-15T09:00:00.001Z')
  })

  afterAll(async () => {
    await farm.close()
  })

  it('splits an odd pool three ways and still spends exactly it', async () => {
    const body = await bodyOf(await allocationOf(farm, '2000-01'))
    expect(body.pool_piastres).toBe(100001)
    expect(body.unallocated_piastres).toBe(0)
    expect(sum(body.chambers.map((chamber) => chamber.share_piastres))).toBe(100001)
    // 33334 + 33334 + 33333, plus nothing for the zero-weight seeded chamber.
    expect(sortedShares(body)).toEqual([0, 33333, 33334, 33334])
  })

  it('splits the pinned even pool three ways without losing a piastre to rounding', async () => {
    const body = await bodyOf(await allocationOf(farm, '2000-02'))
    expect(body.pool_piastres).toBe(100000)
    // A half-up base share answers 33333 × 3 = 99999 — one piastre of the pool silently dropped, which
    // is the failure §7.4 step 4 exists to prevent.
    expect(sum(body.chambers.map((chamber) => chamber.share_piastres))).toBe(100000)
    expect(sortedShares(body)).toEqual([0, 33333, 33333, 33334])
    expect(body.unallocated_piastres).toBe(0)
  })
})

describe('a period nobody operates in leaves the pool unallocated', () => {
  // PLAN-backend.md §7.4 step 5: zero total weight is never a division by zero and never a dropped
  // pool. `convex/seed.ts:66` seeds the only chamber with `shelf_area_cm2: null`, so this farm has no
  // eligible recipient at all (`convex/reports_ops.ts:345` reads the area as 0).
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addApprovedOverhead(farm, '4', 100000, '2000-01-15T09:00:00.001Z')
  })

  afterAll(async () => {
    await farm.close()
  })

  it('reports the whole pool as unallocated and every chamber as nothing', async () => {
    const body = await bodyOf(await allocationOf(farm, '2000-01'))
    expect(body.pool_piastres).toBe(100000)
    expect(body.total_weight).toBe(0)
    expect(body.unallocated_piastres).toBe(100000)
    expect(sum(body.chambers.map((chamber) => chamber.share_piastres))).toBe(0)
    expect(body.chambers.map((chamber) => chamber.chamber_id)).toEqual([SEEDED_CHAMBER_ID])
  })
})

describe('the allocation report refuses what it cannot answer', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses a period that is not a YYYY-MM month', async () => {
    const missing = await allocationOf(farm, '')
    expect(missing.status, describeResult(missing)).toBe(400)
    expect(errorCode(missing)).toBe('PERIOD_INVALID')

    const malformed = await allocationOf(farm, '2000-1')
    expect(malformed.status, describeResult(malformed)).toBe(400)
    expect(errorCode(malformed)).toBe('PERIOD_INVALID')
  })

  it('refuses an anonymous read of the farm costs', async () => {
    const anonymous = await farm.request('GET', '/reports/overhead-allocation?period=2000-01', {
      token: null,
    })
    expect(anonymous.status, describeResult(anonymous)).toBe(401)
    expect(errorCode(anonymous)).toBe('AUTH_REQUIRED')
  })
})
