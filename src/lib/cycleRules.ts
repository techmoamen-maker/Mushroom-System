import { numberFieldError, parseNumberField } from '@/src/components/primitives/NumberField'
import { COPY } from '@/src/lib/i18n'
import { isoDateToday } from '@/src/lib/format'
import type { CycleRow } from '@/src/lib/chambers'
import type { CyclePhase } from '@/src/lib/data/schema/conventions'
import type { ChamberPhaseHistoryDoc } from '@/src/lib/data/schema/group-cycles'

/**
 * Cycle rules (PLAN §4.6–4.8), kept out of the screens so they are testable and
 * the screens stay thin. The transition table mirrors `ALLOWED_TRANSITIONS` in
 * `api/routes/cycles.ts`; the server is still the authority and its Arabic error
 * is what the user sees when a mirror is behind.
 */

/** Ids this device invents for optimistic creates. */
export const LOCAL_ID_PREFIX = 'local-'

export function localRecordId(): string {
  const cryptoApi = globalThis.crypto
  const suffix =
    cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function'
      ? cryptoApi.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${LOCAL_ID_PREFIX}${suffix}`
}

const ALLOWED_TRANSITIONS: Record<CyclePhase, readonly CyclePhase[]> = {
  incubation: ['casing'],
  casing: ['pinning'],
  pinning: ['harvesting'],
  harvesting: ['rest', 'harvesting'],
  rest: ['harvesting'],
  steam_out: ['closed'],
  closed: [],
}

/** `closed` belongs to `POST /cycles/:id/close`, so it is never offered as a phase step. */
export function nextLegalPhases(phase: CyclePhase): CyclePhase[] {
  return ALLOWED_TRANSITIONS[phase].filter((next) => next !== 'closed')
}

export function isLegalTransition(from: CyclePhase, to: CyclePhase): boolean {
  return nextLegalPhases(from).includes(to)
}

/**
 * `flushOutbox` keeps the client `doc_id` on a create while the server returns its
 * own generated id, so the next delta pull stores the same cycle twice. Both rows
 * carry the same `batch_id`, so the view drops the local twin once the server copy
 * has arrived. Re-keying the cache is a backend ask (see the F2 phase report).
 */
export function dedupeCycles(rows: readonly CycleRow[]): CycleRow[] {
  const serverBatches = new Set<string>()
  for (const row of rows) {
    if (!row.id.startsWith(LOCAL_ID_PREFIX) && row.batch_id !== null) {
      serverBatches.add(row.batch_id)
    }
  }
  return rows.filter((row) => {
    if (!row.id.startsWith(LOCAL_ID_PREFIX) || row.batch_id === null) {
      return true
    }
    return !serverBatches.has(row.batch_id)
  })
}

/**
 * `POST /cycles` accepts only the setup fields and rejects anything else (400), but
 * the optimistic cache row still has to look like a cycle: `status`, `current_phase`
 * and `batch_id` are the server's own create defaults (cycles.ts:129–169), copied
 * here so the new row appears in the active list before the network returns. The
 * server's document replaces all of it when the outbox row flushes.
 */
export function optimisticCycle(id: string, payload: Record<string, unknown>): Record<string, unknown> {
  const phase = typeof payload['current_phase'] === 'string' ? payload['current_phase'] : 'incubation'
  const startDate = typeof payload['start_date'] === 'string' ? payload['start_date'] : null
  return {
    ...payload,
    id,
    batch_id: null,
    status: 'active',
    current_phase: phase,
    phase_start_date: startDate,
    active_flush: 1,
    closed_at: null,
    closed_by: null,
    close_note: null,
    amended_after_close: false,
  }
}

export interface CycleSetupDraft {
  cycleNumber: string
  greenhouseId: string
  varietyId: string
  startDate: string | null
  setupMode: 'new' | 'migrated'
  compostKg: string
  dryKg: string
  investment: string
}

export type CycleSetupErrors = Partial<Record<keyof CycleSetupDraft, string>>

export interface SetupResult {
  errors: CycleSetupErrors
  payload: Record<string, unknown> | null
}

/** The three typed numbers, parsed through the single money/weight parser (FE-6). */
type WeightKey = 'compostKg' | 'dryKg' | 'investment'
type WeightDraft = Pick<CycleSetupDraft, WeightKey>

function parseWeights(draft: WeightDraft): { values: Record<string, number>; errors: Partial<Record<WeightKey, string>> } {
  const errors: Partial<Record<WeightKey, string>> = {}
  const values: Record<string, number> = {}
  const numeric: Array<{ key: WeightKey; text: string; field: string; positive: boolean }> = [
    { key: 'compostKg', text: draft.compostKg, field: 'compost_qty_g', positive: true },
    { key: 'dryKg', text: draft.dryKg, field: 'compost_dry_weight_g', positive: true },
    { key: 'investment', text: draft.investment, field: 'initial_investment_piastres', positive: false },
  ]
  for (const item of numeric) {
    if (item.text.trim() === '') {
      continue
    }
    const wrong = numberFieldError(item.key === 'investment' ? 'money' : 'weight', item.text)
    if (wrong !== null) {
      errors[item.key] = wrong
      continue
    }
    const value = parseNumberField(item.key === 'investment' ? 'money' : 'weight', item.text)
    if (value === null) {
      continue
    }
    if (item.positive && value <= 0) {
      errors[item.key] = COPY.cycle.errCompost
      continue
    }
    values[item.field] = value
  }
  return { values, errors }
}

/** `POST /cycles`: the five required setup fields, then the typed optional ones. */
export function validateCycleSetup(
  draft: CycleSetupDraft,
  today = isoDateToday(),
): SetupResult {
  const errors: CycleSetupErrors = {}
  if (draft.cycleNumber.trim() === '' || draft.cycleNumber.trim().length > 120) {
    errors.cycleNumber = COPY.cycle.errNumber
  }
  if (draft.greenhouseId === '') {
    errors.greenhouseId = COPY.cycle.errChamber
  }
  if (draft.varietyId === '') {
    errors.varietyId = COPY.cycle.errVariety
  }
  if (draft.startDate === null) {
    errors.startDate = COPY.cycle.errDate
  } else if (draft.startDate > today) {
    errors.startDate = COPY.cycle.errFuture
  }
  const weights = parseWeights(draft)
  Object.assign(errors, weights.errors)
  if (weights.errors.compostKg === undefined && weights.values['compost_qty_g'] === undefined) {
    errors.compostKg = COPY.cycle.errCompost
  }
  if (Object.keys(errors).length > 0) {
    return { errors, payload: null }
  }
  return {
    errors,
    payload: {
      cycle_number: draft.cycleNumber.trim(),
      variety_id: draft.varietyId,
      greenhouse_id: draft.greenhouseId,
      start_date: draft.startDate,
      setup_mode: draft.setupMode,
      ...weights.values,
    },
  }
}

/**
 * `/cycles/:id/migrate` (PLAN §4.8) — a legacy batch is already running, so the
 * farm backfills what it knows and `PATCH /cycles/:id` takes the setup fields.
 * Compost keeps the §4.6 rule (> 0); a `local-*` row cannot be patched because the
 * server has never issued a revision for the `If-Match` the endpoint requires.
 */
export interface MigrateDraft {
  startDate: string | null
  phase: CyclePhase | null
  compostKg: string
  dryKg: string
  investment: string
}

export function migratePayload(draft: MigrateDraft, today = isoDateToday()): SetupResult {
  const errors: CycleSetupErrors = {}
  if (draft.startDate !== null && draft.startDate > today) {
    errors.startDate = COPY.cycle.errFuture
  }
  const weights = parseWeights(draft)
  Object.assign(errors, weights.errors)
  if (weights.errors.compostKg === undefined && weights.values['compost_qty_g'] === undefined) {
    errors.compostKg = COPY.cycle.errCompost
  }
  if (Object.keys(errors).length > 0) {
    return { errors, payload: null }
  }
  const payload: Record<string, unknown> = { ...weights.values }
  if (draft.startDate !== null) {
    payload['start_date'] = draft.startDate
    payload['setup_mode'] = 'migrated'
  }
  if (draft.phase !== null) {
    payload['current_phase'] = draft.phase
    if (draft.startDate !== null) {
      payload['phase_start_date'] = draft.startDate
    }
  }
  return { errors: {}, payload }
}

export interface CycleAmendDraft {
  reason: string
  startDate: string | null
  compostKg: string
  dryKg: string
  investment: string
}

export type CycleAmendErrors = Partial<Record<keyof CycleAmendDraft, string>>

export interface AmendResult {
  errors: CycleAmendErrors
  changes: Array<{ field: string; value: unknown }> | null
}

/**
 * `POST /cycles/:id/amend` only accepts fields the server lists in `SETUP_FIELDS`,
 * and the reason is required (min 1). An empty change set is refused before it is
 * sent rather than as a server error the farmer has to decode.
 */
export function buildAmendChanges(draft: CycleAmendDraft): AmendResult {
  const errors: CycleAmendErrors = {}
  if (draft.reason.trim() === '') {
    errors.reason = COPY.cycle.amendReason
  }
  const weights = parseWeights(draft)
  Object.assign(errors, weights.errors)
  if (Object.keys(errors).length > 0) {
    return { errors, changes: null }
  }
  const changes: Array<{ field: string; value: unknown }> = []
  for (const [field, value] of Object.entries(weights.values)) {
    changes.push({ field, value })
  }
  if (draft.startDate !== null) {
    changes.push({ field: 'start_date', value: draft.startDate })
  }
  if (changes.length === 0) {
    return { errors: { compostKg: COPY.cycle.errMigrateEmpty }, changes: null }
  }
  return { errors, changes }
}

export type PhaseHistoryRow = ChamberPhaseHistoryDoc & { id: string }

interface SchedulePhase {
  phase: string
  start_date: string
  end_date: string
}

export interface PhaseTimelineRow {
  phase: string
  plannedFrom: string
  plannedTo: string
  plannedDays: number | null
  actualFrom: string | null
  actualDays: number | null
}

const DAY_MS = 86_400_000

/** Inclusive day count between two `yyyy-mm-dd` strings, in UTC so Cairo time cannot shift it. */
export function dayCountInclusive(from: string, to: string): number | null {
  const start = Date.parse(`${from}T00:00:00.000Z`)
  const end = Date.parse(`${to}T00:00:00.000Z`)
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return null
  }
  return Math.floor((end - start) / DAY_MS) + 1
}

/**
 * The phase calendar (PLAN §4.7): planned windows come from
 * `GET /cycles/:id/schedule`, actual starts come from the cached
 * `chamber_phase_history`. A phase's actual length is only known once the next
 * phase has been recorded, so it stays null rather than being guessed from the
 * device clock.
 */
export function phaseTimeline(
  phases: readonly SchedulePhase[],
  history: readonly PhaseHistoryRow[],
): PhaseTimelineRow[] {
  const starts = new Map<string, string>()
  for (const row of history) {
    const iso = row.effective_at.slice(0, 10)
    const current = starts.get(row.to_phase)
    if (current === undefined || iso < current) {
      starts.set(row.to_phase, iso)
    }
  }
  return phases.map((item, index) => {
    const actualFrom = starts.get(item.phase) ?? null
    const next = phases[index + 1]
    const nextStart = next === undefined ? null : (starts.get(next.phase) ?? null)
    return {
      phase: item.phase,
      plannedFrom: item.start_date,
      plannedTo: item.end_date,
      plannedDays: dayCountInclusive(item.start_date, item.end_date),
      actualFrom,
      actualDays: actualFrom !== null && nextStart !== null ? dayCountInclusive(actualFrom, nextStart) : null,
    }
  })
}
