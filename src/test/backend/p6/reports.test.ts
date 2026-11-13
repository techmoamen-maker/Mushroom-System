import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp } from '../../../../api/index'
import { createServerContext, type ServerContext } from '../../../../api/lib/context'
import { hashPin } from '../../../../api/lib/pin'
import { devPinFor } from '../../../../api/lib/dev-pins'
import { MemoryRepo } from '../../../../api/lib/repo/memory'

const SECRET = 'test-session-secret-0123456789abcdef'

let server: Server
let baseUrl: string
let ctx: ServerContext
let repo: MemoryRepo
let spyRepo: MemoryRepo
let token: string
let writes = 0

function now(): Date {
  return new Date('2026-10-24T08:00:00.000Z')
}

async function api(path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${baseUrl}/api${path}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  return { status: res.status, body: await res.json() }
}

beforeAll(async () => {
  repo = new MemoryRepo({ now: () => now().toISOString() })
  await repo.create('users', {
    id: '1',
    actor: 'seed',
    data: {
      name: 'المدير',
      role: 'owner',
      pin_hash: hashPin(devPinFor('1')),
      is_active: true,
      last_login_at: null,
      failed_attempts: 0,
      locked_until: null,
      color: '8B5CF6',
    },
  })
  const greenhouses = [
    { id: '1', area: 6000 },
    { id: '2', area: 6000 },
    { id: '3', area: 1000 },
  ]
  for (const greenhouse of greenhouses) {
    await repo.create('greenhouses', {
      id: greenhouse.id,
      actor: 'seed',
      data: {
        code: `GH0${greenhouse.id}`,
        name: `صوبة ${greenhouse.id}`,
        total_area_cm2: greenhouse.area * 2,
        shelf_area_cm2: greenhouse.area,
        shelf_count: 10,
        capacity_qty: null,
        capacity_unit: null,
        rent_amount_piastres: greenhouse.id === '1' ? 125000 : null,
        rent_period: greenhouse.id === '1' ? 'monthly' : null,
        is_owned: greenhouse.id !== '1',
        insulation_efficiency_bp: null,
        status_override: null,
      },
    })
  }
  await repo.create('cycles', {
    id: '4',
    actor: 'seed',
    data: {
      cycle_number: 'هبل',
      variety_id: '1',
      greenhouse_id: '1',
      start_date: '2026-10-01',
      closed_at: '2026-10-17T23:00:00.000Z',
      status: 'closed',
      current_phase: 'closed',
      setup_mode: 'new',
      compost_dry_weight_g: 5000000,
      initial_investment_piastres: 45400,
      amended_after_close: false,
    },
  })
  // One-day November cycles for the overhead weights 6000/6000/1000.
  for (const [id, greenhouseId] of [
    ['7', '1'],
    ['5', '2'],
    ['6', '3'],
  ] as const) {
    await repo.create('cycles', {
      id,
      actor: 'seed',
      data: {
        cycle_number: 'هبل',
        variety_id: '1',
        greenhouse_id: greenhouseId,
        start_date: '2026-11-06',
        closed_at: '2026-11-06T20:00:00.000Z',
        status: 'closed',
        current_phase: 'closed',
        setup_mode: 'new',
        amended_after_close: false,
      },
    })
  }

  await repo.create('production', {
    id: 'p1',
    actor: 'seed',
    data: {
      cycle_id: '4',
      grade: 'A',
      flush_no: 1,
      harvest_date: '2026-10-10',
      gross_weight_g: 1300000,
      net_weight_g: 1234567,
      worker_id: '1',
      qty_unit: 'kg',
    },
  })
  await repo.create('transactions', {
    id: 't1',
    actor: 'seed',
    data: {
      invoice_id: 'i1',
      customer_id: '1',
      cycle_id: '4',
      grade: 'A',
      qty_milli: 1000000,
      unit_price_piastres: 2000,
      is_return: false,
      return_reason: null,
      waste_category: null,
    },
  })
  await repo.create('inventory_movements', {
    id: 'm1',
    actor: 'seed',
    data: {
      item_id: '1',
      type: 'issue',
      qty_milli: 4000,
      cycle_id: '4',
      chamber_id: '1',
      supplier_id: null,
      unit_cost_piastres: 100000,
      occurred_at: '2026-10-02T08:00:00.000Z',
      reason: null,
      waste_category: null,
      ref_doc_id: null,
    },
  })
  await repo.create('labour_entries', {
    id: 'l1',
    actor: 'seed',
    data: {
      employee_id: '1',
      cycle_id: '4',
      chamber_id: '1',
      kind: 'piece',
      hours_milli: null,
      qty_milli: 1000000,
      amount_piastres: 200000,
      work_date: '2026-10-10',
      note: null,
    },
  })
  await repo.create('utility_readings', {
    id: 'u1',
    actor: 'seed',
    data: {
      chamber_id: '1',
      utility: 'electricity',
      period: '2026-10',
      qty_milli: 1000000,
      unit: 'kWh',
      amount_piastres: 50000,
      meter_id: null,
    },
  })
  await repo.create('assets', {
    id: 'a1',
    actor: 'seed',
    data: {
      asset_type: 'cooling_unit',
      name: 'تكييف',
      chamber_id: '1',
      purchase_value_piastres: 350000,
      salvage_value_piastres: 0,
      purchase_date: '2026-01-01',
      useful_life_months: 12,
      depreciation_method: 'straight_line',
      maintenance_interval_days: null,
      is_active: true,
    },
  })
  await repo.create('expenses', {
    id: 'e1',
    actor: 'seed',
    data: {
      cycle_id: '7',
      expense_type: 'general',
      allocated_from: 'farm_overhead',
      amount_piastres: 100000,
      occurred_at: '2026-11-10T09:00:00.000Z',
      payment_method: 'cash',
      status: 'approved',
      petty_cash_id: null,
      supplier_id: null,
      approved_by: '1',
      approved_at: '2026-11-10T10:00:00.000Z',
      note: null,
      receipt_url: null,
    },
  })

  spyRepo = new Proxy(repo, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown
      if (typeof value !== 'function') {
        return value
      }
      const name = String(property)
      if (['create', 'append', 'update', 'softDelete', 'hardDelete'].includes(name)) {
        return (...args: unknown[]) => {
          writes += 1
          return (value as (...a: unknown[]) => unknown).apply(target, args)
        }
      }
      return value.bind(target)
    },
  }) as MemoryRepo

  ctx = createServerContext({ repo: spyRepo, now, sessionSecret: SECRET })
  server = createApp(ctx).listen(0)
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}`
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: '1', pin: devPinFor('1') }),
  })
  token = ((await login.json()) as { data: { token: string } }).data.token
  // Login itself writes; reports must not.
  writes = 0
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('P6 — cycle P&L', () => {
  it('computes the rent, material and labour pools from rows, not stored totals', async () => {
    const res = await api('/cycles/4/report/pl')
    expect(res.status).toBe(200)
    const body = (res.body as {
      data: {
        sales_piastres: number
        pools: Record<string, number>
        operating_days: number
        total_cost_piastres: number
        net_profit_piastres: number
        amended: boolean
      }
    }).data
    expect(body.sales_piastres).toBe(2000000)
    expect(body.operating_days).toBe(17)
    expect(body.pools['rent']).toBe(70833)
    expect(body.pools['materials']).toBe(400000)
    expect(body.pools['labour']).toBe(200000)
    expect(body.pools['utilities']).toBe(28333)
    expect(body.pools['depreciation']).toBe(16528)
    expect(body.total_cost_piastres).toBe(
      Object.values(body.pools).reduce((sum, value) => sum + value, 0),
    )
    expect(body.net_profit_piastres).toBe(2000000 - body.total_cost_piastres)
    expect(body.amended).toBe(false)
  })

  it('reports BE 2469 bp and never writes on a read path', async () => {
    const res = await api('/cycles/4/report/performance')
    expect(res.status).toBe(200)
    const body = (res.body as {
      data: { be_bp: number; net_weight_g: number; cost_per_kg_piastres: number; flushes: number[] }
    }).data
    expect(body.be_bp).toBe(2469)
    expect(body.net_weight_g).toBe(1234567)
    expect(body.flushes).toEqual([1])
    expect(Number.isSafeInteger(body.cost_per_kg_piastres)).toBe(true)
    expect(writes).toBe(0)
  })

  it('returns be:null with a reason when dry weight is missing', async () => {
    const res = await api('/cycles/5/report/performance')
    expect(res.status).toBe(200)
    expect((res.body as { data: Record<string, unknown> }).data).toMatchObject({
      be_bp: null,
      be_reason: 'BE_INPUT_MISSING',
    })
  })
})

describe('P6 — overhead allocation', () => {
  it('splits the pool by area-days and conserves it to the piastre', async () => {
    const res = await api('/reports/overhead-allocation?period=2026-11')
    expect(res.status).toBe(200)
    const body = (res.body as {
      data: {
        pool_piastres: number
        basis: string
        total_weight: number
        unallocated_piastres: number
        chambers: Array<{ chamber_id: string; share_piastres: number; weight: number }>
      }
    }).data
    expect(body.pool_piastres).toBe(100000)
    expect(body.basis).toBe('area_days')
    expect(body.total_weight).toBe(13000)
    expect(body.chambers.map((chamber) => chamber.share_piastres)).toEqual([46154, 46154, 7692])
    expect(body.chambers.reduce((sum, chamber) => sum + chamber.share_piastres, 0)).toBe(100000)
    expect(body.unallocated_piastres).toBe(0)
    expect(writes).toBe(0)
  })

  it('rejects an invalid period', async () => {
    const res = await api('/reports/overhead-allocation?period=2026-1')
    expect(res.status).toBe(400)
    expect((res.body as { error: { code: string } }).error.code).toBe('PERIOD_INVALID')
  })

  it('serves dashboard KPIs without writes', async () => {
    const res = await api('/dashboard/kpis?from=2026-10-01T00:00:00.000Z&to=2026-10-31T23:59:59.000Z')
    expect(res.status).toBe(200)
    const body = (res.body as { data: { revenue_piastres: number; margin_piastres: number } }).data
    expect(body.revenue_piastres).toBe(2000000)
    expect(body.margin_piastres).toBe(2000000)
    expect(writes).toBe(0)
  })
})
