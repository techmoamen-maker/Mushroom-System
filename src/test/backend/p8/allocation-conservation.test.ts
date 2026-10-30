import { describe, expect, it } from 'vitest'
import { apportionLargestRemainder } from '../../../../api/lib/money'

/**
 * Oracle: PLAN-backend.md:900 — «Σ share = pool», `0 ≤ unallocated < recipients.length`.
 * Largest-remainder apportionment means: floor each share, then hand the remaining
 * piastres out by remainder rank (ties: lower index first). Rounding the base share
 * half-up instead of flooring is what breaks conservation.
 *
 * Both vectors already pinned by the suite (100000/[6000,6000,1000] → 46154/46154/7692
 * and 100000/[1,1,1] → 33334/33333/33333) are reproduced by the canonical algorithm,
 * so these expectations do not contradict any passing test.
 */

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0)

describe('apportionLargestRemainder — the pool is never overshot', () => {
  // Guards the fix in api/lib/money.ts:52-73: base shares are floored (`floorDivide`) and the
  //   deficit is handed out through `order.slice(0, Math.max(0, leftover))`, so Σ share == pool and
  //   `unallocated` is 0. A half-up base or an unclamped slice fails here — the overshoot is
  //   invented piastres.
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
