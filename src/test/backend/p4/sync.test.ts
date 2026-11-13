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
let token: string

async function get(path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${baseUrl}/api${path}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  return { status: res.status, body: await res.json() }
}

beforeAll(async () => {
  repo = new MemoryRepo({
    now: (() => {
      let tick = 0
      return () => new Date(Date.parse('2026-10-24T08:00:00.000Z') + tick++ * 1000).toISOString()
    })(),
  })
  ctx = createServerContext({ repo, sessionSecret: SECRET })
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
  await repo.create('suppliers', {
    id: '1',
    actor: 'seed',
    data: { name: 'مورد', type: 'compost', payment_terms_days: 30, is_active: true },
  })
  await repo.create('suppliers', {
    id: '2',
    actor: 'seed',
    data: { name: 'مورد تاني', type: 'spawn', payment_terms_days: 0, is_active: true },
  })
  await repo.softDelete('suppliers', '2', 1, 'seed')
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
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('P4 — GET /sync/:collection', () => {
  it('returns records after since, tombstones included, with server_time', async () => {
    const res = await get('/sync/suppliers?since=1970-01-01T00:00:00.000Z')
    expect(res.status).toBe(200)
    const body = res.body as {
      data: Array<{ id: string; deleted_at: string | null }>
      next_cursor: string | null
      server_time: string
    }
    expect(body.data.map((doc) => doc.id)).toEqual(['1', '2'])
    const tombstone = body.data.find((doc) => doc.id === '2')
    expect(typeof tombstone?.deleted_at).toBe('string')
    expect(typeof body.server_time).toBe('string')
    expect(body.next_cursor).toBeNull()
  })

  it('filters by the supplied server cursor', async () => {
    const res = await get('/sync/suppliers?since=2030-01-01T00:00:00.000Z')
    expect((res.body as { data: unknown[] }).data).toHaveLength(0)
  })

  it('paginates at the requested limit and hands back a cursor', async () => {
    const res = await get('/sync/suppliers?since=1970-01-01T00:00:00.000Z&limit=1')
    const body = res.body as { data: unknown[]; next_cursor: string | null }
    expect(body.data).toHaveLength(1)
    expect(body.next_cursor).not.toBeNull()
  })

  it('refuses collections that are not syncable', async () => {
    for (const collection of ['auth_attempts', 'idempotency_keys', 'meta', 'sessions', 'nope']) {
      const res = await get(`/sync/${collection}`)
      expect(res.status).toBe(400)
      expect((res.body as { error: { code: string } }).error.code).toBe('SYNC_NOT_SUPPORTED')
    }
  })

  it('requires a token', async () => {
    const res = await fetch(`${baseUrl}/api/sync/suppliers`)
    expect(res.status).toBe(401)
  })
})
