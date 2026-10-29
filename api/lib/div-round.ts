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
