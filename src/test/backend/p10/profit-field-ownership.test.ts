import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  addCycle4Costs,
  data,
  describeResult,
  maintenanceExpense,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/profit-field-ownership.test.ts` (fix #2:
 * `convex/reports_ops.ts:472`).
 *
 * The dashboard window subtracts only the approved expense ledger; the cycle P&L absorbs rent,
 * depreciation, utilities, labour and stock issues. Both answers are wanted, so the window figure is
 * keyed `margin_piastres` and `net_profit_piastres` belongs to the P&L family alone. Three things are
 * pinned here, in the same shape as the Express oracle:
 * 1. the `/dashboard/kpis` body carries no key containing `profit`, at any depth;
 * 2. the two surfaces agree on the cost they share — the same approved `maintenance` ledger row counts
 *    70 000 in both, once;
 * 3. across the whole `convex/` tree the only profit-shaped response key is `net_profit_piastres`,
 *    computed exactly once (in `convex/lib/cost_engine.ts`) and forwarded untouched everywhere else.
 *
 * Oracle arithmetic: `convex/seed.ts` creates no `expenses` rows at all, so the single approved row
 * added below is the whole expense figure for the July window. There are no `transactions` either, so
 * the window revenue is 0 and the margin is hand-computable as `0 − 70 000 = −70 000`. The pending
 * copy proves the approved-only rule both surfaces share (INV-9).
 */

const JULY = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.000Z' }
const MAINTENANCE_PIASTRES = 70000
const PENDING_PIASTRES = 50000
/** `net_weight_g` of the one grade-A harvest `addCycle4Costs` records. */
const HARVEST_NET_G = 1234567

function windowPath(): string {
  return `/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`
}

function keysAtEveryDepth(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      keysAtEveryDepth(item, found)
    }
    return found
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      found.push(key)
      keysAtEveryDepth(nested, found)
    }
  }
  return found
}

const CONVEX_SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', '_generated'])

function convexSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (CONVEX_SKIP_DIRS.has(entry)) {
      continue
    }
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...convexSourceFiles(full))
    } else if (full.endsWith('.ts')) {
      out.push(full)
    }
  }
  return out
}

interface ProfitKeyLine {
  where: string
  text: string
}

/** Every line in `convex/` that declares a response key whose name contains `profit`. */
function profitKeyLines(): ProfitKeyLine[] {
  const findings: ProfitKeyLine[] = []
  for (const file of convexSourceFiles('convex')) {
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((text, index) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(text)) {
        return
      }
      if (/^\s*[A-Za-z0-9_]*profit[A-Za-z0-9_]*\s*:/.test(text)) {
        findings.push({ where: `${file}:${index + 1}`, text: text.trim() })
      }
    })
  }
  return findings
}

describe('the Convex window margin and the P&L profit are two named things', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)
    const toApprove = await farm.post(
      '/expenses',
      maintenanceExpense(MAINTENANCE_PIASTRES, 'pending_approval', 'profit-ownership'),
    )
    expect(toApprove.status, describeResult(toApprove)).toBe(201)
    const approved = await farm.post(
      `/expenses/${data<{ id: string }>(toApprove).id}/approve`,
      { decision: 'approve' },
    )
    expect(approved.status, describeResult(approved)).toBe(200)
    const pending = await farm.post(
      '/expenses',
      maintenanceExpense(PENDING_PIASTRES, 'pending_approval', 'profit-ownership-pending'),
    )
    expect(pending.status, describeResult(pending)).toBe(201)
  })

  afterAll(async () => {
    await farm.close()
  })

  it('answers the window with a margin and no profit key anywhere in the body', async () => {
    const res = await farm.get(windowPath())
    expect(res.status, describeResult(res)).toBe(200)
    const body = data<Record<string, unknown>>(res)
    expect(Object.keys(body)).toContain('margin_piastres')
    expect(keysAtEveryDepth(body).filter((key) => key.includes('profit'))).toEqual([])
    expect(body['expenses_piastres']).toBe(MAINTENANCE_PIASTRES)
    expect(body['revenue_piastres']).toBe(0)
    expect(body['margin_piastres']).toBe(0 - MAINTENANCE_PIASTRES)
    expect(body['net_weight_g']).toBe(HARVEST_NET_G)
  })

  it('counts that one approved maintenance row once on both surfaces', async () => {
    const kpis = data<{ expenses_piastres: number; margin_piastres: number }>(
      await farm.get(windowPath()),
    )
    const pl = data<{ pools: Record<string, number>; net_profit_piastres: number }>(
      await farm.get('/cycles/4/report/pl'),
    )
    expect(pl.pools['maintenance']).toBe(MAINTENANCE_PIASTRES)
    expect(pl.pools['maintenance']).toBe(kpis.expenses_piastres)
    expect(pl.net_profit_piastres).toBeTypeOf('number')
  })

  it('leaves net_profit_piastres to the P&L family alone', async () => {
    const pl = data<Record<string, unknown>>(await farm.get('/cycles/4/report/pl'))
    const performance = data<Record<string, unknown>>(await farm.get('/cycles/4/report/performance'))
    expect(Object.keys(pl)).toContain('net_profit_piastres')
    expect(Object.keys(performance)).toContain('net_profit_piastres')
    const window = data<{ cycles: Array<Record<string, unknown>> }>(await farm.get(windowPath()))
    expect(window.cycles, 'one cycle carries costs in this window').toHaveLength(1)
    const cycleRow = window.cycles.find((row) => row['cycle_id'] === '4')
    expect(cycleRow, 'the window must still name the cycle it counts').toBeDefined()
    expect(Object.keys(cycleRow ?? {})).toContain('margin_piastres')
    expect(Object.keys(cycleRow ?? {})).not.toContain('profit_piastres')
    expect(cycleRow?.['margin_piastres']).toBe(0 - MAINTENANCE_PIASTRES)
  })
})

describe('the profit key has one owner in the Convex source', () => {
  it('names only net_profit_piastres, computed once by pnl() and forwarded everywhere else', () => {
    const findings = profitKeyLines()
    expect(findings.length).toBeGreaterThan(0)
    const keyOf = (text: string): string =>
      /^\s*([A-Za-z0-9_]*profit[A-Za-z0-9_]*)\s*:/.exec(text)?.[1] ?? ''
    expect([...new Set(findings.map((finding) => keyOf(finding.text)))]).toEqual([
      'net_profit_piastres',
    ])
    const outsideEngine = findings.filter(
      (finding) => !finding.where.startsWith('convex/lib/cost_engine.ts'),
    )
    for (const finding of outsideEngine) {
      expect(finding.text, `${finding.where} invents a second profit`).toBe(
        'net_profit_piastres: result.net_profit_piastres,',
      )
    }
    expect(findings.filter((finding) => finding.text.includes('input.sales - totalCost'))).toHaveLength(
      1,
    )
  })

  it('names the window figure margin_piastres in the reports module', () => {
    const source = readFileSync('convex/reports_ops.ts', 'utf8')
    expect(source.split('\n').filter((line) => /^\s*margin_piastres:/.test(line))).toHaveLength(2)
  })
})
