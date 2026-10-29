import { formatEgp } from '@/src/lib/money'
import { agoText, COPY } from '@/src/lib/i18n'

/**
 * Display helpers only — PLAN-frontend.md §7.
 * Dates are always `Africa/Cairo`, `dd/mm/yyyy`, Western digits.
 * Money is always integer piastres through `formatEgp` (never parseFloat).
 * Nothing here computes a total: totals come from the server (FE-5).
 */

const DATE_FMT = new Intl.DateTimeFormat('ar-EG-u-nu-latn-ca-gregory', {
  timeZone: 'Africa/Cairo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})

const TIME_FMT = new Intl.DateTimeFormat('ar-EG-u-nu-latn-ca-gregory', {
  timeZone: 'Africa/Cairo',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

const ISO_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function partsOf(value: string | number | Date): Date | null {
  if (typeof value === 'number') {
    return new Date(value)
  }
  if (typeof value === 'object') {
    return value
  }
  // `YYYY-MM-DD` is a farm business date, not an instant: read it as calendar fields
  // so a chamber entry at 01:00 Cairo never shifts to the previous day.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (dateOnly !== null) {
    const [, year, month, day] = dateOnly
    return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12, 0, 0))
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export function formatDate(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined) {
    return COPY.common.notAvailable
  }
  const date = partsOf(value)
  if (date === null) {
    return COPY.common.notAvailable
  }
  const parts = DATE_FMT.formatToParts(date)
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('day')}/${pick('month')}/${pick('year')}`
}

export function formatTime(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined) {
    return COPY.common.notAvailable
  }
  const date = partsOf(value)
  if (date === null) {
    return COPY.common.notAvailable
  }
  return TIME_FMT.format(date)
}

export function formatDateTime(value: string | number | Date | null | undefined): string {
  return `${formatDate(value)} ${formatTime(value)}`
}

/** `YYYY-MM-DD` for Cairo today — form default only, never a sync cursor (§3.1). */
export function isoDateToday(): string {
  return ISO_DATE_FMT.format(new Date())
}

export function isoDateFromValue(value: string | number | Date | null | undefined): string | null {
  const date = value === null || value === undefined ? null : partsOf(value)
  if (date === null) {
    return null
  }
  return ISO_DATE_FMT.format(date)
}

/** First day of the current Cairo month, for the default KPI window. */
export function isoMonthStart(): string {
  const today = isoDateToday()
  return `${today.slice(0, 7)}-01`
}

/**
 * A Cairo business date → the ISO instant an `*_at` field needs. Noon UTC is the
 * one hour that stays the same calendar day in Cairo in every season, so a
 * business number never takes the device clock (FE-5). The millisecond is `001`
 * because the server's own check (`api/lib/validate.ts:15`, `isIsoUtc`) rejects an
 * instant whose milliseconds are `000` or absent — Backend ask: accept them; the
 * test in `format.test.ts` pins this so the workaround disappears with the fix.
 */
export function farmInstant(iso: string): string {
  return `${iso}T12:00:00.001Z`
}

/**
 * A `YYYY-MM-DD` business date plus N calendar days, mirroring the server's own due-date
 * default (`api/routes/sales.ts:231`). Null when the text is not an ISO date, so a caller
 * never sends a shifted `NaN`.
 */
export function farmDateAdd(iso: string, days: number): string | null {
  const parts = isoDateParts(iso)
  if (parts === null) {
    return null
  }
  return ISO_DATE_FMT.format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days, 12)))
}

/**
 * Cairo calendar day shifted by `days` (negative back in time). Field arithmetic,
 * not `24h × n` on an instant, so the twice-a-year DST change cannot skip a day.
 */
export function isoDateShift(days: number): string {
  const today = isoDateToday()
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  const day = Number(today.slice(8, 10))
  return ISO_DATE_FMT.format(new Date(Date.UTC(year, month - 1, day + days, 12)))
}

/** `YYYY-MM-DD` → calendar parts, or null when the text is not an ISO date. */
export function isoDateParts(iso: string | null | undefined): { year: number; month: number; day: number } | null {
  if (typeof iso !== 'string') {
    return null
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (match === null) {
    return null
  }
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/** How many days a `YYYY-MM` has. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function formatAgo(value: string | number | Date | null | undefined, now = Date.now()): string {
  const date = value === null || value === undefined ? null : partsOf(value)
  if (date === null) {
    return COPY.common.notAvailable
  }
  const minutes = Math.max(0, Math.floor((now - date.getTime()) / 60_000))
  if (minutes < 1) {
    return COPY.common.agoNow
  }
  if (minutes < 60) {
    return agoText('minutes', minutes)
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return agoText('hours', hours)
  }
  return formatDate(value)
}

/** Thousands grouping on an integer string — string maths, no parseFloat (FE-6). */
function groupThousands(intPart: string): string {
  const negative = intPart.startsWith('-')
  const digits = negative ? intPart.slice(1) : intPart
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return negative ? `-${grouped}` : grouped
}

/** Piastres → `1,234.56 EGP` inside the money run. The only money renderer (FE-6). */
export function moneyPiastres(piastres: number): string {
  const formatted = formatEgp(piastres)
  const [whole, frac] = formatted.split('.')
  return `${groupThousands(whole ?? '0')}.${frac ?? '00'}`
}

export function moneyEgp(piastres: number): string {
  return `${moneyPiastres(piastres)} ${COPY.common.egp}`
}

/**
 * Fixed-point render of an integer scaled by 10^decimals. Integer maths only, so
 * weights and sensor values never inherit float drift.
 */
function renderScaled(integerValue: number, scale: number, decimals: number): string {
  const negative = integerValue < 0
  const abs = Math.abs(integerValue)
  const base = 10 ** decimals
  const rounded = Math.floor((abs * base + scale / 2) / scale)
  const whole = Math.floor(rounded / base)
  const frac = rounded % base
  const wholeText = groupThousands(String(whole))
  if (decimals === 0) {
    return negative ? `-${wholeText}` : wholeText
  }
  return `${negative ? '-' : ''}${wholeText}.${String(frac).padStart(decimals, '0')}`
}

/** `value_milli` (°C, %, ppm, rpm, hours) → display number. */
export function milliValue(valueMilli: number, decimals = 1): string {
  return renderScaled(valueMilli, 1000, decimals)
}

/** Grams → kilograms display, 1 decimal (PLAN Q-6: harvest unit is كجم). */
export function kgFromGrams(grams: number, decimals = 1): string {
  return renderScaled(grams, 1000, decimals)
}

/** `qty_milli` (milli-grams / milli-litres / milli-pieces) → display number. */
export function qtyMilliUnits(qtyMilli: number, decimals = 2): string {
  return renderScaled(qtyMilli, 1000, decimals)
}

export function kgWithUnit(grams: number): string {
  return `${kgFromGrams(grams)} ${COPY.common.kg}`
}

export function qtyWithUnit(qtyMilli: number, unit: 'kg' | 'L' | 'piece'): string {
  const label = unit === 'kg' ? COPY.common.kg : unit === 'L' ? COPY.common.litre : COPY.common.piece
  const decimals = unit === 'piece' ? 0 : 2
  return `${qtyMilliUnits(qtyMilli, decimals)} ${label}`
}

/**
 * Typed quantity → the integer the API wants. Both `*_g` (grams) and `qty_milli`
 * (milli-kg / milli-L / milli-piece) scale by 1000, so one function covers them.
 * Returns null instead of guessing when the text is not a clean 3-decimal number.
 */
export function textToMilli(input: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(input.trim())
  if (match === null) {
    return null
  }
  const whole = Number(match[1])
  const fracText = (match[2] ?? '').padEnd(3, '0')
  return whole * 1000 + Number(fracText)
}

/** Basis points → percent string (2 decimals, Western digits). */
export function percentFromBp(bp: number): string {
  return `${renderScaled(bp, 100, 2)}${COPY.common.percent}`
}

export function squareMetresFromCm2(areaCm2: number | null): string {
  if (areaCm2 === null) {
    return COPY.common.notAvailable
  }
  return `${renderScaled(areaCm2, 10_000, 2)} ${COPY.common.squareMetre}`
}

export function daysLabel(days: number | null | undefined): string {
  if (days === null || days === undefined) {
    return COPY.common.notAvailable
  }
  return `${days} ${COPY.common.days}`
}

export function signedNumber(value: number, decimals = 2): string {
  return renderScaled(value, 1, decimals)
}

/** Plain integer with grouping (counts, grams totals shown raw). */
export function integerText(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return COPY.common.notAvailable
  }
  return groupThousands(String(value))
}

/**
 * Six bare hex digits is how the server stores a user's colour (`admin.ts:17` rejects `#`), and
 * CSS needs the prefix. It is user data painted through `style`, not a design token, so the `#`
 * is added only here, at the paint edge.
 */
export function cssColor(color: string): string {
  return `#${color}`
}
