import { describe, expect, it } from 'vitest'
import { MemoryRepo } from '../../../../api/lib/repo/memory'
import { verifyPinHash } from '../../../../api/lib/pin'
import { devPinFor } from '../../../../api/lib/dev-pins'
import { buildSeedDocs, runSeed } from '../../../../scripts/seed'

function repo(): MemoryRepo {
  return new MemoryRepo({
    now: () => '2026-10-24T00:00:00.000Z',
    newId: () => 'generated',
  })
}

describe('P1 seed — documented values', () => {
  it('builds exactly the 12 documented documents, nothing guessed', () => {
    const { docs, pinWarning } = buildSeedDocs()
    expect(docs).toHaveLength(12)
    expect(pinWarning).toContain('عيّن أرقام سرية')
    expect(docs.map((d) => `${d.collection}/${d.id}`).sort()).toEqual(
      [
        'cycles/4',
        'greenhouses/1',
        'petty_cash/1',
        'settings/allocation',
        'settings/app',
        'settings/approval_limits',
        'settings/thresholds',
        'users/1',
        'users/2',
        'users/3',
        'users/4',
        'varieties/1',
      ].sort(),
    )

    const byId = new Map(docs.map((d) => [`${d.collection}/${d.id}`, d.data]))
    const doc = (id: string): Record<string, unknown> | undefined => byId.get(id)
    // `toEqual`, not `toMatchObject`: the claim in the test name is "nothing guessed", and a
    // partial match cannot see an invented extra field. Every shape below is checked against its
    // `src/lib/data/schema` interface, and the settings values against `PLAN-backend.md:195-198`.
    expect(doc('greenhouses/1')).toEqual({
      code: 'GH01',
      name: 'صوبة 1',
      total_area_cm2: null,
      shelf_area_cm2: null,
      shelf_count: null,
      capacity_qty: null,
      capacity_unit: null,
      rent_amount_piastres: null,
      rent_period: null,
      is_owned: true,
      insulation_efficiency_bp: null,
      status_override: null,
    })
    expect(doc('cycles/4')).toEqual({
      batch_id: null,
      cycle_number: 'هبل',
      variety_id: '1',
      greenhouse_id: '1',
      start_date: '2026-07-18',
      setup_mode: 'migrated',
      current_phase: 'harvesting',
      phase_start_date: '2026-07-18',
      active_flush: 1,
      compost_supplier_id: null,
      compost_qty_g: null,
      compost_dry_weight_g: null,
      compost_type: null,
      lot_number: null,
      spawn_qty_g: null,
      casing_qty_g: null,
      initial_investment_piastres: 45400,
      status: 'active',
      closed_at: null,
      closed_by: null,
      close_note: null,
      amended_after_close: false,
    })
    expect(doc('petty_cash/1')).toEqual({
      name: 'الخزنة الرئيسية',
      opening_balance_piastres: 0,
      opened_at: '2026-07-18',
      is_active: true,
    })
    expect(doc('varieties/1')).toEqual({
      name: 'هبل',
      code: null,
      phase_template: [
        { phase: 'incubation', min_days: 12, max_days: 14, default_days: 13 },
        { phase: 'casing', min_days: 7, max_days: 9, default_days: 8 },
        { phase: 'pinning', min_days: 3, max_days: 5, default_days: 4 },
        { phase: 'harvesting', min_days: 3, max_days: 5, default_days: 4 },
        { phase: 'rest', min_days: 3, max_days: 7, default_days: 5 },
        { phase: 'steam_out', min_days: 1, max_days: 2, default_days: 2 },
      ],
      casing_g_per_m2: null,
      expected_be_bp: null,
      notes: null,
    })
    expect(doc('settings/app')).toEqual({
      currency: 'EGP',
      timezone: 'Africa/Cairo',
      credit_enforcement: true,
      production_edit_window_hours: 24,
      write_mode: 'api',
      schema_version: 1,
    })
    expect(doc('settings/approval_limits')).toEqual({
      owner: null,
      supervisor: 200000,
      harvesting_lead: 50000,
      storekeeper: 200000,
      accountant: 1000000,
    })
    expect(doc('settings/allocation')).toEqual({
      overhead_basis: 'area_days',
      labour_basis: 'chamber_days',
      depreciation_basis: 'chamber_days',
    })
    // Only the phases the PRD documents a number for are seeded; every undocumented metric is null
    // rather than a guess (§6.5).
    expect(doc('settings/thresholds')).toEqual({
      incubation: {
        air_temp_min_milli: 24000,
        air_temp_max_milli: 25000,
        humidity_min_milli: 95000,
        humidity_max_milli: 95000,
        co2_max_milli: null,
      },
      pinning: {
        air_temp_min_milli: 16000,
        air_temp_max_milli: 18000,
        humidity_min_milli: null,
        humidity_max_milli: null,
        co2_max_milli: null,
      },
    })
    // Without the flag, no PIN hash is written for any of the four users — not just the first.
    for (const id of ['1', '2', '3', '4']) {
      expect(doc(`users/${id}`)?.['pin_hash']).toBeNull()
    }
    expect(doc('users/1')).toEqual({
      name: 'الإدارة العامة (مؤمن)',
      role: 'owner',
      pin_hash: null,
      is_active: true,
      last_login_at: null,
      failed_attempts: 0,
      locked_until: null,
      color: '8B5CF6',
    })
    expect(doc('users/3')).toEqual({
      name: 'المشرف المناوب',
      role: 'supervisor',
      pin_hash: null,
      is_active: true,
      last_login_at: null,
      failed_attempts: 0,
      locked_until: null,
      color: '059669',
    })
  })

  it('hashes the documented PINs only when --with-documented-pins is requested', () => {
    const { docs } = buildSeedDocs({ withDevPins: true })
    const user1 = docs.find((d) => d.collection === 'users' && d.id === '1')
    const hash = user1?.data['pin_hash']
    expect(typeof hash).toBe('string')
    expect(verifyPinHash(devPinFor('1'), hash as string)).toBe(true)
    expect(verifyPinHash('0000', hash as string)).toBe(false)
  })

  it('seeds the §8.2 phase template', () => {
    const { docs } = buildSeedDocs()
    const variety = docs.find((d) => d.collection === 'varieties' && d.id === '1')
    expect(variety?.data['phase_template']).toEqual([
      { phase: 'incubation', min_days: 12, max_days: 14, default_days: 13 },
      { phase: 'casing', min_days: 7, max_days: 9, default_days: 8 },
      { phase: 'pinning', min_days: 3, max_days: 5, default_days: 4 },
      { phase: 'harvesting', min_days: 3, max_days: 5, default_days: 4 },
      { phase: 'rest', min_days: 3, max_days: 7, default_days: 5 },
      { phase: 'steam_out', min_days: 1, max_days: 2, default_days: 2 },
    ])
  })
})

describe('P1 seed — idempotent', () => {
  it('writes 12 documents once, then writes nothing and leaves rev alone', async () => {
    const memory = repo()
    const first = await runSeed(memory, { withDevPins: true })
    expect(first.written).toBe(12)
    expect(first.unchanged).toBe(0)
    expect(first.counters).toBe('written')

    const before = await memory.get('users', '1')
    const second = await runSeed(memory, { withDevPins: true })
    expect(second.written).toBe(0)
    expect(second.unchanged).toBe(12)
    expect(second.counters).toBe('unchanged')
    expect((await memory.get('users', '1'))?.rev).toBe(before?.rev)

    expect((await memory.get('meta', 'counters'))?.['counters']).toEqual({
      users: 4,
      cycles: 5,
      greenhouses: 2,
    })
  })

  it('writes only the document whose content drifted', async () => {
    const memory = repo()
    await runSeed(memory, { withDevPins: true })
    const greenhouse = await memory.get('greenhouses', '1')
    await memory.update('greenhouses', '1', { name: 'تغيير' }, greenhouse?.rev as number, 'test')
    const result = await runSeed(memory, { withDevPins: true })
    expect(result.written).toBe(1)
    expect(result.unchanged).toBe(11)
    expect((await memory.get('greenhouses', '1'))?.name).toBe('صوبة 1')
  })
})
