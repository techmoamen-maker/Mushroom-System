import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addCycle4Costs, addRow, data, startFarm, type Farm } from './farm-harness'

/**
 * P1-10: an approved `general`/`other` expense tied to a cycle used to vanish from the P&L
 * (`api/lib/aggregate.ts` counted only `maintenance`), so `net_profit_piastres` was
 * overstated while the dashboard counted the same row. INV-9. The pending row proves the
 * pool is approved-only, matching the dashboard's rule.
 */

interface PlBody {
  pools: Record<string, number>
  total_cost_piastres: number
  net_profit_piastres: number
}

function expense(id: string, amount: number, type: string, status: string): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: type,
    allocated_from: 'cycle',
    amount_piastres: amount,
    occurred_at: '2026-07-18T09:00:00.000Z',
    payment_method: 'cash',
    status,
    petty_cash_id: null,
    supplier_id: null,
    approved_by: status === 'approved' ? '1' : null,
    approved_at: status === 'approved' ? '2026-07-18T10:00:00.000Z' : null,
    note: id,
    receipt_url: null,
  }
}

describe('the P&L counts approved general and other spend', () => {
  let farm: Farm
  let before: PlBody

  beforeAll(async () => {
    farm = await startFarm()
    await addCycle4Costs(farm)
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status).toBe(200)
    before = data<PlBody>(res)
    await addRow(farm, 'expenses', 'gen-approved', expense('gen-approved', 100000, 'general', 'approved'))
    await addRow(farm, 'expenses', 'oth-approved', expense('oth-approved', 25000, 'other', 'approved'))
    await addRow(farm, 'expenses', 'gen-pending', expense('gen-pending', 50000, 'general', 'pending'))
    await addRow(farm, 'expenses', 'mnt-pending', expense('mnt-pending', 70000, 'maintenance', 'pending'))
  })

  afterAll(async () => {
    await farm.close()
  })

  it('puts approved general/other spend in pools.other', async () => {
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status).toBe(200)
    expect(data<PlBody>(res).pools['other']).toBe(125000)
  })

  it('raises total cost and lowers net profit by exactly that amount', async () => {
    const after = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    expect(after.total_cost_piastres).toBe(before.total_cost_piastres + 125000)
    expect(after.net_profit_piastres).toBe(before.net_profit_piastres - 125000)
    expect(after.total_cost_piastres).toBe(
      Object.values(after.pools).reduce((sum, value) => sum + value, 0),
    )
  })

  it('keeps a pending expense out of every pool, maintenance included', async () => {
    const after = data<PlBody>(await farm.get('/cycles/4/report/pl'))
    expect(after.pools['maintenance']).toBe(before.pools['maintenance'] ?? 0)
    expect(after.pools['other']).not.toBe(125000 + 50000)
  })

  it('reports pools.other as zero when no such expense exists', async () => {
    expect(before.pools['other']).toBe(0)
  })
})
