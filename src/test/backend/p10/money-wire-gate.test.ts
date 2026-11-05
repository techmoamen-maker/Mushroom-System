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
 * The Convex twin of `src/test/backend/p8/money-wire-gate.test.ts`, case for case.
 *
 * INV-7: money moves in integer minor units — piastres, grams, milli, basis points — never as
 * floats, never rounded outside `divRound`, never scaled by a literal outside `divRound`.
 *
 * PORT DELTA — scan target and `divRound` import:
 *   - p8 scans `api/` and imports `divRound` from `api/lib/div-round.ts`.
 *   - This port scans `convex/` (excluding `convex/_generated` and `*.test.ts`), and Convex's
 *     `divRound` lives at `convex/lib/money.ts`, imported as `./lib/money`
 *     (`convex/inventory_ops.ts:11`).
 *
 * The source-scan cases assert zero violations across `convex/`. They are a ratchet, not an
 * assumption: a new float-parse, off-band rounding, or literal scaling on a money line turns red.
 * Scanned verbatim from a clean checkout, all three report zero hits — the Convex source carries no
 * float money, no off-band rounding, and no literal scaling outside `divRound`.
 *
 * The response-scan case drives real API responses through the harness and asserts no fractional or
 * unsafe-integer money value appears in any money-bearing response.
 */

const MONEY_FIELD = /_piastres$|_g$|_milli$|_bp$/
const MONEY_IN_LINE = /_piastres\b|_g\b|_milli\b|_bp\b/
const FLOAT_MONEY = /parseFloat\s*\(|\.toFixed\s*\(|Intl\.NumberFormat|toLocaleString/
const OFF_BAND_ROUNDING = /Math\.(?:round|floor|ceil|trunc)/
// Scaling a money or quantity field by a literal is only legal inside `divRound`. The pattern is
// assembled here so the comment above it cannot contain the comment terminator.
const RAW_SCALE = new RegExp('[*/]\\s*[0-9][0-9_]*')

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

/** Comments carry prose about money, not money code — the same strip `rtl-gate` uses. */
function codeOnly(source: string): string[] {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .split('\n')
}

function moneyLines(test: (line: string) => boolean): string[] {
  const hits: string[] = []
  for (const file of sourceFiles('convex')) {
    codeOnly(readFileSync(join(process.cwd(), file), 'utf8')).forEach((line, index) => {
      if (MONEY_IN_LINE.test(line) && test(line)) {
        hits.push(`${file}:${String(index + 1)} ${line.trim()}`)
      }
    })
  }
  return hits
}

describe('no float reaches a money field in the Convex source', () => {
  it('never parses, formats or floats a piastre, gram, milli or basis point', () => {
    const found = moneyLines((line) => FLOAT_MONEY.test(line))
    expect(found, found.join('\n')).toEqual([])
  })

  it('never rounds a money field outside divRound', () => {
    // `convex/lib/money.ts:5-17` is this backend's single rounding rule (half-up over BigInt).
    // A `Math.round`/`floor`/`ceil`/`trunc` on a money line would be a second, different rule.
    const found = moneyLines((line) => OFF_BAND_ROUNDING.test(line))
    expect(found, found.join('\n')).toEqual([])
  })

  it('never scales a money field by a literal outside divRound', () => {
    const found = moneyLines((line) => RAW_SCALE.test(line) && !line.includes('divRound'))
    expect(found, found.join('\n')).toEqual([])
  })
})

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

describe('money arrives integral on the wire', () => {
  let farm: Farm
  let invoiceId: string

  beforeAll(async () => {
    farm = await startConvexFarm()
    await addCycle4Costs(farm)

    // One wholesale customer so the invoice has a real party.
    const customer = await farm.post('/customers', {
      name: 'تاجر الجملة',
      type: 'wholesale',
      phone: null,
      credit_limit_piastres: 0,
      payment_terms_days: 30,
      is_active: true,
      notes: null,
    })
    if (customer.status !== 201) {
      throw new Error(`customer create failed: ${describeResult(customer)}`)
    }
    const customerId = String(data<{ id: string }>(customer).id)

    // One issued invoice with one grade-A line:
    //   divRound(1 000 000 × 2 000 ÷ 1 000) = 2 000 000 piastres.
    const invoice = await farm.post('/invoices', {
      customer_id: customerId,
      issued_at: '2026-07-18T12:00:00.001Z',
      lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
    })
    if (invoice.status !== 201) {
      throw new Error(`invoice create failed: ${describeResult(invoice)}`)
    }
    invoiceId = String(data<{ id: string }>(invoice).id)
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
      `/transactions?invoice_id=${encodeURIComponent(invoiceId)}`,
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
