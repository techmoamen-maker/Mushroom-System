import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createApp } from '../../../../api/index'
import { createServerContext, type ServerContext } from '../../../../api/lib/context'
import { hashPin } from '../../../../api/lib/pin'
import { devPinFor } from '../../../../api/lib/dev-pins'
import { MemoryRepo } from '../../../../api/lib/repo/memory'
import { pruneTelemetry } from '../../../../scripts/prune-telemetry'

const SECRET = 'test-session-secret-0123456789abcdef'
const PEPPER = 'test-device-pepper-0123456789abcdef'

let server: Server
let baseUrl: string
let ctx: ServerContext
let repo: MemoryRepo
let token: string
let deviceKey: string

async function api(
  path: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers }
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
  }
  if (options.auth !== false) {
    headers['authorization'] = `Bearer ${token}`
    headers['idempotency-key'] = randomUUID()
  }
  return fetch(`${baseUrl}/api${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T
}

beforeEach(async () => {
  repo = new MemoryRepo({
    now: (() => {
      let tick = 0
      return () => new Date(Date.parse('2026-10-24T08:00:00.000Z') + tick++ * 1000).toISOString()
    })(),
  })
  ctx = createServerContext({
    repo,
    now: () => new Date('2026-10-24T08:00:00.000Z'),
    sessionSecret: SECRET,
    devicePepper: PEPPER,
  })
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
  await repo.create('greenhouses', {
    id: '1',
    actor: 'seed',
    data: { code: 'GH01', name: 'صوبة 1', is_owned: true, rent_amount_piastres: null },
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
      current_phase: 'incubation',
      status: 'active',
      batch_id: 'GH01-B2026-01',
      amended_after_close: false,
    },
  })
  server = createApp(ctx).listen(0)
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}`

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: '1', pin: devPinFor('1') }),
  })
  token = (await json<{ data: { token: string } }>(login)).data.token

  const device = await api('/devices', {
    body: { chamber_id: '1', name: 'حساس الصوبة', is_active: true },
  })
  expect(device.status).toBe(201)
  const body = await json<{ data: { device_key: string; key_hash: string } }>(device)
  deviceKey = body.data.device_key
  expect(body.data.key_hash).toBe('[server-only]')
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

function reading(
  index: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    metric: 'air_temp',
    value_milli: 22_000 + index,
    recorded_at: new Date(Date.parse('2026-10-24T07:58:00.000Z') + index * 1000).toISOString(),
    ...overrides,
  }
}

async function ingest(readings: unknown[]): Promise<Response> {
  return api('/telemetry/ingest', {
    auth: false,
    headers: { 'x-device-key': deviceKey },
    body: { readings },
  })
}

describe('P5 — device ingest', () => {
  it('accepts a 200-reading batch and reports rejects by index', async () => {
    const batch = Array.from({ length: 200 }, (_, index) => reading(index))
    batch[10] = { metric: 'pressure', value_milli: 1000, recorded_at: '2026-10-24T07:59:00.000Z' }
    batch[20] = { metric: 'compost_temp', value_milli: 24_000, recorded_at: '2026-10-24T07:59:00.000Z' }
    batch[30] = reading(30, { value_milli: 99_000 })
    const res = await ingest(batch)
    expect(res.status).toBe(200)
    const body = await json<{ accepted: number; rejected: Array<{ index: number; code: string }> }>(res)
    expect(body.accepted).toBe(198)
    expect(body.rejected).toEqual(
      expect.arrayContaining([
        { index: 10, code: 'VALIDATION_FAILED' },
        { index: 20, code: 'DEPTH_REQUIRED' },
      ]),
    )

    const outOfRange = await repo.get(
      'sensor_readings',
      (
        await repo.list('sensor_readings', {
          limit: 200,
          cursor: null,
          sortField: 'recorded_at',
          direction: 'asc',
          filters: [{ field: 'quality', op: '==', value: 'out_of_range' }],
          includeDeleted: false,
        })
      ).data[0]?.['id'] as string,
    )
    expect(outOfRange?.['quality']).toBe('out_of_range')
    expect(outOfRange?.['source']).toBe('device')
    expect(outOfRange?.['is_manual_override']).toBe(false)
  })

  it('rejects a duplicate reading instead of double-counting', async () => {
    expect((await ingest([reading(1)])).status).toBe(200)
    const res = await ingest([reading(1)])
    const body = await json<{ accepted: number; rejected: Array<{ code: string }> }>(res)
    expect(body.accepted).toBe(0)
    expect(body.rejected).toEqual([{ index: 0, code: 'DUPLICATE' }])
  })

  it('rejects an unknown device key with DEVICE_UNAUTHORIZED', async () => {
    const res = await api('/telemetry/ingest', {
      auth: false,
      headers: { 'x-device-key': 'WRONGKEYWRONGKEYWRONGKEYWRONGKE' },
      body: { readings: [reading(1)] },
    })
    expect(res.status).toBe(401)
    expect((await json<{ error: { code: string } }>(res)).error.code).toBe('DEVICE_UNAUTHORIZED')
  })
})

describe('P5 — manual override and the 24 h chart', () => {
  it('keeps manual and automatic readings distinguishable in buckets', async () => {
    for (let i = 0; i < 10; i++) {
      await ingest([reading(i)])
    }
    const manual = await api('/telemetry/manual', {
      body: {
        chamber_id: '1',
        metric: 'air_temp',
        value_milli: 30_000,
        recorded_at: '2026-10-24T08:00:00.000Z',
      },
    })
    expect(manual.status).toBe(201)
    const manualDoc = await json<{ data: Record<string, unknown> }>(manual)
    expect(manualDoc.data).toMatchObject({ source: 'manual', is_manual_override: true })

    const chart = await api(
      '/chambers/1/telemetry?metric=air_temp&from=2026-10-24T00:00:00.000Z&to=2026-10-25T00:00:00.000Z&bucket=5m',
    )
    expect(chart.status).toBe(200)
    const body = await json<{
      buckets: Array<{ t: string; count: number; manual_count: number; avg: number }>
      limits: unknown
    }>(chart)
    expect(body.buckets.length).toBeLessThanOrEqual(288)
    const manualTotal = body.buckets.reduce((sum, bucket) => sum + bucket.manual_count, 0)
    const countTotal = body.buckets.reduce((sum, bucket) => sum + bucket.count, 0)
    expect(manualTotal).toBe(1)
    expect(countTotal).toBe(11)
    expect(body.buckets.every((bucket) => Number.isSafeInteger(bucket.avg))).toBe(true)
  })

  it('rejects a range longer than 24 hours with RANGE_TOO_LARGE', async () => {
    const res = await api(
      '/chambers/1/telemetry?metric=air_temp&from=2026-10-24T00:00:00.000Z&to=2026-10-25T01:00:00.000Z',
    )
    expect(res.status).toBe(400)
    expect((await json<{ error: { code: string } }>(res)).error.code).toBe('RANGE_TOO_LARGE')
  })
})

describe('P5 — retention', () => {
  it('prunes readings older than the cutoff and leaves newer ones', async () => {
    await ingest([reading(1), { ...reading(2), recorded_at: '2026-01-01T00:00:00.000Z' }])
    const result = await pruneTelemetry(repo, '2026-06-01T00:00:00.000Z')
    expect(result.deleted).toBe(1)
    const remaining = await repo.list('sensor_readings', {
      limit: 200,
      cursor: null,
      sortField: 'recorded_at',
      direction: 'asc',
      filters: [],
      includeDeleted: true,
    })
    expect(remaining.data).toHaveLength(1)
  })
})
