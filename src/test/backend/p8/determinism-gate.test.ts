import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addCycle4Costs, data, startFarm, type Farm } from './farm-harness'

/**
 * `PLAN-backend.md:881` and the frozen-clock pattern make "the same input, twice, gives the same
 * bytes" a rule rather than a hope, and §9 of TEST-PLAN names the sites that still read the wall
 * clock instead of `ctx.now()`. A ratchet is used rather than a claim: the set of files allowed to
 * read the clock is written down, a new reader fails the suite, and zeroing a file out means
 * deleting its line — the scan goes red until it does.
 *
 * The second test is the behaviour the scan exists to protect: two reads of the same report, on the
 * same frozen server, return byte-identical bodies.
 */

const ROOT = process.cwd()

/**
 * One line per file, one reason per line. `logger` stamps a log record, not business data; the three
 * `repo` defaults are the fallback clock that tests override; `api-client`/`outbox` mint an
 * idempotency key when `crypto.randomUUID` is absent. `api/routes/sales.ts` no longer has a line:
 * payment and return ids are UUIDs, so a frozen sequence is reproducible byte for byte.
 */
const CLOCK_READERS: Record<string, number> = {
  'api/lib/context.ts': 1,
  'api/lib/logger.ts': 1,
  'api/lib/repo/firestore.ts': 1,
  'api/lib/repo/memory.ts': 1,
  'api/lib/repo/sqlite.ts': 1,
  'src/lib/data/api-client.ts': 1,
  'src/lib/data/deviceSession.ts': 2,
  'src/lib/data/outbox.ts': 4,
}

const SCANNED_DIRS = ['api', 'src/lib/data']

function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function clockReads(dir: string): Record<string, number> {
  const found: Record<string, number> = {}
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(ROOT, relative))) {
      if (entry === 'node_modules' || entry === 'dist') {
        continue
      }
      const full = join(ROOT, relative, entry)
      const rel = `${relative}/${entry}`
      if (statSync(full).isDirectory()) {
        walk(rel)
      } else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) {
        const source = codeOnly(readFileSync(full, 'utf8'))
        const count =
          (source.match(/Date\.now\(\)/g) ?? []).length + (source.match(/new Date\(\s*\)/g) ?? []).length
        if (count > 0) {
          found[rel] = count
        }
      }
    }
  }
  walk(dir)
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
      expect(found[file] ?? 0, `${file} reads the clock ${String(found[file] ?? 0)}×`).toBeLessThanOrEqual(allowed)
    }
    // Both former DEFECT lines are gone: sales ids are UUIDs, and the Firestore adapter stamps
    // created_at/updated_at/deleted_at from the injected clock (`FirestoreRepoOptions.now`).
  })
})

describe('a frozen server answers the same way twice', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addCycle4Costs(farm)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('returns byte-identical bodies for the same read, twice over', async () => {
    const routes = ['/cycles/4/report/pl', '/cycles/4/report/performance', '/inventory-items?limit=50']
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
    // Two seeded rows minimum, so an unstable sort or a cursor that re-reads its own last row has
    // something to trip on.
    const walk = async (): Promise<string[]> => {
      const ids: string[] = []
      let cursor: string | null = null
      for (let page = 0; page < 5; page += 1) {
        const res = await farm.get(
          `/users?limit=2${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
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
