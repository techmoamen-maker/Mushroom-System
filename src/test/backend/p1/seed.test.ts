import { describe, expect, it } from 'vitest'
import { MemoryRepo } from '../../../../api/lib/repo/memory'
import { verifyPinHash } from '../../../../api/lib/pin'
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
    expect(byId.get('greenhouses/1')).toMatchObject({
      code: 'GH01',
      name: 'صوبة 1',
      total_area_cm2: null,
      rent_amount_piastres: null,
      capacity_qty: null,
      is_owned: true,
    })
    expect(byId.get('cycles/4')).toMatchObject({
      cycle_number: 'هبل',
      greenhouse_id: '1',
      start_date: '2026-07-18',
      initial_investment_piastres: 45400,
      status: 'active',
    })
    expect(byId.get('petty_cash/1')).toMatchObject({
      opening_balance_piastres: 0,
      opened_at: '2026-07-18',
    })
    expect(byId.get('settings/app')).toMatchObject({ currency: 'EGP', write_mode: 'api' })
    expect(byId.get('settings/approval_limits')).toMatchObject({
      owner: null,
      supervisor: 200000,
      harvesting_lead: 50000,
    })
    expect(byId.get('users/1')).toMatchObject({ role: 'owner', pin_hash: null, is_active: true })
  })

  it('hashes the documented PINs only when --with-documented-pins is requested', () => {
    const { docs } = buildSeedDocs({ withDocumentedPins: true })
    const user1 = docs.find((d) => d.collection === 'users' && d.id === '1')
    const hash = user1?.data['pin_hash']
    expect(typeof hash).toBe('string')
    expect(verifyPinHash('[PIN_USER_1_redacted]', hash as string)).toBe(true)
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
    const first = await runSeed(memory, { withDocumentedPins: true })
    expect(first.written).toBe(12)
    expect(first.unchanged).toBe(0)
    expect(first.counters).toBe('written')

    const before = await memory.get('users', '1')
    const second = await runSeed(memory, { withDocumentedPins: true })
    expect(second.written).toBe(0)
    expect(second.unchanged).toBe(12)
    expect(second.counters).toBe('unchanged')
    expect((await memory.get('users', '1'))?.rev).toBe(before?.rev)

    expect(await memory.get('meta', 'counters')).toMatchObject({
      counters: { users: 4, cycles: 5, greenhouses: 2 },
    })
  })

  it('writes only the document whose content drifted', async () => {
    const memory = repo()
    await runSeed(memory, { withDocumentedPins: true })
    const greenhouse = await memory.get('greenhouses', '1')
    await memory.update('greenhouses', '1', { name: 'تغيير' }, greenhouse?.rev as number, 'test')
    const result = await runSeed(memory, { withDocumentedPins: true })
    expect(result.written).toBe(1)
    expect(result.unchanged).toBe(11)
    expect((await memory.get('greenhouses', '1'))?.name).toBe('صوبة 1')
  })
})
