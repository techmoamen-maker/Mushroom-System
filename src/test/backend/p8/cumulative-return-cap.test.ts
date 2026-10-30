import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addWholesaleCustomer,
  data,
  errorCode,
  errorDetails,
  readRev,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * P0-7 — what a customer returns is capped by what the line actually sold, summed over every
 * return already booked against it. `POST /transactions/:id/return` (api/routes/sales.ts:505-560)
 * reads the invoice's rows inside the transaction and adds up the ones whose `line_no` is
 * `<source id>:return`, refusing 409 RETURN_EXCEEDS_SOLD when `Σ prior + qty > sold`. A cap that
 * only compares one request to the sold quantity lets the refund be written twice (PRD §12,
 * INV-9), and the sum must be keyed per source line — an invoice with three lines may return each
 * of them in full. A voided invoice is no longer a sale to return against (sales.ts:536), and the
 * signed refund value follows the same half-up rule as the forward line (api/lib/div-round.ts).
 */

const PRICE = 2000
/** Half of `1 000` qty_milli — two of these exhaust a line, a third piastre does not fit. */
const HALF = 500

interface SoldLine {
  id: string
}

let keySeq = 0

/** Books an invoice over the real path, so the returned line ids are the ones the route keys on. */
async function sell(
  session: Farm,
  lines: Array<{ qty_milli: number; unit_price_piastres: number }>,
): Promise<{ invoiceId: string; lines: SoldLine[] }> {
  keySeq += 1
  const res = await session.request('POST', '/invoices', {
    body: {
      customer_id: '1',
      issued_at: '2026-07-18T12:00:00.001Z',
      lines: lines.map((line) => ({
        cycle_id: '4',
        grade: 'A',
        qty_milli: line.qty_milli,
        unit_price_piastres: line.unit_price_piastres,
      })),
    },
    headers: { 'idempotency-key': `return-cap-invoice-${String(keySeq)}` },
  })
  if (res.status !== 201) {
    throw new Error(`invoice failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
  const body = data<{ id: string; lines: SoldLine[] }>(res)
  return { invoiceId: body.id, lines: body.lines }
}

function returnGoods(
  session: Farm,
  lineId: string,
  qty_milli: number,
  reason = 'تعفن',
) {
  keySeq += 1
  return session.request('POST', `/transactions/${lineId}/return`, {
    body: { qty_milli, return_reason: reason },
    headers: { 'idempotency-key': `return-cap-post-${String(keySeq)}` },
  })
}

async function returnRows(
  session: Farm,
  invoiceId: string,
): Promise<Array<Record<string, unknown>>> {
  const page = await session.repo.list<Record<string, unknown>>('transactions', {
    limit: 50,
    cursor: null,
    sortField: 'created_at',
    direction: 'asc',
    filters: [{ field: 'invoice_id', op: '==', value: invoiceId }],
    includeDeleted: false,
  })
  return page.data.filter((row) => row['is_return'] === true)
}

describe('returns are capped by the quantity the line sold', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addWholesaleCustomer(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses a third return once two half returns have used the whole line', async () => {
    const { invoiceId, lines } = await sell(farm, [{ qty_milli: 1000, unit_price_piastres: PRICE }])
    const lineId = lines[0]?.id as string

    expect((await returnGoods(farm, lineId, HALF)).status).toBe(201)
    expect((await returnGoods(farm, lineId, HALF)).status).toBe(201)

    const third = await returnGoods(farm, lineId, 1)
    expect(third.status).toBe(409)
    expect(errorCode(third)).toBe('RETURN_EXCEEDS_SOLD')
    // The refusal reports the sum of BOTH earlier returns, not the size of the last one.
    expect(errorDetails(third)?.['returned_qty_milli']).toBe(1000)
    expect(errorDetails(third)?.['sold_qty_milli']).toBe(1000)
    expect(await returnRows(farm, invoiceId)).toHaveLength(2)
  })

  it('refuses one return larger than the line, before any earlier return exists', async () => {
    const { invoiceId, lines } = await sell(farm, [{ qty_milli: 1000, unit_price_piastres: PRICE }])
    const lineId = lines[0]?.id as string

    const res = await returnGoods(farm, lineId, 1001)
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('RETURN_EXCEEDS_SOLD')
    expect(errorDetails(res)?.['sold_qty_milli']).toBe(1000)
    expect(await returnRows(farm, invoiceId)).toHaveLength(0)
  })

  it('takes the exact line quantity in one return and then refuses any more', async () => {
    const { invoiceId, lines } = await sell(farm, [{ qty_milli: 1000, unit_price_piastres: PRICE }])
    const lineId = lines[0]?.id as string

    expect((await returnGoods(farm, lineId, 1000)).status).toBe(201)
    const again = await returnGoods(farm, lineId, 1)
    expect(again.status).toBe(409)
    expect(errorCode(again)).toBe('RETURN_EXCEEDS_SOLD')
    expect(await returnRows(farm, invoiceId)).toHaveLength(1)
  })

  it('caps each sold line on its own, not the invoice as a whole', async () => {
    const { invoiceId, lines } = await sell(farm, [
      { qty_milli: 1000, unit_price_piastres: PRICE },
      { qty_milli: 1000, unit_price_piastres: PRICE },
    ])
    const first = lines[0]?.id as string
    const second = lines[1]?.id as string

    expect((await returnGoods(farm, first, 1000)).status).toBe(201)
    // A sum taken over the invoice would read 1 000 already returned here and refuse.
    expect((await returnGoods(farm, second, 1000)).status).toBe(201)
    expect(await returnRows(farm, invoiceId)).toHaveLength(2)

    const overdrawnOnSecond = await returnGoods(farm, second, 1)
    expect(overdrawnOnSecond.status).toBe(409)
    expect(errorDetails(overdrawnOnSecond)?.['returned_qty_milli']).toBe(1000)
  })

  it('refuses a return against an invoice the owner has voided', async () => {
    const { invoiceId, lines } = await sell(farm, [{ qty_milli: 1000, unit_price_piastres: PRICE }])
    const lineId = lines[0]?.id as string
    const voided = await farm.request('DELETE', `/invoices/${invoiceId}`, {
      ifMatch: await readRev(farm, 'invoices', invoiceId),
    })
    expect(voided.status).toBe(204)

    const res = await returnGoods(farm, lineId, 1)
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('INVOICE_VOID')
    expect(await returnRows(farm, invoiceId)).toHaveLength(0)
  })
})

describe('a refund is signed with the same half-up rule as the sale', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addWholesaleCustomer(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('rounds a half piastre away from zero, the way divRound rounds the sale up', async () => {
    // Sold: divRound(2 000 × 1 999, 1 000) = 3 998, exact.
    // Refunded: divRound(-1 500 × 1 999, 1 000) = -2 998,5 → -2 999. Truncation, `Math.round`
    // and half-to-even all answer -2 998, which would leave the cycle one piastre of revenue
    // the customer has already been credited for.
    const { lines } = await sell(farm, [{ qty_milli: 2000, unit_price_piastres: 1999 }])
    const lineId = lines[0]?.id as string

    const res = await returnGoods(farm, lineId, 1500)
    expect(res.status).toBe(201)
    expect(data<Record<string, unknown>>(res)['line_total_piastres']).toBe(-2999)

    const pl = data<{ sales_piastres: number }>(await farm.get('/cycles/4/report/pl'))
    expect(pl.sales_piastres).toBe(3998 - 2999)
  })
})
