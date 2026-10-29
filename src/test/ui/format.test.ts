import { describe, expect, it } from 'vitest'
import {
  daysInMonth,
  formatAgo,
  formatDate,
  formatDateTime,
  formatTime,
  integerText,
  isoDateFromValue,
  isoDateParts,
  isoDateShift,
  isoDateToday,
  isoMonthStart,
  kgFromGrams,
  kgWithUnit,
  milliValue,
  moneyEgp,
  moneyPiastres,
  percentFromBp,
  qtyMilliUnits,
  qtyWithUnit,
  signedNumber,
  squareMetresFromCm2,
  textToMilli,
} from '@/src/lib/format'
import { COPY } from '@/src/lib/i18n'

/**
 * PLAN §2.2 + §7: Cairo calendar dates, Western digits, thousands grouping by
 * string maths, and every quantity rendered from an integer. These are the rules
 * the whole UI inherits, so they are pinned here rather than per screen.
 */
describe('display formatters', () => {
  it('renders business dates as dd/mm/yyyy with Western digits', () => {
    expect(formatDate('2026-03-15')).toBe('15/03/2026')
    expect(formatDate(null)).toBe(COPY.common.notAvailable)
    expect(formatDate('ليست تاريخًا')).toBe(COPY.common.notAvailable)
  })

  it('reads an ISO instant in Cairo, never in the device zone', () => {
    expect(formatTime('2026-03-15T00:30:00Z')).toBe('02:30')
    expect(formatDate('2026-10-31T22:00:00Z')).toBe('01/11/2026')
    expect(formatDateTime('2026-03-15T00:30:00Z')).toBe('15/03/2026 02:30')
    expect(isoDateFromValue('2026-10-31T22:00:00Z')).toBe('2026-11-01')
  })

  it('shifts calendar days without float or instant arithmetic', () => {
    const noon = Date.parse(`${isoDateToday()}T12:00:00Z`)
    expect(Date.parse(`${isoDateShift(-1)}T12:00:00Z`)).toBe(noon - 86_400_000)
    expect(Date.parse(`${isoDateShift(1)}T12:00:00Z`)).toBe(noon + 86_400_000)
    expect(isoMonthStart()).toMatch(/^\d{4}-\d{2}-01$/)
  })

  it('parses ISO parts and month lengths including leap years', () => {
    expect(isoDateParts('2026-10-07')).toEqual({ year: 2026, month: 10, day: 7 })
    expect(isoDateParts('7/10/2026')).toBeNull()
    expect(isoDateParts(null)).toBeNull()
    expect(daysInMonth(2024, 2)).toBe(29)
    expect(daysInMonth(2026, 2)).toBe(28)
    expect(daysInMonth(2026, 12)).toBe(31)
  })

  it('groups money by thousands and keeps piastres integral', () => {
    expect(moneyPiastres(120000)).toBe('1,200.00')
    expect(moneyEgp(120000)).toBe('1,200.00 EGP')
    expect(moneyEgp(0)).toBe('0.00 EGP')
    expect(moneyEgp(99)).toBe('0.99 EGP')
    expect(moneyEgp(-12345678901)).toBe('-123,456,789.01 EGP')
    expect(moneyEgp(123456789012345)).toBe('1,234,567,890,123.45 EGP')
  })

  it('renders quantities from integers only', () => {
    expect(kgFromGrams(31500)).toBe('31.5')
    expect(kgWithUnit(31500)).toBe(`31.5 ${COPY.common.kg}`)
    expect(kgFromGrams(999)).toBe('1.0')
    expect(milliValue(23500)).toBe('23.5')
    expect(milliValue(23456, 2)).toBe('23.46')
    expect(qtyMilliUnits(1500)).toBe('1.50')
    expect(qtyWithUnit(1000, 'piece')).toBe(`1 ${COPY.common.piece}`)
    expect(qtyWithUnit(2500, 'L')).toBe(`2.50 ${COPY.common.litre}`)
    expect(percentFromBp(4200)).toBe(`42.00${COPY.common.percent}`)
    expect(percentFromBp(-150)).toBe(`-1.50${COPY.common.percent}`)
    expect(squareMetresFromCm2(1_000_000)).toBe(`100.00 ${COPY.common.squareMetre}`)
    expect(squareMetresFromCm2(null)).toBe(COPY.common.notAvailable)
    expect(integerText(1_234_567)).toBe('1,234,567')
    expect(integerText(null)).toBe(COPY.common.notAvailable)
    expect(signedNumber(-25, 2)).toBe('-25.00')
    expect(signedNumber(1234.5, 1)).toBe('1,234.5')
  })

  it('converts typed text to the integer the API wants, or refuses', () => {
    expect(textToMilli('12')).toBe(12_000)
    expect(textToMilli('1.5')).toBe(1_500)
    expect(textToMilli('0.001')).toBe(1)
    expect(textToMilli('1.234')).toBe(1_234)
    expect(textToMilli(' 2.50 ')).toBe(2_500)
    expect(textToMilli('1.2345')).toBeNull()
    expect(textToMilli('-1')).toBeNull()
    expect(textToMilli('')).toBeNull()
    expect(textToMilli('١٢')).toBeNull()
  })

  it('says how long ago in Cairo-relative Arabic with Western digits', () => {
    const now = Date.parse('2026-03-15T12:00:00Z')
    expect(formatAgo('2026-03-15T11:59:30Z', now)).toBe(COPY.common.agoNow)
    expect(formatAgo('2026-03-15T11:59:00Z', now)).toBe(`${COPY.common.agoSince} 1 ${COPY.common.minutesUnit}`)
    expect(formatAgo('2026-03-15T11:47:00Z', now)).toBe(`${COPY.common.agoSince} 13 ${COPY.common.minutesUnit}`)
    expect(formatAgo('2026-03-15T09:00:00Z', now)).toBe(`${COPY.common.agoSince} 3 ${COPY.common.hoursUnit}`)
    expect(formatAgo('2026-03-13T09:00:00Z', now)).toBe('13/03/2026')
  })
})
