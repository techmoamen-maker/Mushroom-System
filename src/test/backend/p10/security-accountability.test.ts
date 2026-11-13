import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devPinFor, mintDevPin } from '../../../../api/lib/dev-pins'
import { internal } from '../../../../convex/_generated/api'
import { bodyCapFor, clientHashes, corsOrigin, readJsonBody } from '../../../../convex/gateway'
import {
  describeResult,
  errorCode,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'

/**
 * Regression cases for the November 2026 security audit (see `SECURITY-REPORT.md`). Each case pins
 * one fix so a future refactor cannot silently restore the vulnerable behaviour:
 *
 * 1. Lockout is counted from the row read inside `recordFailure` (atomic increment), not from a
 *    caller-supplied base read in an earlier `prepareLogin` query. Racing guesses used to hand the
 *    mutation the same `failed_attempts + 1` and record a single strike for N guesses.
 * 2. `completeLogin` re-checks the lock at mutation time: a session is refused even when the PIN
 *    verified before concurrent failures locked the account.
 * 3. A wrong current PIN at `POST /auth/pin` counts toward the same lockout.
 * 4. Idempotency rows are scoped `endpoint:userId:key`, so two users racing with the same client
 *    key never replay or mismatch against each other's entries.
 * 5. Rate-limit identity reads the last XFF entry, not the spoofable first.
 * 6. `readJsonBody` enforces its byte cap while streaming, not from the client-declared
 *    content-length.
 * 7. CORS reflects only allow-listed origins (our Vercel origins, localhost), never `*`.
 */

function sha256HexOf(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

// The correct change-pin case rotates user 4 to a fresh PIN. `'1234'` is trivial and is rejected by
// validation (`api/lib/validate.ts`), so it must be minted at runtime like every other PIN here.
const USER4_ROTATED_PIN = mintDevPin()

describe('the lockout counter belongs to the mutation', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
  }, 30_000)

  afterAll(async () => {
    await farm.close()
  })

  it('counts five concurrent failures as five strikes and locks the account', async () => {
    const at = new Date().toISOString()
    const failures = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        farm.t.mutation(internal.auth.recordFailure, {
          userId: '2',
          at,
          ipHash: `ip-${String(n)}`,
          uaHash: 'test',
          correlationId: `race-${String(n)}`,
        }),
      ),
    )
    expect(failures[4]?.locked).toBe(true)
    const prepared = await farm.t.query(internal.auth.prepareLogin, { userId: '2' })
    expect(prepared?.failed_attempts).toBe(5)
    expect(prepared?.locked_until).not.toBeNull()
  })

  it('refuses a session from a login whose PIN verified before the account locked', async () => {
    const at = new Date().toISOString()
    const out = await farm.t.mutation(internal.auth.completeLogin, {
      userId: '2',
      sessionId: 'session-race-refused',
      at,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ipHash: 'ip-race',
      uaHash: 'test',
      correlationId: 'race-complete',
    })
    expect(out.ok, JSON.stringify(out)).toBe(false)
    if (out.ok) {
      return
    }
    expect(out.error.code).toBe('AUTH_LOCKED')
  })

  it('rejects the right PIN on the HTTP surface while the lock stands', async () => {
    const res = await farm.request('POST', '/auth/login', {
      body: { user_id: '2', pin: devPinFor('2') },
      token: null,
    })
    expect(res.status, describeResult(res)).toBe(423)
    expect(errorCode(res)).toBe('AUTH_LOCKED')
  })

  it('counts wrong current PINs at change-pin toward the same lockout', async () => {
    // User 3 is untouched: five wrong current PINs through the session surface must lock the
    // account exactly like five wrong logins did for user 2.
    const token = await farm.loginAs('3', devPinFor('3'))
    for (let n = 0; n < 5; n += 1) {
      const res = await farm.request('POST', '/auth/pin', {
        body: { current_pin: '0000', new_pin: '1234' },
        token,
      })
      if (n < 4) {
        expect(errorCode(res)).toBe('AUTH_INVALID_PIN')
      } else {
        expect(res.status, describeResult(res)).toBe(423)
        expect(errorCode(res)).toBe('AUTH_LOCKED')
      }
    }
    const prepared = await farm.t.query(internal.auth.prepareLogin, { userId: '3' })
    expect(prepared?.failed_attempts).toBe(5)
  })

  it('an authenticated correct change-pin still works and clears the strikes', async () => {
    // User 4: the same path with the right current PIN succeeds and resets the counter.
    const token = await farm.loginAs('4', devPinFor('4'))
    const wrong = await farm.request('POST', '/auth/pin', {
      body: { current_pin: '0000', new_pin: '1234' },
      token,
    })
    expect(errorCode(wrong)).toBe('AUTH_INVALID_PIN')
    const right = await farm.request('POST', '/auth/pin', {
      body: { current_pin: devPinFor('4'), new_pin: USER4_ROTATED_PIN },
      token,
    })
    expect(right.status, describeResult(right)).toBe(204)
    const prepared = await farm.t.query(internal.auth.prepareLogin, { userId: '4' })
    expect(prepared?.failed_attempts).toBe(0)
  })
})

describe('idempotency keys are scoped to the caller and the route', () => {
  let farm: Farm
  let customerId = ''

  beforeAll(async () => {
    farm = await startConvexFarm()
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
      throw new Error(`customer fixture failed: ${describeResult(customer)}`)
    }
    customerId = String((customer.body['data'] as { id: string }).id)
  }, 30_000)

  afterAll(async () => {
    await farm.close()
  })

  function invoiceBody(notes: string): Record<string, unknown> {
    return {
      customer_id: customerId,
      issued_at: '2026-07-18T12:00:00.001Z',
      notes,
      lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
    }
  }

  it('lets a second user spend the same client key on its own invoice', async () => {
    const sharedKey = 'cross-user-shared-key'
    const first = await farm.request('POST', '/invoices', {
      body: invoiceBody('owner intent'),
      headers: { 'idempotency-key': sharedKey },
    })
    expect(first.status, describeResult(first)).toBe(201)
    const firstId = String((first.body['data'] as { id: string }).id)

    // A different user (the second owner) with the same client key and a different body must get
    // its own invoice: once the key was global, this was IDEMPOTENCY_MISMATCH across users.
    const secondToken = await farm.loginAs('2', devPinFor('2'))
    const second = await farm.request('POST', '/invoices', {
      body: invoiceBody('second owner intent'),
      token: secondToken,
      headers: { 'idempotency-key': sharedKey },
    })
    expect(second.status, describeResult(second)).toBe(201)
    expect(second.headers.get('idempotent-replay')).toBeNull()
    const secondId = String((second.body['data'] as { id: string }).id)
    expect(secondId).not.toBe(firstId)

    // And the first user's retry of its own intent still replays its own stored answer.
    const replay = await farm.request('POST', '/invoices', {
      body: invoiceBody('owner intent'),
      headers: { 'idempotency-key': sharedKey },
    })
    expect(replay.status, describeResult(replay)).toBe(200)
    expect(replay.headers.get('idempotent-replay')).toBe('true')
    expect(String((replay.body['data'] as { id: string }).id)).toBe(firstId)
  })
})

describe('rate-limit identity cannot be forged from the front of the chain', () => {
  it('keys every forged chain on the same last hop', () => {
    const chainA = new Request('https://example.test/api/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '6.6.6.6, 9.9.9.9, 45.0.0.1' },
    })
    const chainB = new Request('https://example.test/api/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '7.7.7.7, 8.8.8.8, 45.0.0.1' },
    })
    // Same final hop → same hash, whatever the client claims earlier in the chain.
    expect(clientHashes(chainA).ipHash).toBe(clientHashes(chainB).ipHash)
    expect(clientHashes(chainA).ipHash).toBe(sha256HexOf('45.0.0.1'))
  })
})

describe('a body without a content-length is still capped', () => {
  it('refuses a chunked 100 KB body at the 64 KB default cap', async () => {
    const big = 'x'.repeat(100 * 1024)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big))
        controller.close()
      },
    })
    const request = new Request('https://example.test/api/customers', {
      method: 'POST',
      headers: { 'transfer-encoding': 'chunked' },
      body: stream,
      duplex: 'half',
    } as RequestInit)
    expect(bodyCapFor('/api/customers')).toBe(64 * 1024)
    const parsed = await readJsonBody(request, bodyCapFor('/api/customers'))
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.tooLarge).toBe(true)
    }
  })

  it('still parses a small body under the cap', async () => {
    const request = new Request('https://example.test/api/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'small' }),
    })
    const parsed = await readJsonBody(request, bodyCapFor('/api/customers'))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.body).toEqual({ name: 'small' })
    }
  })
})

describe('CORS answers only our own origin', () => {
  function originRequest(origin: string): Request {
    return new Request('https://example.test/api/invoices', {
      method: 'OPTIONS',
      headers: { origin },
    })
  }

  it('reflects the deployed app origin and localhost, nothing else', () => {
    expect(corsOrigin(originRequest('https://mushroom-system-app-phi.vercel.app'))).toBe(
      'https://mushroom-system-app-phi.vercel.app',
    )
    expect(corsOrigin(originRequest('http://localhost:5173'))).toBe('http://localhost:5173')
    expect(corsOrigin(originRequest('https://evil.example.com'))).toBeNull()
    expect(corsOrigin(originRequest('https://login.evil.example'))).toBeNull()
    expect(corsOrigin(originRequest('chrome-extension://abcdef'))).toBeNull()
    expect(corsOrigin(new Request('https://example.test/api/'))).toBeNull()
  })
})
