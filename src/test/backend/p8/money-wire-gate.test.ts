import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCycle4Costs,
  addRow,
  addWholesaleCustomer,
  data,
  startFarm,
  type Farm,
} from './farm-harness'

/**
 * INV-7 «الفلوس بمنطق صارم — وحدات صغرى صحيحة أو نص عشري، لا `float`» is guarded on the client
 * only: `src/test/ui/rtl-gate.test.ts:15,42-44` excludes `api/` from its FLOAT_MONEY scan, and
 * `src/test/backend/p7/grep-gate.test.ts` bans other things but not float money. So nothing in the
 * repository stopped a report route from writing `amount / 1000` into a response — the one place a
 * fractional piastre could reach a farmer's P&L.
 *
 * These three rules close that hole. The first two are absolute (a probe over every TypeScript file
 * under `api/` found zero violations, so no ratchet constant is needed and none is invented). The
 * third is the same rule read off the wire rather than off the source.
 *
 * Recorded deviation, not asserted: `PLAN-backend.md:890` asks money to travel as a *decimal string*
 * and `isMoneyString`/`toMoneyString` (`api/lib/money.ts:3-9`) are dead outside their own unit test —
 * money ships as JSON numbers. `PLAN-frontend.md:482` (D-7) already accepts integer piastres, so this
 * gate pins the safety floor (integral, exact, within 2^53) and leaves the encoding to the backend
 * lead.
 */

const ROOT = process.cwd()

/** Money and quantity fields, by the names the schema gives them (`prd.md` glossary, group-*.ts). */
const MONEY_FIELD = /_piastres$|_g$|_milli$|_bp$/
const MONEY_IN_LINE = /_piastres\b|_g\b|_milli\b|_bp\b/
const FLOAT_MONEY = /parseFloat\s*\(|\.toFixed\s*\(|Intl\.NumberFormat|toLocaleString/
const OFF_BAND_ROUNDING = /Math\.(?:round|floor|ceil|trunc)/
// Scaling a money or quantity field by a literal is only legal inside `divRound`. The pattern is
// assembled here so the comment above it cannot contain the comment terminator.
const RAW_SCALE = new RegExp('[*/]\\s*[0-9][0-9_]*')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(join(ROOT, dir))) {
    if (entry === 'node_modules' || entry === 'dist') {
      continue
    }
    const full = join(ROOT, dir, entry)
    const rel = `${dir}/${entry}`
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(rel))
    } else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) {
      out.push(rel)
    }
  }
  return out
}

/** Comments carry prose about money, not money code — the same strip `rtl-gate` uses. */
function codeOnly(source: string): string[] {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .split('\n')
}

function moneyLines(test: (line: string) => boolean): string[] {
  const hits: string[] = []
  for (const file of sourceFiles('api')) {
    codeOnly(readFileSync(join(ROOT, file), 'utf8')).forEach((line, index) => {
      if (MONEY_IN_LINE.test(line) && test(line)) {
        hits.push(`${file}:${String(index + 1)} ${line.trim()}`)
      }
    })
  }
  return hits
}

interface MoneyValue {
  path: string
  value: number
}

function collectMoney(node: unknown, path: string, into: MoneyValue[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => collectMoney(item, `${path}[${String(index)}]`, into))
    return
  }
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'number' && MONEY_FIELD.test(key)) {
        into.push({ path: `${path}.${key}`, value })
      }
      collectMoney(value, `${path}.${key}`, into)
    }
  }
}

function keyOf(item: MoneyValue): string {
  return item.path.slice(item.path.lastIndexOf('.') + 1)
}

describe('no float reaches a money field in the API', () => {
  it('never parses, formats or floats a piastre, gram, milli or basis point', () => {
    const found = moneyLines((line) => FLOAT_MONEY.test(line))
    expect(found, found.join('\n')).toEqual([])
  })

  it('never rounds a money field outside divRound', () => {
    // `api/lib/div-round.ts:1-13` is the repo's single rounding rule (half-up away from zero,
    // BigInt). A `Math.round` on a `_piastres` line would be a second, different rule.
    const found = moneyLines((line) => OFF_BAND_ROUNDING.test(line))
    expect(found, found.join('\n')).toEqual([])
  })

  it('never scales a money field by a literal outside divRound', () => {
    const found = moneyLines((line) => RAW_SCALE.test(line) && !line.includes('divRound'))
    expect(found, found.join('\n')).toEqual([])
  })
})

describe('money arrives integral on the wire', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    await addWholesaleCustomer(farm)
    await addCycle4Costs(farm)
    // One issued invoice and one line, so the money the walk inspects includes revenue and not
    // only cost: `divRound(1 000 000 × 2 000 ÷ 1 000)` = 2 000 000 piastres.
    await addRow(farm, 'invoices', 'inv1', {
      customer_id: '1',
      issued_at: '2026-07-18T09:00:00.000Z',
      due_date: '2026-08-18',
      payment_terms_days: 30,
      dispatch_note_no: null,
      notes: null,
      status: 'issued',
    })
    await addRow(farm, 'transactions', 't1', {
      invoice_id: 'inv1',
      customer_id: '1',
      cycle_id: '4',
      grade: 'A',
      qty_milli: 1000000,
      unit_price_piastres: 2000,
      is_return: false,
      return_reason: null,
      waste_category: null,
    })
  })

  afterAll(async () => {
    await farm.close()
  })

  it('carries no fractional and no unsafe money value in any money-bearing response', async () => {
    const routes = [
      '/cycles/4/report/pl',
      '/cycles/4/report/performance',
      '/inventory-movements?item_id=1',
      '/production?cycle_id=4',
      '/transactions?invoice_id=inv1',
    ]
    const results = await Promise.all(routes.map((route) => farm.get(route)))
    const money: MoneyValue[] = []
    results.forEach((res, index) => {
      expect(res.status, routes[index] as string).toBe(200)
      collectMoney(data<unknown>(res), routes[index] as string, money)
    })

    // A walk over an empty body passes every numeric check below, so coverage is asserted first:
    // each money-bearing route must contribute at least one money field, and the figures the owner
    // actually reads must be among them. If a route renames or drops one, this goes red rather than
    // quietly shrinking the scan.
    for (const route of routes) {
      const perRoute = new Set(money.filter((item) => item.path.startsWith(route)).map((item) => keyOf(item)))
      expect(perRoute.size, `${route} contributed no money field`).toBeGreaterThan(0)
    }
    const seen = new Set(money.map(keyOf))
    // `be_bp` is deliberately absent from this list: with no dry-compost weight on this fixture the
    // performance report answers `null` plus `be_reason: 'BE_INPUT_MISSING'` (the case p6 asserts),
    // and a null is not a money value to check for a fraction.
    const required = [
      'sales_piastres',
      'total_cost_piastres',
      'net_profit_piastres',
      'cost_per_kg_piastres',
      'net_weight_g',
      'unit_price_piastres',
    ]
    expect(seen.size).toBeGreaterThanOrEqual(required.length)
    expect(required.filter((name) => !seen.has(name)), `${[...seen].sort().join(', ')}`).toEqual([])

    const fractional = money.filter((item) => !Number.isInteger(item.value))
    expect(fractional, fractional.map((item) => `${item.path} = ${String(item.value)}`).join('\n')).toEqual([])
    const unsafe = money.filter((item) => !Number.isSafeInteger(item.value))
    expect(unsafe, unsafe.map((item) => `${item.path} = ${String(item.value)}`).join('\n')).toEqual([])
  })
})
