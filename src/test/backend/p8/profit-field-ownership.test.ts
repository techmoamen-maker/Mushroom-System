import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { addCycle4Costs, addRow, data, startFarm, type Farm } from './farm-harness'

/**
 * P1-10, decided by the owner on 2026-11-03 (option 3, REVIEW-REPORT.md §13.5): the app computed
 * "profit" twice from two different cost sets — the cycle P&L absorbs rent, depreciation, utilities,
 * labour and stock issues (`api/lib/cost-engine.ts:pnl`), while `/dashboard/kpis` subtracts only the
 * approved expense ledger. Both answers are wanted (PRD §14.3 vs §14.1), so the window is called a
 * **margin** and `net_profit_piastres` is left to the P&L alone.
 *
 * Three things are pinned here:
 * 1. the window body carries no key containing `profit`, at any depth — the ambiguous name is gone;
 * 2. the two surfaces agree on the cost they share: the same approved `maintenance` ledger row
 *    counts 70 000 in both, once each (PRD §14.1 "إجمالي المصروفات = مجموع expenses");
 * 3. across the whole `api/` tree the only profit-shaped response key is `net_profit_piastres`, and
 *    it is computed exactly once — in `pnl()` — and everywhere else forwarded untouched.
 *
 * Oracle arithmetic: `scripts/seed.ts` creates no `expenses` rows at all, so the single approved row
 * added below is the whole expense figure for the July window, and the pending copy proves the
 * approved-only rule both surfaces share (INV-9).
 */

const JULY = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.000Z' }
const MAINTENANCE_PIASTRES = 70000

function expenseRow(status: string): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'maintenance',
    allocated_from: 'direct',
    amount_piastres: MAINTENANCE_PIASTRES,
    occurred_at: '2026-07-18T09:00:00.000Z',
    payment_method: 'cash',
    status,
    petty_cash_id: null,
    supplier_id: null,
    approved_by: status === 'approved' ? '1' : null,
    approved_at: status === 'approved' ? '2026-07-18T10:00:00.000Z' : null,
    note: 'profit-ownership',
    receipt_url: null,
  }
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

const API_SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git'])

function apiSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (API_SKIP_DIRS.has(entry)) {
      continue
    }
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...apiSourceFiles(full))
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

function profitKeyLines(): ProfitKeyLine[] {
  const findings: ProfitKeyLine[] = []
  for (const file of apiSourceFiles('api')) {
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

describe('the window margin and the P&L profit are two named things', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addCycle4Costs(farm)
    await addRow(farm, 'expenses', 'mnt-approved', expenseRow('approved'))
    await addRow(farm, 'expenses', 'mnt-pending', expenseRow('pending'))
  })

  afterAll(async () => {
    await farm.close()
  })

  it('answers the window with a margin and no profit key anywhere in the body', async () => {
    const res = await farm.get(`/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const body = data<Record<string, unknown>>(res)
    expect(Object.keys(body)).toContain('margin_piastres')
    expect(keysAtEveryDepth(body).filter((key) => key.includes('profit'))).toEqual([])
    expect(body['expenses_piastres']).toBe(MAINTENANCE_PIASTRES)
  })

  it('counts that one approved maintenance row once on both surfaces', async () => {
    const kpis = data<{ expenses_piastres: number }>(
      await farm.get(`/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`),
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
    const window = data<{ cycles: Array<Record<string, unknown>> }>(
      await farm.get(`/dashboard/kpis?from=${JULY.from}&to=${JULY.to}`),
    )
    const cycleRow = window.cycles.find((row) => row['cycle_id'] === '4')
    expect(cycleRow, 'the window must still name the cycle it counts').toBeDefined()
    expect(Object.keys(cycleRow ?? {})).toContain('margin_piastres')
    expect(Object.keys(cycleRow ?? {})).not.toContain('profit_piastres')
  })
})

describe('the profit key has one owner in the API source', () => {
  it('names only net_profit_piastres, computed once by pnl() and forwarded everywhere else', () => {
    const findings = profitKeyLines()
    expect(findings.length).toBeGreaterThan(0)
    const keyOf = (text: string): string =>
      /^\s*([A-Za-z0-9_]*profit[A-Za-z0-9_]*)\s*:/.exec(text)?.[1] ?? ''
    expect([...new Set(findings.map((finding) => keyOf(finding.text)))]).toEqual([
      'net_profit_piastres',
    ])
    const outsideEngine = findings.filter((finding) => !finding.where.startsWith('api/lib/cost-engine.ts'))
    for (const finding of outsideEngine) {
      expect(finding.text, `${finding.where} invents a second profit`).toBe(
        'net_profit_piastres: result.net_profit_piastres,',
      )
    }
    expect(findings.filter((finding) => finding.text.includes('input.sales - totalCost'))).toHaveLength(1)
  })
})
