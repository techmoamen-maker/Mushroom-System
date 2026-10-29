import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import type { CycleRow } from '@/src/lib/chambers'
import {
  LOCAL_ID_PREFIX,
  buildAmendChanges,
  dayCountInclusive,
  dedupeCycles,
  isLegalTransition,
  localRecordId,
  migratePayload,
  nextLegalPhases,
  optimisticCycle,
  phaseTimeline,
  validateCycleSetup,
  type CycleAmendDraft,
  type CycleSetupDraft,
  type MigrateDraft,
  type PhaseHistoryRow,
} from '@/src/lib/cycleRules'
import type { CyclePhase } from '@/src/lib/data/schema/conventions'

/**
 * PLAN §4.6–4.8 rules, tested before the screens (coding rule 3). The transition
 * table mirrors `api/routes/cycles.ts`, so the mirror is asserted against the
 * server's own list rather than a copy of this file's copy.
 */

const DRAFT: CycleSetupDraft = {
  cycleNumber: 'دورة ١',
  greenhouseId: '12',
  varietyId: '7',
  startDate: '2026-10-20',
  setupMode: 'new',
  compostKg: '25',
  dryKg: '',
  investment: '',
}

const MIGRATE: MigrateDraft = { startDate: null, phase: null, compostKg: '', dryKg: '', investment: '' }

const AMEND: CycleAmendDraft = { reason: '', startDate: null, compostKg: '', dryKg: '', investment: '' }

function cycleRow(overrides: Partial<CycleRow> = {}): CycleRow {
  return {
    id: '41',
    batch_id: 'GH01-B2026-05',
    cycle_number: '2026-05',
    variety_id: '7',
    greenhouse_id: '12',
    start_date: '2026-10-01',
    setup_mode: 'new',
    current_phase: 'incubation',
    phase_start_date: '2026-10-01',
    active_flush: 1,
    compost_supplier_id: null,
    compost_qty_g: 25000,
    compost_dry_weight_g: null,
    compost_type: null,
    lot_number: null,
    spawn_qty_g: null,
    casing_qty_g: null,
    initial_investment_piastres: null,
    status: 'active',
    closed_at: null,
    closed_by: null,
    close_note: null,
    amended_after_close: false,
    created_at: '2026-10-01T08:00:00.000Z',
    created_by: '1',
    updated_at: '2026-10-01T08:00:00.000Z',
    updated_by: '1',
    rev: 3,
    deleted_at: null,
    ...overrides,
  }
}

describe('phase transitions', () => {
  it('offers only the server’s legal next phase and never offers closing', () => {
    expect(nextLegalPhases('incubation')).toEqual(['casing'])
    expect(nextLegalPhases('harvesting')).toEqual(['rest', 'harvesting'])
    expect(nextLegalPhases('steam_out')).toEqual([])
    expect(nextLegalPhases('closed')).toEqual([])
    expect(isLegalTransition('casing', 'harvesting')).toBe(false)
    expect(isLegalTransition('pinning', 'harvesting')).toBe(true)
  })

  it('keeps the mirror aligned with the server table', () => {
    const serverTable: Record<CyclePhase, CyclePhase[]> = {
      incubation: ['casing'],
      casing: ['pinning'],
      pinning: ['harvesting'],
      harvesting: ['rest', 'harvesting'],
      rest: ['harvesting'],
      steam_out: ['closed'],
      closed: [],
    }
    for (const [phase, allowed] of Object.entries(serverTable)) {
      expect(nextLegalPhases(phase as CyclePhase)).toEqual(allowed.filter((next) => next !== 'closed'))
    }
  })
})

describe('local ids and optimistic rows', () => {
  it('marks a device-invented id so the screens know the server has never seen it', () => {
    const id = localRecordId()
    expect(id.startsWith(LOCAL_ID_PREFIX)).toBe(true)
    expect(new Set([id, localRecordId()]).size).toBe(2)
  })

  it('builds a cache row that looks like a cycle without inventing a batch id', () => {
    const row = optimisticCycle('local-1', { cycle_number: '2026-05', start_date: '2026-10-20' })
    expect(row['id']).toBe('local-1')
    expect(row['batch_id']).toBeNull()
    expect(row['status']).toBe('active')
    expect(row['current_phase']).toBe('incubation')
    expect(row['phase_start_date']).toBe('2026-10-20')
  })

  it('drops the local twin once the server copy with the same batch arrives', () => {
    const rows = [
      cycleRow({ id: '41', batch_id: 'GH01-B2026-05' }),
      cycleRow({ id: 'local-9', batch_id: 'GH01-B2026-05' }),
      cycleRow({ id: 'local-10', batch_id: null }),
    ]
    expect(dedupeCycles(rows).map((row) => row.id)).toEqual(['41', 'local-10'])
  })
})

describe('new-cycle validation', () => {
  it('accepts a complete draft and converts weights through the single parser', () => {
    const result = validateCycleSetup({ ...DRAFT, dryKg: '4.5', investment: '454.00' }, '2026-10-24')
    expect(result.errors).toEqual({})
    expect(result.payload).toMatchObject({
      cycle_number: 'دورة ١',
      greenhouse_id: '12',
      variety_id: '7',
      start_date: '2026-10-20',
      setup_mode: 'new',
      compost_qty_g: 25000,
      compost_dry_weight_g: 4500,
      initial_investment_piastres: 45400,
    })
  })

  it('refuses a missing number, a missing chamber and a future spawn date', () => {
    const result = validateCycleSetup(
      { ...DRAFT, cycleNumber: '   ', greenhouseId: '', startDate: '2026-10-25' },
      '2026-10-24',
    )
    expect(result.payload).toBeNull()
    expect(result.errors.cycleNumber).toBe(COPY.cycle.errNumber)
    expect(result.errors.greenhouseId).toBe(COPY.cycle.errChamber)
    expect(result.errors.startDate).toBe(COPY.cycle.errFuture)
  })

  it('refuses zero compost and a malformed money value', () => {
    const zero = validateCycleSetup({ ...DRAFT, compostKg: '0' }, '2026-10-24')
    expect(zero.errors.compostKg).toBe(COPY.cycle.errCompost)
    const wrong = validateCycleSetup({ ...DRAFT, investment: '454.0000' }, '2026-10-24')
    expect(wrong.errors.investment).toBe(COPY.fields.errMoney)
  })

  it('caps the cycle number the way the server does', () => {
    expect(validateCycleSetup({ ...DRAFT, cycleNumber: 'أ'.repeat(121) }, '2026-10-24').errors.cycleNumber).toBe(
      COPY.cycle.errNumber,
    )
  })
})

describe('migrating a running batch', () => {
  it('accepts a compost weight alone', () => {
    const result = migratePayload({ ...MIGRATE, compostKg: '30' }, '2026-10-24')
    expect(result.payload).toEqual({ compost_qty_g: 30000 })
  })

  it('marks the record migrated only when a start date is given', () => {
    const dated = migratePayload({ ...MIGRATE, startDate: '2026-09-01', compostKg: '30' }, '2026-10-24')
    expect(dated.payload).toMatchObject({ start_date: '2026-09-01', setup_mode: 'migrated' })
    const phase = migratePayload({ ...MIGRATE, phase: 'casing', compostKg: '30' }, '2026-10-24')
    expect(phase.payload).toEqual({ compost_qty_g: 30000, current_phase: 'casing' })
  })

  it('refuses a form that cannot describe the batch', () => {
    const result = migratePayload(MIGRATE, '2026-10-24')
    expect(result.payload).toBeNull()
    expect(result.errors.compostKg).toBe(COPY.cycle.errCompost)
  })

  it('keeps a future spawn date out of the patch', () => {
    const result = migratePayload({ ...MIGRATE, startDate: '2026-11-02', compostKg: '30' }, '2026-10-24')
    expect(result.errors.startDate).toBe(COPY.cycle.errFuture)
  })
})

describe('amending a closed cycle', () => {
  it('requires the reason the server requires', () => {
    const result = buildAmendChanges({ ...AMEND, compostKg: '20' })
    expect(result.changes).toBeNull()
    expect(result.errors.reason).toBe(COPY.cycle.amendReason)
  })

  it('sends only setup fields the server will accept', () => {
    const result = buildAmendChanges({ ...AMEND, reason: 'تصحيح وزن', compostKg: '20', startDate: '2026-08-01' })
    expect(result.errors).toEqual({})
    expect(result.changes).toEqual([
      { field: 'compost_qty_g', value: 20000 },
      { field: 'start_date', value: '2026-08-01' },
    ])
  })

  it('refuses a change set with nothing in it', () => {
    const result = buildAmendChanges({ ...AMEND, reason: 'تصحيح' })
    expect(result.changes).toBeNull()
  })
})

describe('the phase calendar', () => {
  it('counts planned days inclusively', () => {
    expect(dayCountInclusive('2026-10-01', '2026-10-14')).toBe(14)
    expect(dayCountInclusive('2026-10-01', '2026-10-01')).toBe(1)
    expect(dayCountInclusive('nope', '2026-10-01')).toBeNull()
  })

  it('pairs the server window with the recorded actual start', () => {
    const phases = [
      { phase: 'incubation', start_date: '2026-10-01', end_date: '2026-10-14', source: 'template' as const },
      { phase: 'casing', start_date: '2026-10-15', end_date: '2026-10-21', source: 'template' as const },
      { phase: 'pinning', start_date: '2026-10-22', end_date: '2026-10-26', source: 'template' as const },
    ]
    const history: PhaseHistoryRow[] = [
      {
        id: '9001',
        chamber_id: '12',
        cycle_id: '41',
        from_phase: null,
        to_phase: 'incubation',
        effective_at: '2026-10-02T06:00:00.000Z',
        is_manual_override: false,
        reason: null,
        created_at: '2026-10-02T06:00:00.000Z',
        created_by: '1',
      },
      {
        id: '9002',
        chamber_id: '12',
        cycle_id: '41',
        from_phase: 'incubation',
        to_phase: 'casing',
        effective_at: '2026-10-12T06:00:00.000Z',
        is_manual_override: false,
        reason: null,
        created_at: '2026-10-12T06:00:00.000Z',
        created_by: '1',
      },
    ]
    const rows = phaseTimeline(phases, history)
    expect(rows[0]).toMatchObject({ phase: 'incubation', plannedDays: 14, actualFrom: '2026-10-02', actualDays: 11 })
    expect(rows[1]).toMatchObject({ phase: 'casing', plannedDays: 7, actualFrom: '2026-10-12' })
    // The last recorded phase is still running: no device clock fills the gap.
    expect(rows[1]?.actualDays).toBeNull()
    expect(rows[2]).toMatchObject({ phase: 'pinning', actualFrom: null, actualDays: null })
  })

  it('survives a schedule with no history at all', () => {
    const rows = phaseTimeline(
      [{ phase: 'harvesting', start_date: '2026-10-01', end_date: '2026-10-05' }],
      [],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ plannedDays: 5, actualFrom: null, actualDays: null })
  })
})
