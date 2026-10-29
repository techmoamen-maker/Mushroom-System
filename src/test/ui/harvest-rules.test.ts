import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import {
  HARVEST_FLUSH_MAX,
  HARVEST_MAX_KG,
  HARVEST_MAX_ROWS,
  buildHarvestPayloads,
  dedupeProduction,
  emptyHarvestRow,
  harvestLogEntries,
  validateHarvestRow,
  type HarvestRowDraft,
} from '@/src/lib/harvestRules'
import type { ProductionRow, WasteRow } from '@/src/lib/harvestRules'
import { LOCAL_ID_PREFIX } from '@/src/lib/cycleRules'

/**
 * PLAN §4.9 — the harvest row model is pure logic, so the rules that the server also
 * enforces (`api/lib/resources.ts:398-436`) are proven here before any screen can
 * hide them. Weights go out in grams (`gross_weight_g`/`net_weight_g`), so the
 * kg→g step is the one place it happens (FE-6).
 */

const HARVEST_DATE = '2026-10-27'
const NOW_ISO = '2026-10-27T09:30:00.000Z'

const CONTEXT = {
  cycleId: '41',
  chamberId: '12',
  harvestDate: HARVEST_DATE,
  nowIso: () => NOW_ISO,
}

function row(overrides: Partial<HarvestRowDraft> = {}): HarvestRowDraft {
  return { ...emptyHarvestRow(), grossKg: '12.5', netKg: '11.25', workerId: '7', ...overrides }
}

function productionRow(overrides: Partial<ProductionRow> = {}): ProductionRow {
  return {
    id: '500',
    cycle_id: '41',
    grade: 'A',
    flush_no: 1,
    harvest_date: HARVEST_DATE,
    gross_weight_g: 12_500,
    net_weight_g: 11_250,
    worker_id: '7',
    qty_unit: 'kg',
    note: null,
    created_at: '2026-10-27T09:31:00.000Z',
    created_by: '1',
    updated_at: '2026-10-27T09:31:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

function wasteRow(overrides: Partial<WasteRow> = {}): WasteRow {
  return {
    id: '600',
    cycle_id: '41',
    chamber_id: '12',
    category: 'disease',
    qty_g: 400,
    occurred_at: NOW_ISO,
    source: 'harvest',
    note: null,
    created_at: '2026-10-27T09:31:00.000Z',
    created_by: '1',
    updated_at: '2026-10-27T09:31:00.000Z',
    updated_by: '1',
    rev: 1,
    deleted_at: null,
    ...overrides,
  }
}

describe('harvest row defaults (PLAN §4.9, PRD §17)', () => {
  it('starts a row on grade A, flush 1, and no waste', () => {
    const fresh = emptyHarvestRow()
    expect(fresh.grade).toBe('A')
    expect(fresh.flushNo).toBe(1)
    expect(fresh.wasteOn).toBe(false)
    expect(fresh.grossKg).toBe('')
  })

  it('keeps the flush inside the range the server accepts', () => {
    expect(HARVEST_FLUSH_MAX).toBe(3)
    expect(emptyHarvestRow().flushNo).toBeLessThanOrEqual(HARVEST_FLUSH_MAX)
  })
})

describe('validateHarvestRow', () => {
  it('turns kg text into the gram integers `POST /production` wants', () => {
    const result = validateHarvestRow(row(), HARVEST_DATE)
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      grade: 'A',
      flush_no: 1,
      harvest_date: HARVEST_DATE,
      gross_weight_g: 12_500,
      net_weight_g: 11_250,
      worker_id: '7',
      qty_unit: 'kg',
    })
  })

  it('lets the sheet attach the cycle, so the row itself never guesses one', () => {
    const built = buildHarvestPayloads([row()], CONTEXT)
    expect(built.rows[0]).toMatchObject({ cycle_id: '41' })
  })

  it('refuses a weight that is not a number or is zero', () => {
    expect(validateHarvestRow(row({ grossKg: 'x' }), HARVEST_DATE).errors.grossKg).toBe(COPY.harvest.errWeight)
    expect(validateHarvestRow(row({ grossKg: '0' }), HARVEST_DATE).errors.grossKg).toBe(COPY.harvest.errWeight)
    expect(validateHarvestRow(row({ grossKg: '' }), HARVEST_DATE).payload).toBeNull()
  })

  it('refuses more than the per-row cap the plan sets', () => {
    expect(HARVEST_MAX_KG).toBe(2000)
    const tooBig = validateHarvestRow(row({ grossKg: `${HARVEST_MAX_KG + 1}` }), HARVEST_DATE)
    expect(tooBig.payload).toBeNull()
    expect(tooBig.errors.grossKg).toContain(String(HARVEST_MAX_KG))
  })

  it('refuses a net above the gross — the server cross-check (resources.ts:431)', () => {
    const result = validateHarvestRow(row({ netKg: '13' }), HARVEST_DATE)
    expect(result.errors.netKg).toBe(COPY.harvest.errNetAbove)
    expect(result.payload).toBeNull()
  })

  it('asks for the net instead of inventing it from the gross (PRD R13)', () => {
    const result = validateHarvestRow(row({ netKg: '' }), HARVEST_DATE)
    expect(result.errors.netKg).toBe(COPY.harvest.errNet)
    expect(result.payload).toBeNull()
  })

  it('requires a worker, because the row is what pays them (PRD §11.3)', () => {
    expect(validateHarvestRow(row({ workerId: '' }), HARVEST_DATE).errors.workerId).toBe(COPY.harvest.errWorker)
  })
})

describe('waste part of a row', () => {
  it('needs a quantity and a reason once the toggle is on', () => {
    const result = buildHarvestPayloads([row({ wasteOn: true })], CONTEXT)
    expect(result.rowErrors[0]?.wasteKg).toBe(COPY.harvest.errWeight)
    expect(result.rowErrors[0]?.wasteCategory).toBe(COPY.harvest.errWasteReason)
    expect(result.waste).toHaveLength(0)
  })

  it('builds a `waste_logs` create the CRUD route accepts', () => {
    const result = buildHarvestPayloads(
      [row({ wasteOn: true, wasteKg: '0.4', wasteCategory: 'mold' })],
      CONTEXT,
    )
    expect(result.rows).toHaveLength(1)
    expect(result.waste).toEqual([
      {
        cycle_id: '41',
        chamber_id: '12',
        category: 'mold',
        qty_g: 400,
        occurred_at: NOW_ISO,
        source: 'harvest',
      },
    ])
  })

  it('drops the whole submission when one row is invalid, so nothing half-lands', () => {
    const result = buildHarvestPayloads([row(), row({ workerId: '' })], CONTEXT)
    expect(result.rows).toHaveLength(0)
    expect(result.waste).toHaveLength(0)
    expect(result.rowErrors[1]?.workerId).toBe(COPY.harvest.errWorker)
    expect(result.ok).toBe(false)
  })
})

describe('buildHarvestPayloads', () => {
  it('refuses an empty sheet and a sheet over the row cap', () => {
    expect(buildHarvestPayloads([], CONTEXT).ok).toBe(false)
    expect(buildHarvestPayloads([], CONTEXT).errors.rows).toBe(COPY.harvest.needOneRow)
    const many = Array.from({ length: HARVEST_MAX_ROWS + 1 }, () => row())
    expect(buildHarvestPayloads(many, CONTEXT).errors.rows).toBe(COPY.harvest.tooManyRows)
    expect(HARVEST_MAX_ROWS).toBe(50)
  })

  it('refuses before sending when no cycle was picked', () => {
    const result = buildHarvestPayloads([row()], { ...CONTEXT, cycleId: '' })
    expect(result.ok).toBe(false)
    expect(result.errors.cycleId).toBe(COPY.harvest.pickCycle)
  })

  it('keeps row order so «الصف 2» points at the right row', () => {
    const result = buildHarvestPayloads([row({ netKg: '99' }), row({ grossKg: '3', netKg: '2.5' })], CONTEXT)
    expect(result.rowErrors[0]?.netKg).toBe(COPY.harvest.errNetAbove)
    expect(result.rowErrors[1]).toBeUndefined()
  })
})

describe('dedupeProduction', () => {
  const localTwin = productionRow({ id: `${LOCAL_ID_PREFIX}abc`, rev: 0 })

  it('drops the local row once the server copy of the same weigh-in arrives', () => {
    const rows = dedupeProduction([localTwin, productionRow()])
    expect(rows.map((row2) => row2.id)).toEqual(['500'])
  })

  it('keeps the local row while it is still unsent', () => {
    expect(dedupeProduction([localTwin]).map((row2) => row2.id)).toEqual([localTwin.id])
  })

  it('keeps two identical weigh-ins that both came from the server', () => {
    const serverTwins = [productionRow(), productionRow({ id: '501' })]
    expect(dedupeProduction(serverTwins)).toHaveLength(2)
  })
})

describe('harvestLogEntries', () => {
  it('merges harvest and waste rows newest-first without totalling them', () => {
    const entries = harvestLogEntries(
      [productionRow()],
      [wasteRow({ occurred_at: '2026-10-28T09:00:00.000Z' })],
    )
    expect(entries.map((entry) => entry.kind)).toEqual(['waste', 'harvest'])
    expect(entries[0]?.id).toBe('600')
    expect(entries[1]?.id).toBe('500')
  })

  it('orders a day by time when the waste log carries a clock and the weigh-in does not', () => {
    const entries = harvestLogEntries(
      [productionRow({ harvest_date: '2026-10-26' }), productionRow({ id: '501', harvest_date: '2026-10-27' })],
      [wasteRow({ occurred_at: '2026-10-27T08:00:00.000Z' })],
    )
    expect(entries.map((entry) => entry.id)).toEqual(['600', '501', '500'])
  })

  it('carries the fields the history table shows', () => {
    const [harvest] = harvestLogEntries([productionRow()], [])
    const [waste] = harvestLogEntries([], [wasteRow()])
    expect(harvest).toMatchObject({ kind: 'harvest', grade: 'A', grossG: 12_500, netG: 11_250, workerId: '7' })
    expect(waste).toMatchObject({ kind: 'waste', category: 'disease', qtyG: 400, chamberId: '12' })
  })
})
