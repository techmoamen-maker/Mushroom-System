import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp } from '../../../../api/index'
import { createServerContext, type ServerContext } from '../../../../api/lib/context'
import { issueSessionToken, type TokenPayload } from '../../../../api/lib/auth'
import { hashPin } from '../../../../api/lib/pin'
import { devPinFor, mintDevPin } from '../../../../api/lib/dev-pins'
import { MemoryRepo } from '../../../../api/lib/repo/memory'

const SECRET = 'test-session-secret-0123456789abcdef'

// Fresh PINs for the PIN-rotation tests (user 4 is created by the seed here, but its rotated
// value is minted per process so no credential literal survives in this file).
const ROTATED_PIN_A = mintDevPin()
const ROTATED_PIN_B = mintDevPin()

interface LoginBody {
  data: {
    token: string
    expires_at: string
    user: { id: string; name: string; role: string; permissions: string[]; pin_changed?: boolean }
  }
}

interface ErrorBody {
  error: { code: string; message: string; retryable: boolean; correlation_id: string }
}

let server: Server
let baseUrl: string
let ctx: ServerContext
let repo: MemoryRepo
let clock: Date

async function listen(app: ReturnType<typeof createApp>): Promise<void> {
  server = app.listen(0)
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}`
}

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T
}

function login(user_id: string, pin: string, extra: Record<string, unknown> = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id, pin, ...extra }),
  })
}

function tokenPayload(token: string): TokenPayload {
  return JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as TokenPayload
}

async function seedUsers(): Promise<void> {
  await repo.create('users', {
    id: '1',
    actor: 'seed',
    data: {
      name: 'الإدارة العامة (مؤمن)',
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
      name: 'المشغل الفني',
      role: 'harvesting_lead',
      pin_hash: hashPin(devPinFor('4')),
      is_active: true,
      last_login_at: null,
      failed_attempts: 0,
      locked_until: null,
      color: 'D97706',
    },
  })
}

beforeEach(async () => {
  clock = new Date('2026-10-24T08:00:00.000Z')
  repo = new MemoryRepo({ now: () => clock.toISOString() })
  ctx = createServerContext({ repo, now: () => clock, sessionSecret: SECRET })
  await seedUsers()
  await listen(createApp(ctx))
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('P2 auth — lock-screen and login', () => {
  it('GET /auth/users returns id/name/colour/functional-role, never hashes', async () => {
    const res = await fetch(`${baseUrl}/api/auth/users`)
    expect(res.status).toBe(200)
    const body = await json<{ data: Array<Record<string, unknown>>; refresh_hint_ms: number }>(res)
    expect(body.data).toHaveLength(2)
    expect(body.data[0]).toEqual({ id: '1', name: 'الإدارة العامة (مؤمن)', color: '8B5CF6', role: 'owner' })
    expect(JSON.stringify(body)).not.toContain('pin_hash')
    expect(body.refresh_hint_ms).toBe(30_000)
  })

  it('wrong PIN → 401 AUTH_INVALID_PIN + an auth_attempts row', async () => {
    const res = await login('1', '0000')
    expect(res.status).toBe(401)
    expect((await json<ErrorBody>(res)).error.code).toBe('AUTH_INVALID_PIN')
    const attempts = await repo.list('auth_attempts', {
      limit: 50,
      cursor: null,
      sortField: 'at',
      direction: 'asc',
      filters: [{ field: 'user_id', op: '==', value: '1' }],
      includeDeleted: false,
    })
    expect(attempts.data).toHaveLength(1)
    expect(attempts.data[0]).toMatchObject({ result: 'invalid_pin' })
  })

  it('the 5th wrong PIN returns 423 AUTH_LOCKED, and a correct PIN stays locked', async () => {
    for (let i = 0; i < 4; i++) {
      expect((await login('1', '0000')).status).toBe(401)
    }
    const fifth = await login('1', '0000')
    expect(fifth.status).toBe(423)
    expect((await json<ErrorBody>(fifth)).error.code).toBe('AUTH_LOCKED')

    const correctWhileLocked = await login('1', devPinFor('1'))
    expect(correctWhileLocked.status).toBe(423)
    const user = await repo.get('users', '1')
    expect(user).toMatchObject({ failed_attempts: 5 })
    expect(typeof user?.['locked_until']).toBe('string')
  })

  it('correct PIN issues a token whose role equals users.role, ignoring a body-supplied role', async () => {
    const res = await login('4', devPinFor('4'), { role: 'owner', permissions: ['users.manage'] })
    expect(res.status).toBe(200)
    const body = await json<LoginBody>(res)
    expect(body.data.user.role).toBe('harvesting_lead')
    expect(body.data.user.permissions).not.toContain('users.manage')
    const payload = tokenPayload(body.data.token)
    expect(payload.role).toBe('harvesting_lead')
    expect(payload.sub).toBe('4')

    const session = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { authorization: `Bearer ${body.data.token}` },
    })
    expect(session.status).toBe(200)
    expect((await json<{ data: { user: { role: string } } }>(session)).data.user.role).toBe(
      'harvesting_lead',
    )
  })

  it('grants a 30-day session only when the client asks for a device session', async () => {
    const device = await json<LoginBody>(await login('1', devPinFor('1'), { device: true }))
    expect(Date.parse(device.data.expires_at) - clock.getTime()).toBe(30 * 24 * 60 * 60 * 1000)

    const normal = await json<LoginBody>(await login('1', devPinFor('1')))
    expect(Date.parse(normal.data.expires_at) - clock.getTime()).toBe(12 * 60 * 60 * 1000)
  })

  it('writes exactly one login audit row and one success attempt', async () => {
    const res = await login('1', devPinFor('1'))
    expect(res.status).toBe(200)
    const audits = await repo.list('audit_log', {
      limit: 50,
      cursor: null,
      sortField: 'at',
      direction: 'asc',
      filters: [{ field: 'action', op: '==', value: 'login' }],
      includeDeleted: false,
    })
    expect(audits.data).toHaveLength(1)
    expect(audits.data[0]).toMatchObject({ actor_user_id: '1', result: 'ok' })
  })

  it('rejects a missing token with AUTH_REQUIRED', async () => {
    const res = await fetch(`${baseUrl}/api/auth/session`)
    expect(res.status).toBe(401)
    expect((await json<ErrorBody>(res)).error.code).toBe('AUTH_REQUIRED')
  })

  it('rejects a tampered signature with AUTH_REQUIRED', async () => {
    const body = await json<LoginBody>(await login('1', devPinFor('1')))
    const [payloadPart] = body.data.token.split('.')
    const tamperedToken = `${payloadPart}.${'A'.repeat(43)}`
    const res = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { authorization: `Bearer ${tamperedToken}` },
    })
    expect(res.status).toBe(401)
    expect((await json<ErrorBody>(res)).error.code).toBe('AUTH_REQUIRED')
  })

  it('rejects an expired token with AUTH_EXPIRED', async () => {
    const body = await json<LoginBody>(await login('1', devPinFor('1')))
    const payload = tokenPayload(body.data.token)
    const expired = issueSessionToken(
      { ...payload, iat: payload.iat - 100, exp: Math.floor(clock.getTime() / 1000) - 1 },
      SECRET,
    )
    const res = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { authorization: `Bearer ${expired}` },
    })
    expect(res.status).toBe(401)
    expect((await json<ErrorBody>(res)).error.code).toBe('AUTH_EXPIRED')
  })

  it('rejects a token minted with a role the user does not have', async () => {
    const body = await json<LoginBody>(await login('4', devPinFor('4')))
    const payload = tokenPayload(body.data.token)
    const forged = issueSessionToken({ ...payload, role: 'owner' }, SECRET)
    const res = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { authorization: `Bearer ${forged}` },
    })
    expect(res.status).toBe(401)
    expect((await json<ErrorBody>(res)).error.code).toBe('AUTH_REQUIRED')
  })

  it('logout revokes the session immediately (AUTH_REVOKED)', async () => {
    const body = await json<LoginBody>(await login('1', devPinFor('1')))
    const token = body.data.token
    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(logout.status).toBe(204)

    const after = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(after.status).toBe(401)
    expect((await json<ErrorBody>(after)).error.code).toBe('AUTH_REVOKED')
  })

  it('changes the PIN only with the current PIN and invalidates the old one', async () => {
    const body = await json<LoginBody>(await login('4', devPinFor('4')))
    const auth = { authorization: `Bearer ${body.data.token}` }

    const wrong = await fetch(`${baseUrl}/api/auth/pin`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ current_pin: '0000', new_pin: '1111' }),
    })
    expect(wrong.status).toBe(401)

    const changed = await fetch(`${baseUrl}/api/auth/pin`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ current_pin: devPinFor('4'), new_pin: ROTATED_PIN_A }),
    })
    expect(changed.status).toBe(204)
    expect((await login('4', devPinFor('4'))).status).toBe(401)
    expect((await login('4', ROTATED_PIN_A)).status).toBe(200)
  })

  it('stamps pin_changed_at on rotation and reports pin_changed from the stored row', async () => {
    const first = await json<LoginBody>(await login('4', devPinFor('4')))
    expect(first.data.user.pin_changed).toBe(false)

    const changed = await fetch(`${baseUrl}/api/auth/pin`, {
      method: 'POST',
      headers: { authorization: `Bearer ${first.data.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ current_pin: devPinFor('4'), new_pin: ROTATED_PIN_B }),
    })
    expect(changed.status).toBe(204)

    const row = await repo.get('users', '4')
    expect(typeof row?.['pin_changed_at']).toBe('string')

    const second = await json<LoginBody>(await login('4', ROTATED_PIN_B))
    expect(second.data.user.pin_changed).toBe(true)

    // The session endpoint derives the same flag from the users row, not from the token.
    const session = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { authorization: `Bearer ${first.data.token}` },
    })
    expect(session.status).toBe(200)
    expect((await json<{ data: { user: { pin_changed: boolean } } }>(session)).data.user.pin_changed).toBe(true)
  })
})
