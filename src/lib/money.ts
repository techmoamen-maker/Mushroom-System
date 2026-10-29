/** Money is an integer number of piastres everywhere; the UI adds the decimal point. */
export function formatEgp(piastres: number): string {
  if (!Number.isSafeInteger(piastres)) {
    throw new Error(`money must be integer piastres, got ${piastres}`)
  }
  const negative = piastres < 0
  const abs = Math.abs(piastres)
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${negative ? '-' : ''}${whole}.${frac}`
}

const EGP_INPUT_RE = /^-?\d{1,12}(\.\d{1,2})?$/

export function parseEgpToPiastres(input: string): number {
  const trimmed = input.trim()
  if (!EGP_INPUT_RE.test(trimmed)) {
    throw new Error('أدخل مبلغ صحيح بحد أقصى منزلتين عشريتين')
  }
  const negative = trimmed.startsWith('-')
  const unsigned = negative ? trimmed.slice(1) : trimmed
  const [whole, frac = ''] = unsigned.split('.')
  const piastres = BigInt(whole ?? '0') * 100n + BigInt(frac.padEnd(2, '0'))
  const value = Number(piastres)
  return negative ? -value : value
}

/** `qty_milli × unit_price_piastres ÷ 1000`, rounded half-up, in piastres. */
export function lineValuePiastres(qtyMilli: number, unitPricePiastres: number): number {
  const product = BigInt(qtyMilli) * BigInt(unitPricePiastres)
  const denominator = 1000n
  const negative = product < 0n
  const abs = negative ? -product : product
  const rounded = (abs * 2n + denominator) / (denominator * 2n)
  return negative ? -Number(rounded) : Number(rounded)
}

export function signedQty(qtyMilli: number, isReturn: boolean): number {
  return isReturn ? -qtyMilli : qtyMilli
}
