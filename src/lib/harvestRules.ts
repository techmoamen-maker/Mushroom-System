import { parseNumberField } from '@/src/components/primitives/NumberField'
import { COPY } from '@/src/lib/i18n'
import { LOCAL_ID_PREFIX } from '@/src/lib/cycleRules'
import type { Grade } from '@/src/lib/data/schema/conventions'
import type { ProductionDoc, WasteCategory, WasteLogDoc } from '@/src/lib/data/schema/group-cycles'

/**
 * The harvest row model (PLAN §4.9, PRD §11), kept out of the screen so the rules the
 * server also enforces (`api/lib/resources.ts:398-436`) are provable on their own.
 *
 * Both weights are the farmer's own readings and both are required: `net_weight_g` is
 * what BE and the P&L are computed from, so filling it in from the gross would be the
 * exact confusion PRD R13 warns about. Waste is a second document — `waste_logs` — not
 * a field on the production row, because that is how the server models it.
 */

export type ProductionRow = ProductionDoc & { id: string }
export type WasteRow = WasteLogDoc & { id: string }

/** PRD §17 + `flush_no: int(1, 3)`. */
export const HARVEST_FLUSH_MAX = 3
/** PLAN §4.9 per-row cap; the server puts no ceiling on `gross_weight_g`. */
export const HARVEST_MAX_KG = 2000
/** `api/routes/production.ts:14` — `MAX_BULK_ROWS`. */
export const HARVEST_MAX_ROWS = 50

const MAX_ROW_GRAMS = HARVEST_MAX_KG * 1000

export interface HarvestRowDraft {
  grade: Grade
  flushNo: number
  grossKg: string
  netKg: string
  workerId: string
  wasteOn: boolean
  wasteKg: string
  wasteCategory: WasteCategory | ''
}

export type HarvestRowErrors = Partial<
  Record<'grossKg' | 'netKg' | 'workerId' | 'wasteKg' | 'wasteCategory', string>
>

export interface HarvestSheetErrors {
  cycleId?: string
  rows?: string
}

export function emptyHarvestRow(flushNo = 1): HarvestRowDraft {
  return {
    grade: 'A',
    flushNo: Math.min(HARVEST_FLUSH_MAX, Math.max(1, Math.trunc(flushNo))),
    grossKg: '',
    netKg: '',
    workerId: '',
    wasteOn: false,
    wasteKg: '',
    wasteCategory: '',
  }
}

export interface RowResult {
  errors: HarvestRowErrors
  payload: Record<string, unknown> | null
  wasteGrams: number | null
}

function grams(text: string): number | null {
  return parseNumberField('weight', text)
}

/** One row, one `production` create body plus its optional `waste_logs` size. */
export function validateHarvestRow(draft: HarvestRowDraft, harvestDate: string): RowResult {
  const errors: HarvestRowErrors = {}

  const gross = grams(draft.grossKg)
  if (gross === null || gross <= 0) {
    errors.grossKg = COPY.harvest.errWeight
  } else if (gross > MAX_ROW_GRAMS) {
    errors.grossKg = COPY.harvest.errMax
  }

  const net = grams(draft.netKg)
  if (net === null) {
    errors.netKg = draft.netKg.trim() === '' ? COPY.harvest.errNet : COPY.harvest.errWeight
  } else if (gross !== null && net > gross) {
    errors.netKg = COPY.harvest.errNetAbove
  }

  if (draft.workerId === '') {
    errors.workerId = COPY.harvest.errWorker
  }

  let wasteGrams: number | null = null
  if (draft.wasteOn) {
    const waste = grams(draft.wasteKg)
    if (waste === null || waste <= 0) {
      errors.wasteKg = COPY.harvest.errWeight
    } else {
      wasteGrams = waste
    }
    if (draft.wasteCategory === '') {
      errors.wasteCategory = COPY.harvest.errWasteReason
    }
  }

  const clean = Object.keys(errors).length === 0
  return {
    errors,
    wasteGrams: clean ? wasteGrams : null,
    payload: clean
      ? {
          grade: draft.grade,
          flush_no: draft.flushNo,
          harvest_date: harvestDate,
          gross_weight_g: gross,
          net_weight_g: net,
          worker_id: draft.workerId,
          qty_unit: 'kg',
        }
      : null,
  }
}

export interface HarvestContext {
  cycleId: string
  chamberId: string
  harvestDate: string
  /** `waste_logs.occurred_at` is a required `iso` field the server will not stamp (Backend ask). */
  nowIso: () => string
}

export interface HarvestBuild {
  ok: boolean
  errors: HarvestSheetErrors
  /** Defined only for the rows that failed, so «الصف 2» points at the right one. */
  rowErrors: Array<HarvestRowErrors | undefined>
  rows: Array<Record<string, unknown>>
  waste: Array<Record<string, unknown>>
}

/**
 * All-or-nothing: a sheet with one bad row sends nothing. Half a harvest log is worse
 * than a refused one, because the farmer would have to work out which rows landed.
 */
export function buildHarvestPayloads(
  drafts: readonly HarvestRowDraft[],
  context: HarvestContext,
): HarvestBuild {
  const errors: HarvestSheetErrors = {}
  if (context.cycleId === '') {
    errors.cycleId = COPY.harvest.pickCycle
  }
  if (drafts.length === 0) {
    errors.rows = COPY.harvest.needOneRow
  } else if (drafts.length > HARVEST_MAX_ROWS) {
    errors.rows = COPY.harvest.tooManyRows
  }

  const rowErrors: Array<HarvestRowErrors | undefined> = []
  const rows: Array<Record<string, unknown>> = []
  const waste: Array<Record<string, unknown>> = []
  for (const draft of drafts) {
    const result = validateHarvestRow(draft, context.harvestDate)
    rowErrors.push(Object.keys(result.errors).length === 0 ? undefined : result.errors)
    if (result.payload !== null) {
      rows.push({ ...result.payload, cycle_id: context.cycleId })
    }
    if (result.wasteGrams !== null) {
      waste.push({
        cycle_id: context.cycleId,
        chamber_id: context.chamberId,
        category: draft.wasteCategory,
        qty_g: result.wasteGrams,
        occurred_at: context.nowIso(),
        source: 'harvest',
      })
    }
  }

  const anyRowError = rowErrors.some((entry) => entry !== undefined)
  const sheetClean = Object.keys(errors).length === 0
  if (anyRowError || !sheetClean) {
    return { ok: false, errors, rowErrors, rows: [], waste: [] }
  }
  return { ok: true, errors, rowErrors, rows, waste }
}

/**
 * The same twin `flushOutbox` leaves behind for cycles (see `dedupeCycles`): the outbox
 * keeps the local `doc_id` while the server mints its own, so the delta pull stores the
 * weigh-in twice. A production row has no natural key, so the seven fields the server
 * requires are the key.
 */
export function dedupeProduction(rows: readonly ProductionRow[]): ProductionRow[] {
  const serverKeys = new Set<string>()
  for (const row of rows) {
    if (!row.id.startsWith(LOCAL_ID_PREFIX)) {
      serverKeys.add(productionKey(row))
    }
  }
  return rows.filter((row) => {
    if (!row.id.startsWith(LOCAL_ID_PREFIX)) {
      return true
    }
    return !serverKeys.has(productionKey(row))
  })
}

function productionKey(row: ProductionRow): string {
  return [
    row.cycle_id,
    row.grade,
    row.flush_no,
    row.harvest_date,
    row.gross_weight_g,
    row.net_weight_g,
    row.worker_id,
  ].join('|')
}

function wasteKey(row: WasteRow): string {
  return [row.chamber_id, row.cycle_id ?? '', row.category, row.qty_g, row.occurred_at, row.source].join('|')
}

export function dedupeWaste(rows: readonly WasteRow[]): WasteRow[] {
  const serverKeys = new Set<string>()
  for (const row of rows) {
    if (!row.id.startsWith(LOCAL_ID_PREFIX)) {
      serverKeys.add(wasteKey(row))
    }
  }
  return rows.filter((row) => {
    if (!row.id.startsWith(LOCAL_ID_PREFIX)) {
      return true
    }
    return !serverKeys.has(wasteKey(row))
  })
}

export type HarvestLogEntry =
  | {
      kind: 'harvest'
      id: string
      sortKey: string
      date: string
      grade: Grade
      flushNo: number
      grossG: number
      netG: number
      workerId: string
      cycleId: string
    }
  | {
      kind: 'waste'
      id: string
      sortKey: string
      date: string
      category: WasteCategory
      qtyG: number
      chamberId: string
      cycleId: string | null
    }

/**
 * One feed of weigh-ins and waste for `/harvest/history` (PLAN §4.10). The two
 * collections are interleaved by their own timestamps — a display order, never a sum.
 */
export function harvestLogEntries(
  production: readonly ProductionRow[],
  wasteLogs: readonly WasteRow[],
): HarvestLogEntry[] {
  const entries: HarvestLogEntry[] = [
    ...dedupeProduction(production).map((row) => ({
      kind: 'harvest' as const,
      id: row.id,
      sortKey: `${row.harvest_date}T00:00:00.000Z`,
      date: row.harvest_date,
      grade: row.grade,
      flushNo: row.flush_no,
      grossG: row.gross_weight_g,
      netG: row.net_weight_g,
      workerId: row.worker_id,
      cycleId: row.cycle_id,
    })),
    ...dedupeWaste(wasteLogs).map((row) => ({
      kind: 'waste' as const,
      id: row.id,
      sortKey: row.occurred_at,
      date: row.occurred_at,
      category: row.category,
      qtyG: row.qty_g,
      chamberId: row.chamber_id,
      cycleId: row.cycle_id,
    })),
  ]
  return entries.sort((left, right) => (left.sortKey < right.sortKey ? 1 : left.sortKey > right.sortKey ? -1 : 0))
}
