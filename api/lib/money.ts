import { divRound } from './div-round'

export function isMoneyString(value: unknown): value is string {
  return typeof value === 'string' && /^-?\d{1,15}$/.test(value)
}

export function toMoneyString(piastres: number): string {
  return String(piastres)
}

export function sumMoney(values: Iterable<number>): number {
  let total = 0
  for (const v of values) {
    total += v
  }
  return total
}

const EGP_DECIMAL_RE = /^-?\d{1,12}(\.\d{1,2})?$/

export function parseEgpDecimalToPiastres(value: string): number {
  if (!EGP_DECIMAL_RE.test(value)) {
    throw new Error(`not an EGP decimal with <=2 fraction digits: ${value}`)
  }
  const negative = value.startsWith('-')
  const unsigned = negative ? value.slice(1) : value
  const dot = unsigned.indexOf('.')
  const intPart = dot === -1 ? unsigned : unsigned.slice(0, dot)
  const fracPart = dot === -1 ? '' : unsigned.slice(dot + 1)
  const piastres = BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, '0').slice(0, 2))
  const n = Number(piastres)
  return negative ? -n : n
}

export function isQtyMilli(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function apportionLargestRemainder(
  pool: number,
  weights: number[],
): { shares: number[]; unallocated: number } {
  const valid = weights.every((w) => Number.isSafeInteger(w) && w >= 0)
  if (!valid) {
    throw new Error('allocation weights must be non-negative safe integers')
  }
  const totalWeight = weights.reduce((a, b) => a + b, 0)
  if (totalWeight === 0) {
    return { shares: weights.map(() => 0), unallocated: pool }
  }
  const bids = weights.map((w) => BigInt(pool) * BigInt(w))
  const denom = BigInt(totalWeight)
  const floors = bids.map((bid) => floorDivide(bid, denom))
  const shares = floors.map((share) => Number(share))
  const leftover = pool - shares.reduce((a, b) => a + b, 0)
  if (leftover === 0) {
    return { shares, unallocated: 0 }
  }
  const order = bids
    .map((bid, i) => ({ i, remainder: bid - floors[i]! * denom }))
    .sort((a, b) => {
      if (a.remainder !== b.remainder) {
        return a.remainder > b.remainder ? -1 : 1
      }
      return a.i - b.i
    })
  // Flooring leaves a non-negative deficit smaller than the recipient count, so
  // only the extra piastres are handed out — the pool is never overshot.
  const sharesOut = [...shares]
  for (const o of order.slice(0, Math.max(0, leftover))) {
    sharesOut[o.i] = sharesOut[o.i]! + 1
  }
  return { shares: sharesOut, unallocated: 0 }
}

function floorDivide(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator
  return numerator < 0n && numerator % denominator !== 0n ? quotient - 1n : quotient
}
