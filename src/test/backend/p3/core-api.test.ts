import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createApp } from '../../../../api/index'
import { createServerContext, type ServerContext } from '../../../../api/lib/context'
import { hashPin } from '../../../../api/lib/pin'
import { devPinFor } from '../../../../api/lib/dev-pins'
import { MemoryRepo } from '../../../../api/lib/repo/memory'

const SECRET = 'test-session-secret-0123456789abcdef'

interface Envelope<T> {
  data: T
}
interface ErrorBody {
  error: { code: string; details?: Record<string, unknown> }
}

let server: Server
let baseUrl: string
let ctx: ServerContext
let repo: MemoryRepo
let ownerToken: string
let leadToken: string
let clockMs: number

async function call(
  path: string,
  options: {
    method?: string
    token?: string | null
    body?: unknown
    headers?: Record<string, string>
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers }
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
  }
  if (options.token !== null && options.token !== undefined) {
    headers['authorization'] = `Bearer ${options.token}`
  }
  return fetch(`${baseUrl}/api${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}

async function bodyOf<T>(res: Response): Promise<T> {
  return (await res.json()) as T
}

async function login(userId: string, pin: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: userId, pin }),
  })
  expect(res.status).toBe(200)
  return (await bodyOf<Envelope<{ token: string }>>(res)).data.token
}

const SUPPLIER = {
  name: 'مورد كمبوست',
  type: 'compost',
  payment_terms_days: 30,
  is_active: true,
}

async function createSupplier(token = ownerToken, key = randomUUID()): Promise<Response> {
  return call('/suppliers', {
    token,
    headers: { 'idempotency-key': key },
    body: SUPPLIER,
  })
}

beforeEach(async () => {
  clockMs = Date.parse('2026-10-24T08:00:00.000Z')
  repo = new MemoryRepo({ now: () => new Date(clockMs++).toISOString() })
  ctx = createServerContext({ repo, now: () => new Date(clockMs++), sessionSecret: SECRET })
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
  await repo.create('users', {
    id: '4',
    actor: 'seed',
    data: {
      name: 'المشغل',
      role: 'harvesting_lead',
      pin_hash: hashPin(devPinFor('4')),
      is_active: true,
      last_login_at: null,
      failed_attempts: 0,
      locked_until: null,
      color: 'D97706',
    },
  })
  for (const [id, code] of [
    ['1', 'GH01'],
    ['2', 'GH02'],
    ['3', 'GH03'],
  ] as const) {
    await repo.create('greenhouses', {
      id,
      actor: 'seed',
      data: {
        code,
        name: `صوبة ${id}`,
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
      },
    })
  }
  await repo.create('varieties', {
    id: '1',
    actor: 'seed',
    data: {
      name: 'هبل',
      code: null,
      phase_template: [{ phase: 'incubation', min_days: 12, max_days: 14, default_days: 13 }],
      casing_g_per_m2: null,
      expected_be_bp: null,
      notes: null,
    },
  })
  await repo.create('cycles', {
    id: '4',
    actor: 'seed',
    data: {
      cycle_number: 'هبل',
      variety_id: '1',
      greenhouse_id: '1',
      start_date: '2026-07-18',
      setup_mode: 'migrated',
      current_phase: 'harvesting',
      status: 'active',
      batch_id: 'GH01-B2026-01',
      initial_investment_piastres: 45400,
      active_flush: 1,
      amended_after_close: false,
    },
  })
  await repo.create('cycles', {
    id: '5',
    actor: 'seed',
    data: {
      cycle_number: 'هبل',
      variety_id: '1',
      greenhouse_id: '2',
      start_date: '2026-01-01',
      setup_mode: 'new',
      current_phase: 'closed',
      status: 'closed',
      batch_id: 'GH02-B2026-01',
      amended_after_close: false,
    },
  })
  await repo.create('customers', {
    id: '1',
    actor: 'seed',
    data: {
      name: 'سوق الجملة',
      type: 'wholesale',
      phone: null,
      credit_limit_piastres: 0,
      payment_terms_days: 0,
      is_active: true,
      notes: null,
    },
  })
  server = createApp(ctx).listen(0)
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}`
  ownerToken = await login('1', devPinFor('1'))
  leadToken = await login('4', devPinFor('4'))
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('P3 — auth gate and page caps', () => {
  it('no token → 401 on every resource path', async () => {
    for (const path of ['/greenhouses', '/production', '/cycles', '/suppliers', '/audit-log']) {
      const res = await call(path, { token: null })
      expect(res.status).toBe(401)
      expect((await bodyOf<ErrorBody>(res)).error.code).toBe('AUTH_REQUIRED')
    }
  })

  it('unknown paths still answer NOT_FOUND, not AUTH_REQUIRED', async () => {
    const res = await call('/nope', { token: null })
    expect(res.status).toBe(404)
    expect((await bodyOf<ErrorBody>(res)).error.code).toBe('NOT_FOUND')
  })

  it('limit is honoured, paginated and hard-capped at 200', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await createSupplier()).status).toBe(201)
    }
    const first = await call('/suppliers?limit=2', { token: ownerToken })
    const firstBody = await bodyOf<{ data: unknown[]; next_cursor: string | null }>(first)
    expect(firstBody.data).toHaveLength(2)
    expect(firstBody.next_cursor).not.toBeNull()

    const second = await call(`/suppliers?limit=2&cursor=${firstBody.next_cursor}`, {
      token: ownerToken,
    })
    const secondBody = await bodyOf<{ data: Array<{ id: string }>; next_cursor: string | null }>(
      second,
    )
    expect(secondBody.data.length).toBeLessThanOrEqual(2)
    expect(secondBody.next_cursor).toBeNull()

    const tooLarge = await call('/suppliers?limit=201', { token: ownerToken })
    expect(tooLarge.status).toBe(400)
    expect((await bodyOf<ErrorBody>(tooLarge)).error.code).toBe('VALIDATION_FAILED')

    const offset = await call('/suppliers?offset=2', { token: ownerToken })
    expect(offset.status).toBe(400)
    expect((await bodyOf<ErrorBody>(offset)).error.code).toBe('INVALID_CURSOR')
  })

  it('the payments direction filter reaches the query instead of the sort control', async () => {
    // `PLAN-backend.md` §3.5 names the payments filter `direction`, which every list already spends on its
    // sort direction (`api/lib/pagination.ts:53`), so the documented `?direction=in` was refused as a bad
    // pagination value before the filter was read. The filter answers to `payment_direction` now.
    const payment = (id: string, direction: string): Promise<unknown> =>
      repo.create('payments', {
        id,
        actor: 'seed',
        data: {
          direction,
          party_type: 'customer',
          party_id: '1',
          invoice_id: null,
          expense_id: null,
          amount_piastres: 500,
          method: 'cash',
          petty_cash_id: null,
          occurred_at: '2026-10-24T08:00:00.000Z',
          reference: null,
        },
      })
    await Promise.all([payment('p-in', 'in'), payment('p-out', 'out')])

    const res = await call('/payments?payment_direction=in', { token: ownerToken })
    const listed = await bodyOf<Envelope<Array<{ id: string; direction: string }>>>(res)
    expect(res.status, JSON.stringify(listed)).toBe(200)
    expect(listed.data.map((row) => row.id)).toEqual(['p-in'])

    // The old spelling is still the sort control, and `in` is not a sort direction.
    const clash = await call('/payments?direction=in', { token: ownerToken })
    expect(clash.status).toBe(400)
    expect((await bodyOf<ErrorBody>(clash)).error.code).toBe('VALIDATION_FAILED')
  })

  it('oversized bodies are rejected 413, never truncated', async () => {
    const res = await call('/suppliers', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: { ...SUPPLIER, notes: 'x'.repeat(70_000) },
    })
    expect(res.status).toBe(413)
    expect((await bodyOf<ErrorBody>(res)).error.code).toBe('PAYLOAD_TOO_LARGE')
  })

  it('unknown fields are rejected 400 and derived fields with FIELD_DERIVED', async () => {
    const unknown = await call('/suppliers', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: { ...SUPPLIER, surprise: 1 },
    })
    expect(unknown.status).toBe(400)
    expect((await bodyOf<ErrorBody>(unknown)).error.code).toBe('VALIDATION_FAILED')

    const item = await call('/inventory-items', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        name: 'كمبوست',
        category: 'compost',
        base_unit: 'kg',
        safety_stock_qty: 0,
        default_unit_cost_piastres: 100,
        is_active: true,
      },
    })
    expect(item.status).toBe(201)
    const itemId = (await bodyOf<Envelope<{ id: string }>>(item)).data.id
    const derived = await call(`/inventory-items/${itemId}`, {
      token: ownerToken,
      method: 'PATCH',
      headers: { 'if-match': '"1"' },
      body: { qty_on_hand: 5 },
    })
    expect(derived.status).toBe(409)
    expect((await bodyOf<ErrorBody>(derived)).error.code).toBe('FIELD_DERIVED')
  })
})

describe('P3 — idempotency and optimistic concurrency', () => {
  it('requires Idempotency-Key on creates', async () => {
    const res = await call('/suppliers', { token: ownerToken, body: SUPPLIER })
    expect(res.status).toBe(400)
    expect((await bodyOf<ErrorBody>(res)).error.code).toBe('VALIDATION_FAILED')
  })

  it('replays the same key/body and creates one record', async () => {
    const key = randomUUID()
    const first = await createSupplier(ownerToken, key)
    expect(first.status).toBe(201)
    const second = await createSupplier(ownerToken, key)
    expect(second.status).toBe(200)
    expect(second.headers.get('idempotent-replay')).toBe('true')
    const list = await call('/suppliers', { token: ownerToken })
    expect((await bodyOf<{ data: unknown[] }>(list)).data).toHaveLength(1)
  })

  it('same key with a different body is IDEMPOTENCY_MISMATCH', async () => {
    const key = randomUUID()
    expect((await createSupplier(ownerToken, key)).status).toBe(201)
    const mismatch = await call('/suppliers', {
      token: ownerToken,
      headers: { 'idempotency-key': key },
      body: { ...SUPPLIER, name: 'اسم تاني' },
    })
    expect(mismatch.status).toBe(409)
    expect((await bodyOf<ErrorBody>(mismatch)).error.code).toBe('IDEMPOTENCY_MISMATCH')
  })

  it('stale If-Match → 409 CONFLICT_VERSION, missing If-Match → 400', async () => {
    const created = await createSupplier()
    const id = (await bodyOf<Envelope<{ id: string }>>(created)).data.id

    const missing = await call(`/suppliers/${id}`, {
      token: ownerToken,
      method: 'PATCH',
      body: { name: 'تغيير' },
    })
    expect(missing.status).toBe(400)

    const stale = await call(`/suppliers/${id}`, {
      token: ownerToken,
      method: 'PATCH',
      headers: { 'if-match': '"9"' },
      body: { name: 'تغيير' },
    })
    expect(stale.status).toBe(409)
    expect((await bodyOf<ErrorBody>(stale)).error.code).toBe('CONFLICT_VERSION')

    const ok = await call(`/suppliers/${id}`, {
      token: ownerToken,
      method: 'PATCH',
      headers: { 'if-match': '"1"' },
      body: { name: 'تغيير' },
    })
    expect(ok.status).toBe(200)
    expect((await bodyOf<Envelope<{ name: string }>>(ok)).data.name).toBe('تغيير')
  })

  it('role permissions are enforced', async () => {
    const res = await createSupplier(leadToken)
    expect(res.status).toBe(403)
    expect((await bodyOf<ErrorBody>(res)).error.code).toBe('FORBIDDEN')
  })
})

describe('P3 — cycle guards', () => {
  it('a second active cycle in one chamber is CYCLE_ALREADY_ACTIVE', async () => {
    const res = await call('/cycles', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        cycle_number: 'هبل',
        variety_id: '1',
        greenhouse_id: '1',
        start_date: '2026-10-01',
        setup_mode: 'new',
      },
    })
    expect(res.status).toBe(409)
    expect((await bodyOf<ErrorBody>(res)).error.code).toBe('CYCLE_ALREADY_ACTIVE')
  })

  it('creates a cycle with a generated batch id in a free chamber', async () => {
    const res = await call('/cycles', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        cycle_number: 'هبل',
        variety_id: '1',
        greenhouse_id: '3',
        start_date: '2026-10-01',
        setup_mode: 'new',
      },
    })
    expect(res.status).toBe(201)
    const body = await bodyOf<Envelope<{ batch_id: string; status: string; id: string }>>(res)
    expect(body.data.batch_id).toBe('GH03-B2026-01')
    expect(body.data.status).toBe('active')
  })

  it('a child write on a closed cycle is CYCLE_CLOSED', async () => {
    const res = await call('/production', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        cycle_id: '5',
        grade: 'A',
        flush_no: 1,
        harvest_date: '2026-10-20',
        gross_weight_g: 1000,
        net_weight_g: 900,
        worker_id: '1',
      },
    })
    expect(res.status).toBe(409)
    expect((await bodyOf<ErrorBody>(res)).error.code).toBe('CYCLE_CLOSED')
  })
})

describe('P3 — inventory guards', () => {
  it('receive raises stock and issue freezes a cost; over-issue is blocked', async () => {
    const itemRes = await call('/inventory-items', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        name: 'كمبوست',
        category: 'compost',
        base_unit: 'kg',
        safety_stock_qty: 0,
        default_unit_cost_piastres: 100,
        is_active: true,
      },
    })
    const itemId = (await bodyOf<Envelope<{ id: string }>>(itemRes)).data.id

    const receive = await call('/inventory/receive', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        item_id: itemId,
        qty_milli: 10_000,
        unit_cost_piastres: 100,
      },
    })
    expect(receive.status).toBe(201)

    const issue = await call('/inventory/issue', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: { item_id: itemId, cycle_id: '4', qty_milli: 4_000 },
    })
    expect(issue.status).toBe(201)
    const issued = (await bodyOf<Envelope<{ value_piastres: number; unit_cost_piastres: number }>>(issue))
      .data
    expect(issued.value_piastres).toBe(400)
    expect(issued.unit_cost_piastres).toBe(100)

    const over = await call('/inventory/issue', {
      token: ownerToken,
      headers: { 'idempotency-key': randomUUID() },
      body: { item_id: itemId, cycle_id: '4', qty_milli: 7_000 },
    })
    expect(over.status).toBe(409)
    expect((await bodyOf<ErrorBody>(over)).error.code).toBe('STOCK_INSUFFICIENT')
  })
})
