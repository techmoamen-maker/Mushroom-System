/**
 * Integer-piastre math. `divRound` is half-up over BigInt so 2^53-scale factors
 * either round correctly or throw instead of silently losing piastres.
 */
export function divRound(num: number | bigint, den: number | bigint): number {
  const n = BigInt(num)
  const d = BigInt(den)
  if (d <= 0n) {
    throw new Error(`divRound requires a positive denominator, got ${den}`)
  }
  if (n > 9007199254740991n || n < -9007199254740991n) {
    throw new Error(`divRound numerator exceeds safe range: ${n}`)
  }
  const abs = n < 0n ? -n : n
  const q = (abs * 2n + d) / (d * 2n)
  return n < 0n ? -Number(q) : Number(q)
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
