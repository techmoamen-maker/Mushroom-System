import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addRow,
  data,
  errorCode,
  errorDetails,
  readRev,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * The cycle write surface (REVIEW-REPORT §3 P1-5 / P1-6).
 *
 * Both findings were fixed in code and, before this file, **no backend test issued
 * `PATCH /api/cycles/:id` or `POST /api/cycles/:id/move` at all**, and no test patched a `cycle_id`
 * on a child record. Deleting either fix left the whole `api-node` suite green. The fixtures below
 * therefore drive those three writes over HTTP and assert the stored row, not the handler.
 *
 * What the seeded farm gives us: chamber `1` holds the active, `setup_mode:'migrated'` cycle `4`
 * (`current_phase:'harvesting'`) — that single row is what makes the "refused" cases falsifiable,
 * because the same request against a legal target must succeed in the neighbouring test.
 */

/** A second chamber, with the id the caller chooses so `meta/active_cycles` can be written by hand. */
async function addChamber(farm: Farm, id: string, code: string): Promise<void> {
  await addRow(farm, 'greenhouses', id, {
    code,
    name: `صوبة ${code}`,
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
}

/**
 * A cycle row in exactly the state the guards read. `status` and `setup_mode` are the two fields
 * `PATCH /cycles/:id` branches on, and `cycle_id`-bearing children are gated on `status` alone.
 */
async function addCycleRow(
  farm: Farm,
  id: string,
  over: Partial<{
    status: string
    setup_mode: string
    greenhouse_id: string
    current_phase: string
    lot_number: string | null
  }> = {},
): Promise<void> {
  await addRow(farm, 'cycles', id, {
    batch_id: `GH-B${id}`,
    cycle_number: `دورة ${id}`,
    variety_id: '1',
    greenhouse_id: over['greenhouse_id'] ?? '1',
    start_date: '2026-07-18',
    setup_mode: over['setup_mode'] ?? 'new',
    current_phase: over['current_phase'] ?? 'incubation',
    phase_start_date: '2026-07-18',
    active_flush: 1,
    compost_supplier_id: null,
    compost_qty_g: null,
    compost_dry_weight_g: null,
    compost_type: null,
    lot_number: over['lot_number'] ?? null,
    spawn_qty_g: null,
    casing_qty_g: null,
    initial_investment_piastres: 0,
    status: over['status'] ?? 'active',
    closed_at: over['status'] === 'closed' ? '2026-07-18T08:00:00.000Z' : null,
    closed_by: over['status'] === 'closed' ? '1' : null,
    close_note: null,
    amended_after_close: false,
  })
}

/** A harvest row pointing at a cycle — the child record P1-5 is about. */
async function addHarvestRow(farm: Farm, id: string, cycleId: string): Promise<void> {
  await addRow(farm, 'production', id, {
    cycle_id: cycleId,
    grade: 'A',
    flush_no: 1,
    harvest_date: '2026-07-18',
    gross_weight_g: 1000000,
    net_weight_g: 950000,
    worker_id: '1',
    qty_unit: 'kg',
    note: null,
  })
}

async function rowsFor(farm: Farm, cycleId: string): Promise<Array<Record<string, unknown>>> {
  const page = await farm.repo.list('chamber_phase_history', {
    limit: 200,
    cursor: null,
    sortField: 'effective_at',
    direction: 'asc',
    filters: [{ field: 'cycle_id', op: '==', value: cycleId }],
    includeDeleted: false,
  })
  return page.data
}

async function storedCycle(farm: Farm, id: string): Promise<Record<string, unknown>> {
  const doc = await farm.repo.get('cycles', id)
  if (doc === null) {
    throw new Error(`missing cycles/${id}`)
  }
  return doc
}

describe('PATCH /cycles/:id refuses a batch that has been closed', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addChamber(farm, '2', 'GH02')
    await addCycleRow(farm, '5', { status: 'closed', setup_mode: 'new', greenhouse_id: '2' })
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses the patch on a closed batch with CYCLE_CLOSED and writes nothing', async () => {
    const res = await farm.request('PATCH', '/cycles/5', {
      body: { lot_number: 'لوت-9' },
      ifMatch: await readRev(farm, 'cycles', '5'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
    expect((await storedCycle(farm, '5'))['lot_number']).toBeNull()
  })

  it('refuses the same patch on an abandoned batch for the same reason', async () => {
    await addCycleRow(farm, '6', { status: 'abandoned', setup_mode: 'new', greenhouse_id: '2' })
    const res = await farm.request('PATCH', '/cycles/6', {
      body: { lot_number: 'لوت-9' },
      ifMatch: await readRev(farm, 'cycles', '6'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
  })

  it('applies the identical patch to a batch that is still active', async () => {
    // The control: the refusal above is about `status`, not about `lot_number` being unpatchable.
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { lot_number: 'لوت-9' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res)['lot_number']).toBe('لوت-9')
    expect((await storedCycle(farm, '4'))['lot_number']).toBe('لوت-9')
  })
})

describe('PATCH /cycles/:id cannot reassign the chamber', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addChamber(farm, '2', 'GH02')
  })

  afterEach(async () => {
    await farm.close()
  })

  /**
   * Which of the two does the product do? It **refuses**, and never ignores.
   * `api/routes/cycles.ts:50-51` deletes `greenhouse_id` from `PATCH_FIELDS`, so
   * `parseWriteBody` (`api/lib/crud.ts:211-214`) sees a field with no spec and throws
   * `VALIDATION_FAILED { field: 'greenhouse_id', reason: 'unknown field' }` → 400, before the
   * transaction opens. The stored row is asserted anyway, because the guarantee the PRD needs is
   * "the chamber did not move", not "the server said no". If the route ever starts to drop the
   * field silently, this test goes red and forces the contract to be restated on purpose.
   */
  it('refuses a generic patch that carries greenhouse_id and leaves the chamber unchanged', async () => {
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { greenhouse_id: '2' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(400)
    expect(errorCode(res)).toBe('VALIDATION_FAILED')
    expect(errorDetails(res)?.['field']).toBe('greenhouse_id')
    expect((await storedCycle(farm, '4'))['greenhouse_id']).toBe('1')
  })

  it('refuses the chamber reassignment even when it travels with a legal field', async () => {
    // One patch body, one guard: an allowed companion field must not smuggle the reassignment in.
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { greenhouse_id: '2', lot_number: 'لوت-7' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(400)
    expect((await storedCycle(farm, '4'))['greenhouse_id']).toBe('1')
    expect((await storedCycle(farm, '4'))['lot_number']).toBeNull()
  })
})

describe('PATCH /cycles/:id only backfills a phase on a migrated batch', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addChamber(farm, '2', 'GH02')
    await addCycleRow(farm, '6', { status: 'active', setup_mode: 'new', greenhouse_id: '2' })
  })

  afterEach(async () => {
    await farm.close()
  })

  it('refuses current_phase on a batch started in-app as FIELD_DERIVED', async () => {
    const res = await farm.request('PATCH', '/cycles/6', {
      body: { current_phase: 'casing' },
      ifMatch: await readRev(farm, 'cycles', '6'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('FIELD_DERIVED')
    expect(errorDetails(res)?.['field']).toBe('current_phase')
    expect((await storedCycle(farm, '6'))['current_phase']).toBe('incubation')
    // A phase the server refused must not leave a phase row behind either.
    expect(await rowsFor(farm, '6')).toHaveLength(0)
  })

  it('accepts current_phase on a migrated batch and appends one phase-history row', async () => {
    // Cycle 4 is seeded `setup_mode:'migrated'` at 'harvesting'; this is the half of the fix nobody
    // used to check — that the accepted backfill still lands in `chamber_phase_history`.
    expect(await rowsFor(farm, '4')).toHaveLength(0)
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { current_phase: 'casing' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(200)
    expect((await storedCycle(farm, '4'))['current_phase']).toBe('casing')
    const rows = await rowsFor(farm, '4')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['to_phase']).toBe('casing')
    expect(rows[0]?.['from_phase']).toBe('harvesting')
    expect(rows[0]?.['chamber_id']).toBe('1')
  })

  it('writes no phase-history row when the phase is patched to the value it already has', async () => {
    const res = await farm.request('PATCH', '/cycles/4', {
      body: { current_phase: 'harvesting' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(200)
    expect(await rowsFor(farm, '4')).toHaveLength(0)
  })
})

describe('a child record cannot be moved across the closed-cycle boundary', () => {
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addChamber(farm, '2', 'GH02')
    await addCycleRow(farm, '5', { status: 'closed', setup_mode: 'new', greenhouse_id: '2' })
    await addHarvestRow(farm, 'h-closed', '5')
    await addHarvestRow(farm, 'h-open', '4')
  })

  afterEach(async () => {
    await farm.close()
  })

  /**
   * P1-5's asymmetry. `api/lib/crud.ts:322-327` now checks `current[cycleField]` *and*
   * `patch[cycleField]`. Before the fix it checked `current[cycleField] ?? patch[cycleField]`, so
   * the destination was never looked at. These two `it`s are deliberately separate: the second one
   * is the assertion that dies when the destination check is deleted.
   */
  it('refuses to move a harvest out of a closed cycle', async () => {
    const res = await farm.request('PATCH', '/production/h-closed', {
      body: { cycle_id: '4' },
      ifMatch: await readRev(farm, 'production', 'h-closed'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
    expect((await farm.repo.get('production', 'h-closed'))?.['cycle_id']).toBe('5')
  })

  it('refuses to move a harvest into a closed cycle', async () => {
    const res = await farm.request('PATCH', '/production/h-open', {
      body: { cycle_id: '5' },
      ifMatch: await readRev(farm, 'production', 'h-open'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
    expect((await farm.repo.get('production', 'h-open'))?.['cycle_id']).toBe('4')
  })

  it('refuses to move a harvest onto a cycle that does not exist', async () => {
    const res = await farm.request('PATCH', '/production/h-open', {
      body: { cycle_id: '77' },
      ifMatch: await readRev(farm, 'production', 'h-open'),
    })
    expect(res.status).toBe(404)
    expect(errorCode(res)).toBe('NOT_FOUND')
  })

  it('moves a harvest between two open cycles', async () => {
    await addCycleRow(farm, '7', { status: 'active', setup_mode: 'new', greenhouse_id: '2' })
    const res = await farm.request('PATCH', '/production/h-open', {
      body: { cycle_id: '7' },
      ifMatch: await readRev(farm, 'production', 'h-open'),
    })
    expect(res.status).toBe(200)
    expect((await farm.repo.get('production', 'h-open'))?.['cycle_id']).toBe('7')
  })
})

describe('POST /cycles/:id/move owns the active-cycle map', () => {
  /**
   * REACHABILITY, stated honestly: the brief is right, this route is **dead to the SPA**.
   * `src/hooks/api.ts` posts `/cycles/:id/phase`, `/close` and `/amend` and never `/move`; a grep
   * for `/move` under `src/**` finds no call site, and no screen or component reads a `move` label.
   * The one trace of the intent is the audit-action string `move: 'نقل إلى صوبة أخرى'` at
   * `src/lib/i18n.ts:731` — but that block is `satisfies Record<AuditAction, string>`, i.e. the
   * Arabic name for the audit row this endpoint writes, not a button. So the schema reserves the
   * action and the UI never produces one: a farmer cannot reach the route today.
   *
   * The tests below stay anyway. The API ships the route (`api/routes/cycles.ts:272`),
   * `route-auth-table.test.ts` proves it is mounted and authenticated, and it is the *only* write
   * path that mutates `meta/active_cycles` besides create and close — so it needs a guard regardless
   * of who calls it. Treat this as an un-exercised surface, not as unexercised code you may skip.
   */
  let farm: Farm

  beforeEach(async () => {
    farm = await startFarm()
    await addChamber(farm, '2', 'GH02')
    await addChamber(farm, '3', 'GH03')
    // The guard doc is seeded by hand. Without it `assertNoActiveCycle` falls back to a query and
    // the test would pass even if `releaseActiveCycle` were deleted; with it, releasing the old
    // chamber is the only way the next create can succeed.
    await addRow(farm, 'meta', 'active_cycles', { by_greenhouse: { '1': '4', '2': '9' } })
    await addCycleRow(farm, '9', { status: 'active', setup_mode: 'new', greenhouse_id: '2' })
  })

  afterEach(async () => {
    await farm.close()
  })

  async function auditRows(farm: Farm, docId: string, action: string): Promise<Array<Record<string, unknown>>> {
    const page = await farm.repo.list('audit_log', {
      limit: 200,
      cursor: null,
      sortField: 'at',
      direction: 'asc',
      filters: [
        { field: 'collection', op: '==', value: 'cycles' },
        { field: 'doc_id', op: '==', value: docId },
        { field: 'action', op: '==', value: action },
      ],
      includeDeleted: false,
    })
    return page.data
  }

  it('refuses a move into a chamber that already holds an active batch', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: '2' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_ALREADY_ACTIVE')
    expect((await storedCycle(farm, '4'))['greenhouse_id']).toBe('1')
    expect(await auditRows(farm, '4', 'move')).toHaveLength(0)
  })

  it('refuses a move of a batch that is already closed', async () => {
    await addCycleRow(farm, '5', { status: 'closed', setup_mode: 'new', greenhouse_id: '3' })
    const res = await farm.request('POST', '/cycles/5/move', {
      body: { greenhouse_id: '3' },
      ifMatch: await readRev(farm, 'cycles', '5'),
    })
    expect(res.status).toBe(409)
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
  })

  it('refuses a move to a chamber that does not exist', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: '42' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(404)
    expect(errorCode(res)).toBe('NOT_FOUND')
    expect((await storedCycle(farm, '4'))['greenhouse_id']).toBe('1')
  })

  it('lets a batch move to a free chamber, records exactly one audit row and reports the change', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: '3', reason: 'إصلاح صوبة' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(200)
    expect(data<Record<string, unknown>>(res)['greenhouse_id']).toBe('3')
    const rows = await auditRows(farm, '4', 'move')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['changes']).toMatchObject({
      greenhouse_id: { from: '1', to: '3' },
    })
  })

  it('releases the old chamber so a new batch can be started there', async () => {
    const moved = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: '3' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(moved.status).toBe(200)
    const guard = await farm.repo.get('meta', 'active_cycles')
    expect((guard?.['by_greenhouse'] as Record<string, string>)['1']).toBeUndefined()

    const started = await farm.request('POST', '/cycles', {
      body: {
        cycle_number: 'دورة جديدة',
        variety_id: '1',
        greenhouse_id: '1',
        start_date: '2026-07-18',
        setup_mode: 'new',
      },
      headers: { 'idempotency-key': 'move-releases-old-chamber' },
    })
    // The claim this guards: a move that updates the cycle row but not `meta/active_cycles` leaves
    // chamber 1 permanently occupied, and R9 (one active batch per chamber) is enforced off a lie.
    expect(started.status).toBe(201)
    expect(data<Record<string, unknown>>(started)['greenhouse_id']).toBe('1')
  })

  it('answers a no-op move to the same chamber without touching the audit trail', async () => {
    const res = await farm.request('POST', '/cycles/4/move', {
      body: { greenhouse_id: '1' },
      ifMatch: await readRev(farm, 'cycles', '4'),
    })
    expect(res.status).toBe(200)
    expect((await storedCycle(farm, '4'))['greenhouse_id']).toBe('1')
    expect(await auditRows(farm, '4', 'move')).toHaveLength(0)
  })
})
