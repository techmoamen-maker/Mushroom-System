import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  data,
  describeResult,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/determinism-gate.test.ts`, case for case.
 *
 * PLAN-backend.md:881 and the frozen-clock pattern make "same input, same bytes" a rule rather than
 * a hope. This file ratchets it: wall-clock reads are confined to a documented allow-set, so any
 * reader outside the set fails the suite instead of silently passing.
 *
 * PORT DELTA — scan target and documented allow-list:
 *   - p8 scans `api` and `src/lib/data`; this port scans `convex/` (the Convex source tree),
 *     excluding `convex/_generated` (generated server/client bindings) and `*.test.ts`.
 *   - `convex-test` pins `Date` inside each transaction, but Convex source still *calls* the wall
 *     clock to stamp `created_at`/`updated_at`, to bound idempotency and auth windows, and to
 *     bucket telemetry. Those call sites are the documented allow-set, written down with their
 *     counts (`Date.now()` + `new Date()` occurrences per file, comments stripped), so a new reader
 *     fails the suite.
 *
 * Documented wall-clock readers in `convex/`:
 *   convex/admin_ops.ts: 6, convex/auth.ts: 2, convex/auth_node.ts: 2,
 *   convex/cycles_ops.ts: 1, convex/data.ts: 5, convex/finance_ops.ts: 1, convex/http.ts: 2,
 *   convex/inventory_ops.ts: 5, convex/lib/guards.ts: 3, convex/lib/idempotency.ts: 1,
 *   convex/production_ops.ts: 1, convex/reports_ops.ts: 4, convex/sales_ops.ts: 5,
 *   convex/telemetry_ops.ts: 11
 */

const CLOCK_READERS: Record<string, number> = {
  'convex/admin_ops.ts': 6,
  'convex/auth.ts': 2,
  'convex/auth_node.ts': 2,
  'convex/cycles_ops.ts': 1,
  'convex/data.ts': 5,
  'convex/finance_ops.ts': 1,
  'convex/http.ts': 2,
  'convex/inventory_ops.ts': 5,
  'convex/lib/guards.ts': 3,
  'convex/lib/idempotency.ts': 1,
  'convex/production_ops.ts': 1,
  'convex/reports_ops.ts': 4,
  'convex/sales_ops.ts': 5,
  'convex/telemetry_ops.ts': 11,
}

const SCANNED_DIRS = ['convex']

function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  const root = process.cwd()
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative))) {
      if (entry === '_generated') {
        continue
      }
      const full = join(root, relative, entry)
      const rel = `${relative}/${entry}`
      if (statSync(full).isDirectory()) {
        walk(rel)
      } else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) {
        out.push(rel)
      }
    }
  }
  walk(dir)
  return out
}

function clockReads(dir: string): Record<string, number> {
  const found: Record<string, number> = {}
  for (const file of sourceFiles(dir)) {
    const source = codeOnly(readFileSync(join(process.cwd(), file), 'utf8'))
    const count =
      (source.match(/Date\.now\(\)/g) ?? []).length +
      (source.match(/new Date\(\s*\)/g) ?? []).length
    if (count > 0) {
      found[file] = count
    }
  }
  return found
}

describe('the clock is injected, not read', () => {
  it('keeps wall-clock reads inside the written-down set, at the written-down count', () => {
    const found: Record<string, number> = {}
    for (const dir of SCANNED_DIRS) {
      Object.assign(found, clockReads(dir))
    }
    expect(Object.keys(found).sort()).toEqual(Object.keys(CLOCK_READERS).sort())
    for (const [file, allowed] of Object.entries(CLOCK_READERS)) {
      expect(
        found[file] ?? 0,
        `${file} reads the clock ${String(found[file] ?? 0)}×`,
      ).toBeLessThanOrEqual(allowed)
    }
  })
})

describe('a frozen server answers the same way twice', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('returns byte-identical bodies for the same read, twice over', async () => {
    const routes = [
      '/cycles/4/report/pl',
      '/cycles/4/report/performance',
      '/inventory-items?limit=50',
    ]
    for (const route of routes) {
      const first = await farm.get(route)
      const second = await farm.get(route)
      expect(first.status, route).toBe(200)
      // Not a cache: each call is its own correlation id, so these are two independent passes.
      expect(first.headers.get('x-correlation-id')).not.toBe(second.headers.get('x-correlation-id'))
      expect(JSON.stringify(second.body), route).toBe(JSON.stringify(first.body))
    }
  })

  it('answers the same keyset walk with the same rows, twice over', async () => {
    // Four seeded-through-API rows minimum, so an unstable sort or a cursor that re-reads its own
    // last row has something to trip on.
    for (let index = 1; index <= 4; index += 1) {
      const created = await farm.post('/inventory-items', {
        name: `صنف مشي ${index}`,
        category: 'compost',
        base_unit: 'kg',
        safety_stock_qty: 0,
        default_unit_cost_piastres: 0,
        is_active: true,
      })
      expect(created.status, describeResult(created)).toBe(201)
    }

    const walk = async (): Promise<string[]> => {
      const ids: string[] = []
      let cursor: string | null = null
      for (let page = 0; page < 5; page += 1) {
        const res = await farm.get(
          `/inventory-items?limit=2${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
        )
        expect(res.status).toBe(200)
        const envelope = data<{ id: string }[]>(res)
        ids.push(...envelope.map((row) => row.id))
        cursor = (res.body['next_cursor'] as string | null) ?? null
        if (cursor === null) {
          return ids
        }
      }
      throw new Error('keyset walk did not terminate in five pages')
    }
    const first = await walk()
    expect(first.length).toBeGreaterThan(1)
    expect(new Set(first).size, 'a cursor must not re-serve the row it stopped at').toBe(first.length)
    expect(await walk()).toEqual(first)
  })
})
