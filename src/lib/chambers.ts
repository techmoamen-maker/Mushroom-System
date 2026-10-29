import {
  CHAMBER_STATES,
  PHASE_TO_CHAMBER_STATE,
  type ChamberState,
} from '@/src/lib/data/schema/conventions'
import type { CycleDoc } from '@/src/lib/data/schema/group-cycles'
import type { GreenhouseDoc } from '@/src/lib/data/schema/group-farm'

/**
 * The chamber model (PLAN §4.3) against the real schema: a chamber *is* a
 * `greenhouses` row — there is no second table and no status column the server
 * fills in. `status_override` is free text, so it only wins when it names one of
 * `CHAMBER_STATES`; otherwise the live state is the phase of the cycle inside it.
 */

export type ChamberRow = GreenhouseDoc & { id: string }
export type CycleRow = CycleDoc & { id: string }

export function chamberStateOf(chamber: ChamberRow, activeCycle: CycleRow | null): ChamberState {
  const override = CHAMBER_STATES.find((state) => state === chamber.status_override)
  if (override !== undefined) {
    return override
  }
  if (activeCycle !== null && activeCycle.status === 'active') {
    return PHASE_TO_CHAMBER_STATE[activeCycle.current_phase]
  }
  return 'idle'
}

/** One cycle per chamber: `POST /cycles` rejects a chamber that already has an active one. */
export function activeCycleByChamber(cycles: readonly CycleRow[]): Map<string, CycleRow> {
  const byChamber = new Map<string, CycleRow>()
  for (const cycle of cycles) {
    if (cycle.status !== 'active') {
      continue
    }
    const current = byChamber.get(cycle.greenhouse_id)
    if (current === undefined || current.start_date < cycle.start_date) {
      byChamber.set(cycle.greenhouse_id, cycle)
    }
  }
  return byChamber
}

export interface ChamberBoardItem {
  chamber: ChamberRow
  state: ChamberState
  activeCycle: CycleRow | null
}

/** Board order is the chamber code, so the layout does not jump when sync reorders rows. */
export function chamberBoard(
  chambers: readonly ChamberRow[],
  cycles: readonly CycleRow[],
): ChamberBoardItem[] {
  const active = activeCycleByChamber(cycles)
  return chambers
    .slice()
    .sort((left, right) => (left.code < right.code ? -1 : left.code > right.code ? 1 : 0))
    .map((chamber) => {
      const cycle = active.get(chamber.id) ?? null
      return { chamber, state: chamberStateOf(chamber, cycle), activeCycle: cycle }
    })
}

/**
 * `GET /ai/forecast/harvest` takes exactly one chamber, so the dashboard card can
 * only ever show one chamber's forecast. The pick is the first cropping chamber by
 * code — a choice of *which* chamber to ask about, never a client-side total.
 */
export function forecastChamber(
  chambers: readonly ChamberRow[],
  cycles: readonly CycleRow[],
): ChamberRow | null {
  const active = activeCycleByChamber(cycles)
  const cropping = chambers.filter((chamber) => {
    const cycle = active.get(chamber.id) ?? null
    return chamberStateOf(chamber, cycle) === 'cropping'
  })
  if (cropping.length === 0) {
    return null
  }
  return (
    cropping.slice().sort((left, right) => (left.code < right.code ? -1 : left.code > right.code ? 1 : 0))[0] ??
    null
  )
}
