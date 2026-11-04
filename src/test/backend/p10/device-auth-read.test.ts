import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { planRead } from '../../../../convex/lib/index_plan'
import { ApiError } from '../../../../convex/lib/errors'
import { authenticateDevice, hashDeviceKey } from '../../../../convex/lib/device_auth'
import type { GenericDb } from '../../../../convex/lib/db'

/**
 * The read behind every anonymous ingest request. `convex/lib/device_auth.ts:65` used to answer it with
 * `db.query('devices').take(4000)` and a linear `find`, so the table walk grew with the farm and a
 * 4001st sensor could not authenticate at all — a bounded scan is a page size wearing a perf hat.
 * `api/lib/device-auth.ts:53-63` never had that problem: it asked Firestore for
 * `key_hash == presented AND is_active == true`, one row back.
 *
 * This file pins the two halves of the fix, and only the halves that a probe database can see:
 * 1. the read goes through the `by_key_hash` index the schema now declares, and it reads only the rows
 *    sharing that hash — the table is never walked;
 * 2. the row-state narrowing survived the move. `is_active` and `deleted_at` are no longer in the range,
 *    so a stale row must be refused by the predicate in `authenticateDevice`, not by the index.
 *
 * The probe is a hand-written `GenericDb`, the same shape `indexed-reads.test.ts` uses for the list
 * reads: it serves an index range over an array, counts every document it hands back, and records
 * whether a caller asked for a range at all. Nothing here runs `convex-test`, because the thing under
 * test is which documents the read touches, and that is invisible to an in-memory deployment that answers
 * either way.
 */

const PEPPER = 'probe-pepper-0123456789abcdef'
/** One more device than the Express page limit that made the original bug famous, so "the last one" is
 * genuinely the last of a long table rather than the third row of a fixture. */
const FARM_SIZE = 201

interface ProbeRow extends Record<string, unknown> {
  id: string
  _id: string
  _creationTime: number
  key_hash: string | null
  is_active: boolean
  deleted_at: string | null
}

class RangeProbe {
  private readonly terms: Array<{ field: string; value: unknown }> = []
  private restricted = false

  constructor(
    private readonly db: DeviceProbeDb,
    private readonly table: string,
  ) {}

  eq(field: string, value: unknown): this {
    this.terms.push({ field, value })
    this.restricted = true
    return this
  }

  /** How many equalities the caller pushed into the range. */
  termCount(): number {
    return this.terms.length
  }

  /** The rows this probe would answer with: every row, or only the ones the pushed equalities match. */
  selected(): ProbeRow[] {
    const rows = this.db.rowsOf(this.table)
    if (this.terms.length === 0) {
      return rows
    }
    return rows.filter((row) =>
      this.terms.every((term) => row[term.field] === term.value),
    )
  }

  async take(limit: number): Promise<ProbeRow[]> {
    const rows = this.selected().slice(0, limit)
    this.db.count(rows.length, this.restricted)
    return rows
  }

  [Symbol.asyncIterator](): AsyncIterator<ProbeRow> {
    const rows = this.selected()
    this.db.count(rows.length, this.restricted)
    let at = 0
    return {
      async next(): Promise<IteratorResult<ProbeRow>> {
        if (at >= rows.length) {
          return { done: true, value: undefined }
        }
        const row = rows[at] as ProbeRow
        at += 1
        return { done: false, value: row }
      },
    }
  }
}

class DeviceProbeDb implements GenericDb {
  documentsRead = 0
  /** Reads that asked no range of the index: the whole table, walked. */
  unrestrictedReads = 0
  indexRequests: Array<{ table: string; index: string; terms: number }> = []

  constructor(private readonly tables: Map<string, ProbeRow[]>) {}

  get [Symbol.toStringTag](): string {
    return 'DeviceProbeDb'
  }

  rowsOf(table: string): ProbeRow[] {
    return this.tables.get(table) ?? []
  }

  count(n: number, restricted: boolean): void {
    this.documentsRead += n
    if (!restricted) {
      this.unrestrictedReads += 1
    }
  }

  recordRange(table: string, index: string, terms: number): void {
    this.indexRequests.push({ table, index, terms })
  }

  query(table: string): RangeProbe {
    return new RangeProbe(this, table)
  }

  async get(): Promise<never> {
    throw new Error('DeviceProbeDb.get is not used by the read under test')
  }

  async insert(): Promise<never> {
    throw new Error('DeviceProbeDb is read-only')
  }

  async patch(): Promise<never> {
    throw new Error('DeviceProbeDb is read-only')
  }

  async delete(): Promise<never> {
    throw new Error('DeviceProbeDb is read-only')
  }
}

/** `db.query(t).withIndex(name, range)` — the call `rowsForFilters` makes, served over an array. */
function indexable(db: DeviceProbeDb): DeviceProbeDb {
  const original = db.query.bind(db)
  db.query = (table: string) => {
    const probe = original(table)
    return Object.assign(probe, {
      withIndex(name: string, build: (q: RangeProbe) => RangeProbe): RangeProbe {
        const fresh = new RangeProbe(db, table)
        const ranged = build(fresh)
        db.recordRange(table, name, ranged.termCount())
        return ranged
      },
    })
  }
  return db
}

function deviceRow(index: number, keyHash: string, state: 'live' | 'inactive' | 'deleted' = 'live'): ProbeRow {
  return {
    id: `d${String(index)}`,
    _id: `d${String(index)}`,
    _creationTime: 1_700_000_000_000 + index,
    chamber_id: `c${String(index)}`,
    name: `حساس-${String(index)}`,
    key_hash: keyHash,
    is_active: state !== 'inactive',
    deleted_at: state === 'deleted' ? '2026-07-01T00:00:00.001Z' : null,
    created_at: '2026-06-01T00:00:00.001Z',
    updated_at: '2026-06-01T00:00:00.001Z',
  }
}

/** A farm of `FARM_SIZE` probes, each with its own key, the way `POST /devices` would have made them. */
function farm(): { db: DeviceProbeDb; keys: string[] } {
  const keys: string[] = []
  const rows: ProbeRow[] = []
  for (let index = 1; index <= FARM_SIZE; index += 1) {
    const key = `device-key-${String(index)}`
    keys.push(key)
    rows.push(deviceRow(index, hashDeviceKey(key, PEPPER)))
  }
  return { db: indexable(new DeviceProbeDb(new Map([['devices', rows]]))), keys }
}

function codeOf(fn: () => Promise<unknown>): Promise<string> {
  return fn().then(
    () => 'RESOLVED',
    (err: unknown) => (err instanceof ApiError ? err.code : `THREW:${String(err)}`),
  )
}

beforeEach(() => {
  vi.stubEnv('DEVICE_KEY_PEPPER', PEPPER)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the device lookup reads by key, not by farm size', () => {
  it('authenticates the last probe of a long table through the index', async () => {
    const { db, keys } = farm()
    const last = keys[FARM_SIZE - 1] as string

    const device = await authenticateDevice(db, last)

    expect(device['id']).toBe(`d${String(FARM_SIZE)}`)
    // The shape of the read is the point: one index request, on the index the schema declares, and the
    // documents it touched are the rows sharing that hash — not the table.
    expect(db.indexRequests).toEqual([{ table: 'devices', index: 'by_key_hash', terms: 1 }])
    expect(db.documentsRead).toBe(1)
    expect(db.unrestrictedReads).toBe(0)
  })

  it('refuses a probe whose row is switched off, though the index still finds it', async () => {
    const { db, keys } = farm()
    const rows = db.rowsOf('devices')
    const target = keys[7] as string
    rows[7] = deviceRow(8, hashDeviceKey(target, PEPPER), 'inactive')

    await expect(codeOf(() => authenticateDevice(db, target))).resolves.toBe('DEVICE_UNAUTHORIZED')
    expect(db.unrestrictedReads).toBe(0)
  })

  it('refuses a probe whose row is soft-deleted, and does not walk the table to learn that', async () => {
    const { db, keys } = farm()
    const rows = db.rowsOf('devices')
    const target = keys[11] as string
    rows[11] = deviceRow(12, hashDeviceKey(target, PEPPER), 'deleted')

    await expect(codeOf(() => authenticateDevice(db, target))).resolves.toBe('DEVICE_UNAUTHORIZED')
    expect(db.unrestrictedReads).toBe(0)
  })

  it('refuses a key the farm does not own after reading nothing but its own hash', async () => {
    const { db } = farm()

    await expect(codeOf(() => authenticateDevice(db, 'device-key-nobody'))).resolves.toBe(
      'DEVICE_UNAUTHORIZED',
    )
    expect(db.documentsRead).toBe(0)
    expect(db.unrestrictedReads).toBe(0)
  })

  it('reads no table at all when the key is missing, so a probe cannot probe for free', async () => {
    const { db } = farm()

    for (const presented of ['', '   ', null]) {
      await expect(codeOf(() => authenticateDevice(db, presented))).resolves.toBe('DEVICE_UNAUTHORIZED')
    }
    expect(db.documentsRead).toBe(0)
  })
})

describe('the index this read depends on is the schema\'s own', () => {
  it('the planner sends a key_hash equality to by_key_hash', () => {
    // Not a restatement of the read: this is what makes the case above fail if someone drops the index
    // from `convex/schema.ts`. Without it `rowsForFilters` silently takes its scan branch, the answers
    // stay right, and the farm-size bug comes back wearing a `take()`.
    const plan = planRead('devices', [{ field: 'key_hash', op: '==', value: 'a'.repeat(64) }])
    expect(plan.kind).toBe('index')
    if (plan.kind === 'index') {
      expect(plan.index).toBe('by_key_hash')
      expect(plan.terms).toEqual([{ field: 'key_hash', op: 'eq', value: 'a'.repeat(64) }])
      expect(plan.residual).toEqual([])
    }
  })
})
