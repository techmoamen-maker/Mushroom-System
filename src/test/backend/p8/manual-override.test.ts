import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { data, readRev, startFarm, type Farm } from './farm-harness'

/**
 * `PLAN-backend.md:873-875` states R11 twice, as one rule with two halves: «Manual readings never
 * trigger `env_deviation` (R11) **and instead produce a `manual_override_present` notice**.»
 * Only the first half is implemented — `api/routes/telemetry.ts:536` filters
 * `is_manual_override == false` out of the readings that feed `/alerts`, and nothing anywhere in
 * the repository emits or consumes `manual_override_present` (no such token in `api/**`, and the
 * client's alert union at `src/hooks/api.ts:66` has exactly one member besides it).
 *
 * The farm's readings are typed by a person, not a probe, and the owner is told nothing.
 */

interface AlertRow {
  type: string
  chamber_id?: string
  metric?: string
}

const CHAMBER = '1'

async function manualAirTemp(farm: Farm, recordedAt: string, valueMilli: number, key: string): Promise<void> {
  const res = await farm.request('POST', '/telemetry/manual', {
    body: { chamber_id: CHAMBER, metric: 'air_temp', value_milli: valueMilli, recorded_at: recordedAt },
    headers: { 'idempotency-key': key },
  })
  if (res.status !== 201) {
    throw new Error(`manual reading failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
}

async function alerts(farm: Farm): Promise<AlertRow[]> {
  const res = await farm.get('/alerts')
  if (res.status !== 200) {
    throw new Error(`alerts failed: ${res.status} ${JSON.stringify(res.body)}`)
  }
  return data<AlertRow[]>(res)
}

function ofType(rows: AlertRow[], type: string): AlertRow[] {
  return rows.filter((row) => row.type === type)
}

describe('a typed reading is labelled as typed', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    // Cycle 4 runs in `harvesting`, for which the seed carries no threshold (PLAN-backend.md:871
    // «Unset thresholds return null and produce no alert»). `incubation` is the seeded phase with
    // a real band: 24–25 °C.
    await farm.repo.update(
      'cycles',
      '4',
      { current_phase: 'incubation' },
      await readRev(farm, 'cycles', '4'),
      '1',
    )
    // 30 °C is outside the seeded 24–25 °C band and is the kind of figure a person types in when
    // the probe is not reading. Both halves of the rule are read from this one fixture.
    await manualAirTemp(farm, '2026-07-18T07:55:00.000Z', 30000, 'manual-hot-1')
    await manualAirTemp(farm, '2026-07-18T07:58:00.000Z', 30000, 'manual-hot-2')
  })

  afterAll(async () => {
    await farm.close()
  })

  it('never raises an environmental deviation from a manual reading', async () => {
    const rows = await alerts(farm)
    expect(ofType(rows, 'env_deviation')).toEqual([])
  })

  it('announces the manual reading instead', async () => {
    const rows = await alerts(farm)
    // DEFECT: api/routes/telemetry.ts:504-570 builds `/alerts` from automatic readings only and
    //   has no branch for the override case, so `manual_override_present` — required by
    //   PLAN-backend.md:875 — is emitted nowhere, and no client type can even receive it
    //   (src/hooks/api.ts:66). Expected one notice for chamber 1 / air_temp. Owner: backend lead.
    expect(ofType(rows, 'manual_override_present').map((row) => [row.chamber_id, row.metric])).toEqual([
      [CHAMBER, 'air_temp'],
    ])
  })
})
