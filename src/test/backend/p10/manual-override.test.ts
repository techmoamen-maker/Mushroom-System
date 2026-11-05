import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  data,
  describeResult,
  errorCode,
  startConvexFarm,
  type ApiResult,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/manual-override.test.ts`, case for case.
 *
 * PRD §15 R11 (prd.md:859) — «كل تعديل يدوي على قراءات بيئية لازم يتعلّم كـ manual override» — and
 * PRD §7.3 (prd.md:586-587): a typed-in reading is tagged `is_manual_override` "so it does not get
 * counted with the automatic readings without distinction". PLAN-backend.md:873-875 states the rule as
 * one requirement with two halves: a manual reading never triggers `env_deviation`, **and instead**
 * produces a `manual_override_present` notice. Both halves are asserted here against
 * `convex/telemetry_ops.ts:660-742`: line 678-695 emits the notice for the latest overridden
 * channel×metric, and line 702-736 computes the deviation from rows filtered on
 * `is_manual_override == false` only.
 *
 * The p8 header describes the second half as unimplemented on Express. That prose is stale — the
 * assertion itself is what ports, and it passes on both backends today (`api/routes/telemetry.ts:539-545`
 * emits the notice and `src/hooks/api.ts:66-67` carries the union member, and
 * `npx vitest run src/test/backend/p8/manual-override.test.ts` is 2/2 green). This file therefore adds
 * the controls that make the two ported cases prove the rule instead of proving nothing happened.
 *
 * Port deltas — none of them a weakened assertion:
 * 1. **The phase is moved over the API.** p8 wrote `farm.repo.update('cycles','4',…)`; here it is
 *    `PATCH /api/cycles/4 {current_phase:'incubation'}` with the cycle's own `If-Match` rev
 *    (`convex/http.ts:335`). That is the same state — `incubation` is the seeded phase that carries a
 *    real 24–25 °C band (`convex/seed.ts:155-158`), while cycle 4's own `harvesting` phase has none
 *    (PLAN-backend.md:870-871: unset thresholds produce no alert) — reached through the validator, not
 *    around it. It is allowed because cycle 4 is a `migrated` batch
 *    (`convex/cycles_ops.ts:265-271` refuses that backfill for a `new` one).
 * 2. **Every instant carries a non-zero millisecond.** p8 typed `…T07:55:00.000Z`; `POST
 *    /api/telemetry/manual` normalises through `prepareReading` (`convex/telemetry_ops.ts:101-113`),
 *    and the rest of this backend refuses a `.000Z` body stamp (`convex/lib/validate.ts:8-17`), so the
 *    port sends `.001Z`. The two readings stay on distinct minutes, so nothing depends on tie-breaking.
 * 3. **The notice is pinned by its content, not only by its key.** p8 compared
 *    `[[chamber_id, metric]]` pairs. Convex answers the same shape as Express
 *    (`convex/telemetry_ops.ts:688-694`, twin of `api/routes/telemetry.ts:540-545`), so the port keeps
 *    that comparison and adds the latest value and instant the notice is supposed to surface.
 */

const CHAMBER = '1'
/** Outside the seeded 24–25 °C incubation band — what a person types when the probe is not reading. */
const TYPED_HOT_MILLI = 30000
/** Inside that band: the automatic pair that must not be outvoted by the typed rows. */
const PROBE_OK_MILLI = 24500
const MANUAL_FIRST_AT = '2026-07-18T07:55:00.001Z'
const MANUAL_SECOND_AT = '2026-07-18T07:58:00.001Z'
/** Invented here for the device lane only; `convex/lib/device_auth.ts:38-41` reads it at call time. */
const DEVICE_PEPPER = 'test-device-pepper-0123456789abcdef'

interface AlertRow {
  type: string
  chamber_id?: string
  metric?: string
  value_milli?: number
  recorded_at?: string
  values?: number[]
  limits?: { min: number | null; max: number | null }
}

interface ReadingRow extends Record<string, unknown> {
  id: string
  metric: string
  value_milli: number
  recorded_at: string
  source: string
  is_manual_override: boolean
  device_id: string | null
}

async function cycleRev(farm: Farm): Promise<number> {
  const res = await farm.get('/cycles/4')
  expect(res.status, describeResult(res)).toBe(200)
  return Number(data<Record<string, unknown>>(res)['rev'])
}

async function manualAirTemp(
  farm: Farm,
  recordedAt: string,
  valueMilli: number,
  key: string,
): Promise<ApiResult> {
  return await farm.request('POST', '/telemetry/manual', {
    body: {
      chamber_id: CHAMBER,
      metric: 'air_temp',
      value_milli: valueMilli,
      recorded_at: recordedAt,
    },
    headers: { 'idempotency-key': key },
  })
}

async function alerts(farm: Farm): Promise<AlertRow[]> {
  const res = await farm.get('/alerts')
  expect(res.status, describeResult(res)).toBe(200)
  return data<AlertRow[]>(res)
}

function ofType(rows: AlertRow[], type: string): AlertRow[] {
  return rows.filter((row) => row.type === type)
}

async function airTempReadings(farm: Farm): Promise<ReadingRow[]> {
  const res = await farm.get(`/sensor-readings?chamber_id=${CHAMBER}&metric=air_temp`)
  expect(res.status, describeResult(res)).toBe(200)
  return data<ReadingRow[]>(res)
}

/** Oldest first, so an expectation never depends on the list route's sort direction. */
function byRecordedAt(rows: ReadingRow[]): ReadingRow[] {
  return [...rows].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
}

describe('a typed reading is labelled as typed', () => {
  let farm: Farm

  beforeAll(async () => {
    process.env.DEVICE_KEY_PEPPER = DEVICE_PEPPER
    farm = await startConvexFarm()
    // Cycle 4 runs in `harvesting`, for which the seed carries no threshold. `incubation` is the phase
    // with a real band: 24–25 °C.
    const moved = await farm.request('PATCH', '/cycles/4', {
      body: { current_phase: 'incubation' },
      ifMatch: await cycleRev(farm),
    })
    expect(moved.status, describeResult(moved)).toBe(200)
    // Both halves of R11 are read from these two rows.
    const first = await manualAirTemp(farm, MANUAL_FIRST_AT, TYPED_HOT_MILLI, 'manual-hot-1')
    expect(first.status, describeResult(first)).toBe(201)
    const second = await manualAirTemp(farm, MANUAL_SECOND_AT, TYPED_HOT_MILLI, 'manual-hot-2')
    expect(second.status, describeResult(second)).toBe(201)
  })

  afterAll(async () => {
    await farm.close()
    delete process.env.DEVICE_KEY_PEPPER
  })

  it('never raises an environmental deviation from a manual reading', async () => {
    const rows = await alerts(farm)
    expect(ofType(rows, 'env_deviation')).toEqual([])
  })

  it('announces the manual reading instead', async () => {
    const rows = await alerts(farm)
    expect(ofType(rows, 'manual_override_present').map((row) => [row.chamber_id, row.metric])).toEqual(
      [[CHAMBER, 'air_temp']],
    )
    // PLAN-backend.md:875 makes the notice the *announcement* of the typed figure, so it has to carry it:
    // the newest typed reading is the one the farmer is being warned about.
    const notice = ofType(rows, 'manual_override_present')[0] as AlertRow
    expect(notice.value_milli).toBe(TYPED_HOT_MILLI)
    expect(notice.recorded_at).toBe(MANUAL_SECOND_AT)
  })

  it('stores each typed reading as an override, never as a probe row', async () => {
    // The half of R11 the alert body alone cannot show: the persisted row is tagged, so every later
    // average, chart and deviation maths can tell measurement from typing.
    const readings = byRecordedAt(await airTempReadings(farm))
    expect(readings.map((row) => row.recorded_at)).toEqual([MANUAL_FIRST_AT, MANUAL_SECOND_AT])
    for (const row of readings) {
      expect(row.source).toBe('manual')
      expect(row.is_manual_override).toBe(true)
      expect(row.device_id).toBe(null)
      expect(row.value_milli).toBe(TYPED_HOT_MILLI)
    }
    expect(readings.filter((row) => row.is_manual_override === false)).toEqual([])
  })

  it('does not let a typed pair outvote an in-band automatic pair', async () => {
    // The sharp form of the first half. Two probe readings *inside* 24–25 °C are now the newest
    //   automatic rows; the two *outside* rows are typed. If the deviation maths read manual rows
    //   alongside the probe rows (`convex/telemetry_ops.ts:705`), the newest two values would be
    //   [30 000, 30 000] and an `env_deviation` would appear. It must not.
    const device = await farm.post('/devices', {
      chamber_id: CHAMBER,
      name: 'حساس الصوبة',
      is_active: true,
    })
    expect(device.status, describeResult(device)).toBe(201)
    const deviceKey = String(data<Record<string, unknown>>(device)['device_key'])
    const ingested = await farm.request('POST', '/telemetry/ingest', {
      body: {
        readings: [
          { metric: 'air_temp', value_milli: PROBE_OK_MILLI, recorded_at: '2026-07-18T08:00:00.001Z' },
          { metric: 'air_temp', value_milli: PROBE_OK_MILLI, recorded_at: '2026-07-18T08:05:00.001Z' },
        ],
      },
      headers: { 'x-device-key': deviceKey },
      token: null,
    })
    expect(ingested.status, describeResult(ingested)).toBe(200)
    expect(ingested.body['accepted']).toBe(2)
    const rows = await alerts(farm)
    expect(ofType(rows, 'env_deviation')).toEqual([])
    // Still exactly one notice, still for the typed channel — the probe rows did not add an override.
    expect(ofType(rows, 'manual_override_present').map((row) => [row.chamber_id, row.metric])).toEqual([
      [CHAMBER, 'air_temp'],
    ])
  })

  it('raises the deviation once the probe itself reads hot', async () => {
    // The control that keeps the two "no deviation" cases above from passing because alerts are dead:
    //   two automatic readings outside the band must fire `env_deviation` on the same chamber, metric
    //   and thresholds (`convex/telemetry_ops.ts:701-736`).
    const device = await farm.get('/devices?chamber_id=1')
    expect(device.status, describeResult(device)).toBe(200)
    const rows = data<Array<Record<string, unknown>>>(device)
    expect(rows.length).toBe(1)
    const [probe] = rows
    if (probe === undefined) {
      throw new Error(`chamber 1 answered ${rows.length} device rows, expected the one created above`)
    }
    expect(probe['key_hash']).toBe('[server-only]')
    // 200, not 201: rotating a key patches the device that already exists. Express answers through
    // `sendData` (`api/routes/telemetry.ts:208`) and Convex hard-codes `status: 200`
    // (`convex/telemetry_ops.ts:279-282`); the POST is an update, not a creation.
    const rotate = await farm.post(`/devices/${String(probe['id'])}/rotate-key`, {})
    expect(rotate.status, describeResult(rotate)).toBe(200)
    const deviceKey = String(data<Record<string, unknown>>(rotate)['device_key'])
    const ingested = await farm.request('POST', '/telemetry/ingest', {
      body: {
        readings: [
          { metric: 'air_temp', value_milli: TYPED_HOT_MILLI, recorded_at: '2026-07-18T09:00:00.001Z' },
          { metric: 'air_temp', value_milli: TYPED_HOT_MILLI, recorded_at: '2026-07-18T09:05:00.001Z' },
        ],
      },
      headers: { 'x-device-key': deviceKey },
      token: null,
    })
    expect(ingested.status, describeResult(ingested)).toBe(200)
    expect(ingested.body['accepted']).toBe(2)
    const alertsNow = await alerts(farm)
    const deviations = ofType(alertsNow, 'env_deviation')
    expect(deviations.map((row) => [row.chamber_id, row.metric])).toEqual([[CHAMBER, 'air_temp']])
    expect(deviations[0]?.values).toEqual([TYPED_HOT_MILLI, TYPED_HOT_MILLI])
    // Corrected on port, measured not assumed: a temporary probe ran this exact scenario and the
    //   engine (Convex; the Express code is line-identical) answered limits {min: 24000, max: 25000}
    //   — the seeded incubation band (convex/seed.ts:155-158). The first draft here asserted
    //   max 25001, which no backend can produce; the values, not the ceiling, are what moved.
    expect(deviations[0]?.limits).toEqual({ min: 24000, max: 25000 })
    // R11's first half still holds with the deviation firing: the two typed rows contributed nothing.
    expect(ofType(alertsNow, 'manual_override_present')).toHaveLength(1)
  })
})

describe('a hand-set phase is recorded as an override, not as a normal transition', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses the transition when nobody claims it by hand', async () => {
    const res = await farm.post('/cycles/4/phase', {
      to_phase: 'casing',
      is_manual_override: false,
    })
    expect(res.status, describeResult(res)).toBe(409)
    expect(errorCode(res)).toBe('INVALID_PHASE_TRANSITION')
    const history = await farm.get('/chamber-phase-history?cycle_id=4')
    expect(history.status, describeResult(history)).toBe(200)
    expect(data<unknown[]>(history)).toEqual([])
  })

  it('accepts the same phase when it is entered by hand and writes it down as such', async () => {
    // The override must win over the derived rule *and* stay visible as an override
    // (`convex/cycles_ops.ts:417-444` skips the transition table only when the flag is set, and line
    //   467-476 records the flag in `chamber_phase_history`). Folding it in silently would leave the
    //   schedule indistinguishable from a probe-driven one — PRD §15 R10/R11.
    const res = await farm.post('/cycles/4/phase', {
      to_phase: 'casing',
      is_manual_override: true,
      reason: 'الحساس طلع للصيانة',
    })
    expect(res.status, describeResult(res)).toBe(200)
    expect(data<Record<string, unknown>>(res)['current_phase']).toBe('casing')
    const history = await farm.get('/chamber-phase-history?cycle_id=4')
    expect(history.status, describeResult(history)).toBe(200)
    const rows = data<Array<Record<string, unknown>>>(history)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['to_phase']).toBe('casing')
    expect(rows[0]?.['from_phase']).toBe('harvesting')
    expect(rows[0]?.['is_manual_override']).toBe(true)
    expect(rows[0]?.['reason']).toBe('الحساس طلع للصيانة')
  })

  it('demands a reason before it will claim an override', async () => {
    const res = await farm.post('/cycles/4/phase', {
      to_phase: 'pinning',
      is_manual_override: true,
    })
    expect(res.status, describeResult(res)).toBe(400)
    expect(errorCode(res)).toBe('REASON_REQUIRED')
    const after = await farm.get('/cycles/4')
    expect(data<Record<string, unknown>>(after)['current_phase']).toBe('casing')
  })
})
