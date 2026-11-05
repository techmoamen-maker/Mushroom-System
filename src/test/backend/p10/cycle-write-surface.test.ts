import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/cycle-write-surface.test.ts`, case for case.
 *
 * The cycle write surface (REVIEW-REPORT §3 P1-5 / P1-6): `PATCH /api/cycles/:id`,
 * `PATCH /api/production/:id` (harvest `cycle_id` moves) and `POST /api/cycles/:id/move`.
 * Before this file no backend test issued those writes over HTTP; the fixtures below drive them
 * through the router and assert the stored row, not the handler.
 *
 * What the seeded farm gives us: chamber `1` holds the active, `setup_mode:'migrated'` cycle `4`
 * (`current_phase:'harvesting'`) — that single row is what makes the "refused" cases falsifiable,
 * because the same request against a legal target must succeed in the neighbouring test.
 *
 * Port deltas — none of them a weakened assertion:
 * 1. **Fixture rows are created over the HTTP API.** The p10 harness has no repo back door, so
 *    greenhouses come from `POST /api/greenhouses`, cycles from `POST /api/cycles` (ids are
 *    allocated by the router and captured from the response), closures from
 *    `POST /api/cycles/:id/close` and harvests from `POST /api/production`. Numeric ids differ
 *    from p8's hand-chosen ones, so every test captures the ids it uses.
 * 2. **Cycle status `abandoned` cannot be seeded.** `POST /api/cycles` forces `status:'active'`
 *    (`convex/cycles_ops.ts:216`), `POST /api/cycles/:id/close` sets `status:'closed'`
 *    (`convex/cycles_ops.ts:529`) and `PATCH /api/cycles/:id` has no `status` field
 *    (`convex/cycles_ops.ts:77`). There is no HTTP writer for `abandoned`, so p8 case 2 below
 *    ("refuses the same patch on an abandoned batch") is UNPORTABLE and omitted; the remaining
 *    17 cases are ported 1:1 with the same names, assertions and expected codes.
 * 3. **`meta/active_cycles` is not readable over HTTP.** The "releases the old chamber" case
 *    therefore proves the release through the product behavior it guards: starting a new batch in
 *    chamber 1 after the move must succeed (`convex/lib/guards.ts:73`).
 * 4. **Audit rows are filtered client-side.** `GET /api/audit-log` accepts `collection`/`doc_id`
 *    but not `action` (`convex/lib/resources.ts:752-764`), so the move rows are picked out
 *    client-side — the same rows the Express repo query returns.
 * 5. **Creating a cycle appends a phase-history row.** `convex/cycles_ops.ts:226-235` writes a
 *    history row on every create (from `null` to the starting phase); p8 seeded straight into the
 *    repo and started from zero. The "refused backfill" case therefore asserts the row count stays
 *    at one before and after the refusal — the refused patch adds nothing.
 * 6. This test only sends dates, never wall-clock instants, so `convex/lib/validate.ts:16`
 *    (`.000Z` rejection) is not exercised.
 */

interface CycleDoc extends Record<string, unknown> {
  id: string
  rev: number
  greenhouse_id: string
  status: string
  setup_mode: string
  current_phase: string
  lot_number: string | null
}

interface ProductionDoc extends Record<string, unknown> {
  id: string
  rev: number
  cycle_id: string
}

async function addGreenhouse(farm: Farm, code: string): Promise<string> {
  const res = await farm.post('/greenhouses', {
    code,
    name: `صوبة ${code}`,
    is_owned: true,
  })
  expect(res.status, describeResult(res)).toBe(201)
  return String(data<{ id: string }>(res).id)
}

async function addCycle(
  farm: Farm,
  greenhouseId: string,
  setupMode: 'new' | 'migrated' = 'new',
): Promise<string> {
  const res = await farm.post('/cycles', {
    cycle_number: 'دورة جديدة',
    variety_id: '1',
    greenhouse_id: greenhouseId,
    start_date: '2026-07-18',
    setup_mode: setupMode,
  })
  expect(res.status, describeResult(res)).toBe(201)
  return String(data<{ id: string }>(res).id)
}

async function closeCycle(farm: Farm, id: string): Promise<void> {
  // `close_note` is nullable (`convex/cycles_ops.ts:496`), but the HTTP layer rejects an explicit
  // `null` (`convex/special_routes.ts:332-335`) while Express maps omitted → null
  // (`api/routes/cycles.ts:436`). Omitting the field stores the same `null`, so the close here
  // sends no body at all; `close_note` is never asserted.
  const res = await farm.post(`/cycles/${id}/close`, {})
  expect(res.status, describeResult(res)).toBe(200)
}

async function addHarvest(farm: Farm, cycleId: string): Promise<string> {
  const res = await farm.post('/production', {
    cycle_id: cycleId,
    grade: 'A',
    flush_no: 1,
    harvest_date: '2026-07-18',
    gross_weight_g: 1000000,
    net_weight_g: 950000,
    worker_id: '1',
  })
  expect(res.status, describeResult(res)).toBe(201)
  return String(data<{ id: string }>(res).id)
}

async function cycleDoc(farm: Farm, id: string): Promise<CycleDoc> {
  const res = await farm.get(`/cycles/${id}`)
  expect(res.status, describeResult(res)).toBe(200)
  return data<CycleDoc>(res)
}

async function docRev(farm: Farm, path: string): Promise<number> {
  const res = await farm.get(path)
  expect(res.status, describeResult(res)).toBe(200)
  return Number(data<Record<string, unknown>>(res)['rev'])
}

async function phaseRows(
  farm: Farm,
  cycleId: string,
): Promise<Array<Record<string, unknown>>> {
  const res = await farm.get(`/chamber-phase-history?cycle_id=${cycleId}`)
  expect(res.status, describeResult(res)).toBe(200)
  return data<unknown[]>(res) as Array<Record<string, unknown>>
}

async function moveAuditRows(
  farm: Farm,
  docId: string,
): Promise<Array<Record<string, unknown>>> {
  const res = await farm.get(`/audit-log?collection=cycles&doc_id=${docId}`)
  expect(res.status, describeResult(res)).toBe(200)
  return (data<unknown[]>(res) as Array<Record<string, unknown>>).filter(
    (row) => row['action'] === 'move',
  )
}

async function productionDoc(farm: Farm, id: string): Promise<ProductionDoc> {
  const res = await farm.get(`/production/${id}`)
  expect(res.status, describeResult(res)).toBe(200)
  return data<ProductionDoc>(res)
}

describe('PATCH /cycles/:id refuses a batch that has been closed', () => {
  let farm: Farm
  let closedCycle: string

  beforeEach(async () => {
    farm = await startConvexFarm()
    const greenhouse = await addGreenhouse(farm, 'GH02')
    closedCycle = await addCycle(farm, greenhouse)
    await closeCycle(farm, closedCycle)
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses the patch on a closed batch with CYCLE_CLOSED and writes nothing', async () => {
    const res = await farm.request('PATCH', `/cycles/${closedCycle}`, {
      body: { lot_number: 'لوت-9' },
      ifMatch: await docRev(farm, `/cycles/${closedCycle}`),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
    expect((await cycleDoc(farm, closedCycle))['lot_number']).toBeNull()
  })

  // UNPORTABLE: 'refuses the same patch on an abandoned batch for the same reason' — see header delta 2.

  it('applies the identical patch to a batch that is still active', async () => {
    // The control: the refusal above is about `status`, not about `lot_number` being unpatchable.
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { lot_number: 'لوت-9' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res)['lot_number']).toBe('لوت-9')
    expect((await cycleDoc(farm, '4'))['lot_number']).toBe('لوت-9')
  })
})

describe('PATCH /cycles/:id cannot reassign the chamber', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startConvexFarm()
  })

  afterEach(async () => {
    await farm.close()
  })

  /**
   * Which of the two does the product do? It **refuses**, and never ignores.
   * `greenhouse_id` is deleted from `PATCH_FIELDS` (`convex/cycles_ops.ts:77`), so
   * `parseWriteBody` (`convex/lib/fields.ts:204-207`) sees a field with no spec and throws
   * `VALIDATION_FAILED { field: 'greenhouse_id', reason: 'unknown field' }` → 400, before the
   * transaction opens. The stored row is asserted anyway, because the guarantee the PRD needs is
   * "the chamber did not move", not "the server said no".
   */
  it('refuses a generic patch that carries greenhouse_id and leaves the chamber unchanged', async () => {
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { greenhouse_id: '2' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('greenhouse_id')
    expect((await cycleDoc(farm, '4'))['greenhouse_id']).toBe('1')
  })

  it('refuses the chamber reassignment even when it travels with a legal field', async () => {
    // One patch body, one guard: an allowed companion field must not smuggle the reassignment in.
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { greenhouse_id: '2', lot_number: 'لوت-7' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(400)
    expect((await cycleDoc(farm, '4'))['greenhouse_id']).toBe('1')
    expect((await cycleDoc(farm, '4'))['lot_number']).toBeNull()
  })
})

describe('PATCH /cycles/:id only backfills a phase on a migrated batch', () => {
  let farm: Farm
  let newBatch: string

  beforeEach(async () => {
    farm = await startConvexFarm()
    const greenhouse = await addGreenhouse(farm, 'GH02')
    newBatch = await addCycle(farm, greenhouse, 'new')
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses current_phase on a batch started in-app as FIELD_DERIVED', async () => {
    // Convex writes one phase-history row when a cycle is created (`convex/cycles_ops.ts:226-235`);
    // the p8 twin seeds straight into the repo and starts from zero. The assertion that matters is
    // unchanged: the refused backfill must add no row.
    expect(await phaseRows(farm, newBatch)).toHaveLength(1)
    const res = await farm.request('PATCH', `/cycles/${newBatch}`, {
      body: { current_phase: 'casing' },
      ifMatch: await docRev(farm, `/cycles/${newBatch}`),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)?.['field']).toBe('current_phase')
    expect((await cycleDoc(farm, newBatch))['current_phase']).toBe('incubation')
    expect(await phaseRows(farm, newBatch)).toHaveLength(1)
  })

  it('accepts current_phase on a migrated batch and appends one phase-history row', async () => {
    // Cycle 4 is seeded `setup_mode:'migrated'` at 'harvesting'; this is the half of the fix nobody
    // used to check — that the accepted backfill still lands in `chamber_phase_history`.
    expect(await phaseRows(farm, '4')).toHaveLength(0)
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { current_phase: 'casing' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(200)
    expect((await cycleDoc(farm, '4'))['current_phase']).toBe('casing')
    const rows = await phaseRows(farm, '4')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['to_phase']).toBe('casing')
    expect(rows[0]?.['from_phase']).toBe('harvesting')
    expect(rows[0]?.['chamber_id']).toBe('1')
  })

  it('writes no phase-history row when the phase is patched to the value it already has', async () => {
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { current_phase: 'harvesting' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(200)
    expect(await phaseRows(farm, '4')).toHaveLength(0)
  })
})

describe('a child record cannot be moved across the closed-cycle boundary', () => {
  let farm: Farm
  let closedCycle: string
  let closedHarvest: string
  let openHarvest: string

  beforeEach(async () => {
    farm = await startConvexFarm()
    const greenhouse = await addGreenhouse(farm, 'GH02')
    closedCycle = await addCycle(farm, greenhouse)
    closedHarvest = await addHarvest(farm, closedCycle)
    // The p8 twin seeds the harvest straight into the closed cycle; the Convex router guards
    // harvest creation on an open cycle (`convex/lib/crud.ts:70-72`), so the harvest is created
    // while the cycle is active and the cycle is closed afterwards — same stored state.
    await closeCycle(farm, closedCycle)
    openHarvest = await addHarvest(farm, '4')
  })

  afterEach(async () => {
    await farm.close()
  })

  /**
   * P1-5's asymmetry. `convex/lib/crud.ts:119-123` checks `current[cycleField]` *and*
   * `patch[cycleField]`. These two `it`s are deliberately separate: the second one is the assertion
   * that dies when the destination check is deleted.
   */
  it('refuses to move a harvest out of a closed cycle', async () => {
    const res = await farm.request('PATCH', `/production/${closedHarvest}`, {
      body: { cycle_id: '4' },
      ifMatch: await docRev(farm, `/production/${closedHarvest}`),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
    expect((await productionDoc(farm, closedHarvest))['cycle_id']).toBe(closedCycle)
  })

  it('refuses to move a harvest into a closed cycle', async () => {
    const res = await farm.request('PATCH', `/production/${openHarvest}`, {
      body: { cycle_id: closedCycle },
      ifMatch: await docRev(farm, `/production/${openHarvest}`),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
    expect((await productionDoc(farm, openHarvest))['cycle_id']).toBe('4')
  })

  it('refuses to move a harvest onto a cycle that does not exist', async () => {
    const res = await farm.request('PATCH', `/production/${openHarvest}`, {
      body: { cycle_id: '77' },
      ifMatch: await docRev(farm, `/production/${openHarvest}`),
    })
    expect(res.status).toBe(404)
    expect(errorCode(res)).toBe('NOT_FOUND')
  })

  it('moves a harvest between two open cycles', async () => {
    const greenhouse = await addGreenhouse(farm, 'GH03')
    const other = await addCycle(farm, greenhouse)
    const res = await farm.request('PATCH', `/production/${openHarvest}`, {
      body: { cycle_id: other },
      ifMatch: await docRev(farm, `/production/${openHarvest}`),
    })
    expect(res.status).toBe(200)
    expect((await productionDoc(farm, openHarvest))['cycle_id']).toBe(other)
  })
})

describe('POST /cycles/:id/move owns the active-cycle map', () => {
  let farm: Farm
  let chamber2: string
  let chamber3: string

  beforeEach(async () => {
    farm = await startConvexFarm()
    chamber2 = await addGreenhouse(farm, 'GH02')
    chamber3 = await addGreenhouse(farm, 'GH03')
    // Creating the batch in chamber 2 over the router writes `meta/active_cycles`
    // (`convex/lib/crud.ts:73-75` calls `assertNoActiveCycle`, `convex/lib/guards.ts:73`):
    // { '1': '4', [chamber2]: <batch> }, which is exactly the guard doc the p8 twin seeds by hand.
    await addCycle(farm, chamber2)
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses a move into a chamber that already holds an active batch', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: chamber2 },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_ALREADY_ACTIVE')
    expect((await cycleDoc(farm, '4'))['greenhouse_id']).toBe('1')
    expect(await moveAuditRows(farm, '4')).toHaveLength(0)
  })

  it('refuses a move of a batch that is already closed', async () => {
    const greenhouse = await addGreenhouse(farm, 'GH04')
    const closed = await addCycle(farm, greenhouse)
    await closeCycle(farm, closed)
    const res = await farm.request('POST', `/cycles/${closed}/move`, {
      body: { greenhouse_id: greenhouse },
      ifMatch: await docRev(farm, `/cycles/${closed}`),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
  })

  it('refuses a move to a chamber that does not exist', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: '42' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(404)
    expect(errorCode(res)).toBe('NOT_FOUND')
    expect((await cycleDoc(farm, '4'))['greenhouse_id']).toBe('1')
  })

  it('lets a batch move to a free chamber, records exactly one audit row and reports the change', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: chamber3, reason: 'إصلاح صوبة' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res)['greenhouse_id']).toBe(chamber3)
    const rows = await moveAuditRows(farm, '4')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['changes']).toMatchObject({
      greenhouse_id: { from: '1', to: chamber3 },
    })
  })

  it('releases the old chamber so a new batch can be started there', async () => {
    const moved = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: chamber3 },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(moved.status).toBe(200)

    // `meta/active_cycles` is not readable over the HTTP API, so the release is proved by the
    // product behavior it guards: a new batch in chamber 1 must be creatable. A move that updated
    // the cycle row but not `meta/active_cycles` leaves chamber 1 permanently occupied and this
    // create would answer CYCLE_ALREADY_ACTIVE instead.
    const started = await farm.request('POST', '/cycles', {
      body: {
        cycle_number: 'دورة جديدة',
        variety_id: '1',
        greenhouse_id: '1',
        start_date: '2026-07-18',
        setup_mode: 'new',
      },
    })
    expect(started.status).toBe(201)
    expect(data<Record<string, unknown>>(started)['greenhouse_id']).toBe('1')
  })

  it('answers a no-op move to the same chamber without touching the audit trail', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: '1' },
      ifMatch: await docRev(farm, '/cycles/4'),
    })
    expect(res.status).toBe(200)
    expect((await cycleDoc(farm, '4'))['greenhouse_id']).toBe('1')
    expect(await moveAuditRows(farm, '4')).toHaveLength(0)
  })
})
