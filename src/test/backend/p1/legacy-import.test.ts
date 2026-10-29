import { describe, expect, it } from 'vitest'
import { MemoryRepo } from '../../../../api/lib/repo/memory'
import { importLegacy, legacyToDocs } from '../../../../scripts/import-legacy'

const FIXTURE: Record<string, unknown> = {
  users: {
    '1': { name: 'المدير', role: 'owner', pin_hash: null, is_active: true },
  },
  greenhouses: {
    '1': { name: 'صوبة 1', code: 'GH01', monthly_rent: 2500.5, total_area: 400 },
  },
  cycles: {
    '4': {
      cycle_number: 'هبل',
      greenhouse_id: 1,
      initial_investment: 454,
      status: 'active',
      current_phase: 'harvesting',
    },
  },
  inventory: {
    '1': { name: 'كمبوست', default_unit_cost: 12.25, qty_on_hand: 900 },
  },
  petty_cash: {
    '1': { name: 'الخزنة', current_balance: 100.5, opened_at: '2026-07-18' },
  },
  petty_cash_transfers: {
    t1: {
      from_account: 'bank',
      to_account: '1',
      amount: 50,
      occurred_at: '2026-07-19',
      reason: 'تمويل',
    },
  },
}

describe('P1 legacy import — field mapping', () => {
  it('preserves keyed ids and coerces numeric references to strings', () => {
    const docs = legacyToDocs('cycles', { '4': { greenhouse_id: 1, initial_investment: 454 } })
    expect(docs).toEqual([
      { id: '4', data: { greenhouse_id: '1', initial_investment_piastres: 45400 } },
    ])
  })

  it('converts EGP once and drops derived/never-imported fields', () => {
    const docs = legacyToDocs('inventory_items', {
      '1': { name: 'كمبوست', default_unit_cost: 12.25, qty_on_hand: 900, below_safety: false },
    })
    expect(docs[0]?.data).toEqual({ name: 'كمبوست', default_unit_cost_piastres: 1225 })
  })

  it('maps monthly rent to rent_amount_piastres + rent_period monthly', () => {
    const docs = legacyToDocs('greenhouses', { '1': { monthly_rent: 2500.5 } })
    expect(docs[0]?.data).toEqual({ rent_amount_piastres: 250050, rent_period: 'monthly' })
  })

  it('rejects an EGP value that is not exactly convertible', () => {
    expect(() => legacyToDocs('expenses', { '1': { amount: 0.005 } })).toThrow()
  })
})

describe('P1 legacy import — reconciliation and audit', () => {
  it('turns current_balance into opening = balance − net transfers, preserving the on-screen number', async () => {
    const repo = new MemoryRepo({ now: () => '2026-10-24T00:00:00.000Z' })
    await importLegacy(repo, FIXTURE)

    const petty = await repo.get('petty_cash', '1')
    expect(petty?.['current_balance']).toBeUndefined()
    expect(petty?.['opening_balance_piastres']).toBe(5050)
    const transfer = await repo.get('petty_cash_transfers', 't1')
    expect(transfer?.['amount_piastres']).toBe(5000)
    expect((petty?.['opening_balance_piastres'] as number) + 5000).toBe(10050)
  })

  it('is idempotent by id + content and writes one audit row per created doc', async () => {
    const repo = new MemoryRepo({ now: () => '2026-10-24T00:00:00.000Z' })
    const first = await importLegacy(repo, FIXTURE)
    expect(first).toMatchObject({
      created: 6,
      updated: 0,
      unchanged: 0,
      auditRows: 6,
      unknownKeys: [],
    })

    const second = await importLegacy(repo, FIXTURE)
    expect(second).toMatchObject({ created: 0, updated: 0, unchanged: 6, auditRows: 0 })

    const audit = await repo.list('audit_log', {
      limit: 200,
      cursor: null,
      sortField: 'at',
      direction: 'asc',
      filters: [{ field: 'actor_user_id', op: '==', value: 'import' }],
      includeDeleted: false,
    })
    expect(audit.data).toHaveLength(6)
    expect(audit.data[0]).toMatchObject({ action: 'create', actor_user_id: 'import', result: 'ok' })
  })

  it('reports unmapped legacy keys instead of dropping them silently', async () => {
    const repo = new MemoryRepo()
    const result = await importLegacy(repo, { mystery: { '1': { x: 1 } } })
    expect(result.unknownKeys).toEqual(['mystery'])
    expect(result.created).toBe(0)
  })
})
