import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isIsoUtc } from '../../../../api/lib/validate'
import { farmInstant } from '../../../../src/lib/format'
import { errorCode, startFarm, type Farm } from './farm-harness'

/**
 * `isIsoUtc` (api/lib/validate.ts:7-16) compares `toISOString()` against the input with `.000Z`
 * replaced by `Z`, so a stamp whose milliseconds are exactly zero can never equal itself: the
 * canonical JavaScript instant `2026-07-18T08:00:00.000Z` is REJECTED, and only a non-zero
 * millisecond value passes. The client compensates with `farmInstant` (`src/lib/format.ts:106`,
 * which hard-codes `.001Z`), so the pair works — but nothing proved that the value the client
 * produces is the value the server admits. That is the contract pinned here.
 */

const BUSINESS_DATES = ['2026-07-18', '2028-02-29', '2027-01-01', '2026-12-31']

function expenseBody(occurredAt: string): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'general',
    amount_piastres: 5000,
    occurred_at: occurredAt,
    payment_method: 'cash',
    status: 'draft',
    note: null,
  }
}

describe('the instant the client emits is the instant the server admits', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('accepts every farmInstant the screens can build', () => {
    for (const date of BUSINESS_DATES) {
      expect(isIsoUtc(farmInstant(date))).toBe(true)
    }
  })

  it('stores an expense whose instant came from farmInstant', async () => {
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(farmInstant('2026-07-18')),
      headers: { 'idempotency-key': 'instant-ok' },
    })
    expect(res.status).toBe(201)
  })

  it('rejects the canonical Date#toISOString stamp', async () => {
    const stamp = new Date(Date.parse('2026-07-18T08:00:00.000Z')).toISOString()
    expect(stamp).toBe('2026-07-18T08:00:00.000Z')
    const res = await farm.request('POST', '/expenses', {
      body: expenseBody(stamp),
      headers: { 'idempotency-key': 'instant-zero-ms' },
    })
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
  })

  it('rejects a whole-second stamp and a non-UTC offset, not just a bare date', () => {
    expect(isIsoUtc('2026-07-18T08:00:00Z')).toBe(false)
    expect(isIsoUtc('2026-07-18T08:00:00+02:00')).toBe(false)
    expect(isIsoUtc('2026-07-18')).toBe(false)
    expect(isIsoUtc('2026-07-18T08:00:00.500Z')).toBe(true)
  })
})
