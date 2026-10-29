import { describe, expect, it } from 'vitest'
import { divRound } from '../../../../api/lib/div-round'
import {
  apportionLargestRemainder,
  isMoneyString,
  parseEgpDecimalToPiastres,
  toMoneyString,
} from '../../../../api/lib/money'

describe('divRound — one rounding rule, half-up away from zero', () => {
  it('rounds positives half-up', () => {
    expect(divRound(0, 1)).toBe(0)
    expect(divRound(1, 2)).toBe(1)
    expect(divRound(3, 2)).toBe(2)
    expect(divRound(5, 2)).toBe(3)
    expect(divRound(9, 5)).toBe(2)
    expect(divRound(15, 4)).toBe(4)
    expect(divRound(2125000, 30)).toBe(70833)
    expect(divRound(100000000, 125000)).toBe(800)
  })

  it('rounds negatives half-away-from-zero', () => {
    expect(divRound(-3, 2)).toBe(-2)
    expect(divRound(-1, 2)).toBe(-1)
    expect(divRound(-5, 3)).toBe(-2)
    expect(divRound(-15, 4)).toBe(-4)
  })

  it('accepts bigint inputs exactly', () => {
    expect(divRound(2125000n, 30n)).toBe(70833)
    expect(divRound(100000n * 6000n, 13000n)).toBe(46154)
  })

  it('rejects a non-positive denominator', () => {
    expect(() => divRound(1, 0)).toThrow()
    expect(() => divRound(1, -2)).toThrow()
  })

  it('rejects numerators beyond the safe range', () => {
    expect(() => divRound(9007199254740992n, 2)).toThrow()
  })
})

describe('money strings cross the wire as integer piastres', () => {
  it('recognises and formats integer piastre strings', () => {
    expect(isMoneyString('45400')).toBe(true)
    expect(isMoneyString('-7')).toBe(true)
    expect(isMoneyString('12.5')).toBe(false)
    expect(isMoneyString('')).toBe(false)
    expect(isMoneyString(45400)).toBe(false)
    expect(toMoneyString(45400)).toBe('45400')
  })
})

describe('parseEgpDecimalToPiastres — legacy EGP decimals convert exactly', () => {
  it('converts documented values with no float math', () => {
    expect(parseEgpDecimalToPiastres('454')).toBe(45400)
    expect(parseEgpDecimalToPiastres('454.5')).toBe(45450)
    expect(parseEgpDecimalToPiastres('454.55')).toBe(45455)
    expect(parseEgpDecimalToPiastres('0.05')).toBe(5)
    expect(parseEgpDecimalToPiastres('-12.34')).toBe(-1234)
  })

  it('rejects values with more than two fraction digits', () => {
    expect(() => parseEgpDecimalToPiastres('454.555')).toThrow()
  })
})

describe('apportionLargestRemainder — pool conservation per PLAN §7.5', () => {
  it('exact split: pool 100000 over weights 6000/6000/1000 gives 46154/46154/7692', () => {
    const { shares, unallocated } = apportionLargestRemainder(100000, [6000, 6000, 1000])
    expect(shares).toEqual([46154, 46154, 7692])
    expect(unallocated).toBe(0)
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100000)
  })

  it('remainder split: pool 100000 over weights 1/1/1 gives 33334/33333/33333, never 99999', () => {
    const { shares, unallocated } = apportionLargestRemainder(100000, [1, 1, 1])
    expect(shares).toEqual([33334, 33333, 33333])
    expect(unallocated).toBe(0)
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100000)
  })

  it('zero total weight leaves the pool unallocated', () => {
    const { shares, unallocated } = apportionLargestRemainder(100000, [0, 0, 0])
    expect(shares).toEqual([0, 0, 0])
    expect(unallocated).toBe(100000)
  })

  it('rejects negative weights', () => {
    expect(() => apportionLargestRemainder(100, [1, -1])).toThrow()
  })
})
