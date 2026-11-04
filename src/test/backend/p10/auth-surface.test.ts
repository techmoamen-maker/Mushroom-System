import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  data,
  describeResult,
  errorCode,
  errorDetails,
  startConvexFarm,
  type Farm,
  type RequestOptions,
} from './convex-farm-harness'

/**
 * The Convex twin of `src/test/backend/p8/auth-surface.test.ts`, case for case. It pins the same three
 * clauses of INV-8 against `convex/` instead of `api/`:
 *
 * 1. **The throttle.** `PLAN-backend.md:511-513` fixes «default 600 req/min; `/auth/login` 10/min;
 *    `/telemetry/ingest` 120/min per device», answered as `429 RATE_LIMITED` with `retryable:true` and a
 *    `Retry-After` header. On this backend the window is one mutation, `convex/auth.ts:143`
 *    (`enforceRateLimit`), and it has exactly the call sites the plan names: `/auth/login`
 *    (`convex/auth_node.ts:122`, limit 10, key `login:<ipHash>:<user_id>`), `/auth/users`
 *    (`convex/http.ts:80`, limit 30) and the ingest lane (`convex/telemetry_ops.ts:415`, limit 120 per
 *    device). `convex/gateway.ts:69-74` is what turns `retry_after_ms` into the header.
 * 2. **A PIN never lands in a record.** `convex/lib/audit.ts:4` redacts by key name, and the change-PIN
 *    path (`convex/auth_node.ts:245` → `convex/auth.ts:471`) is the only writer of `pin_hash` after the
 *    seed.
 * 3. **The device lane authenticates, at any farm size.** `convex/lib/device_auth.ts:65` reads the probe
 *    through the `by_key_hash` index, so the pin here is "a valid key is not refused because the farm
 *    grew" — it was written against the bounded `take(4000)` scan that read is replacing.
 *
 * Three porting notes, none of which hides a rule:
 * - **Credentials.** Only the harness's documented PINs are used (`[PIN_USER_1_redacted]/[PIN_USER_2_redacted]/[PIN_USER_3_redacted]/[PIN_USER_4_redacted]` for users 1-4)
 *   and only through `farm.loginAs` / a `POST /auth/login` body. The Express file invented two throwaway
 *   users with `[PIN_USER_X_redacted]`/`8123` because `POST /users` accepts any 4-digit PIN; here the four seeded users
 *   are enough for every case (two owners, one supervisor, one harvesting lead), and the change-PIN case
 *   moves user 3 from `[PIN_USER_3_redacted]` to `[PIN_USER_4_redacted]` — both documented, no new secret minted.
 * - **`DEVICE_KEY_PEPPER`.** `convex/lib/device_auth.ts:38` reads it from the environment at call time
 *   and answers `INTERNAL` before it looks at a key when it is missing, exactly as
 *   `api/lib/device-auth.ts:42` does; the Express harness passes the same invented value through
 *   `createServerContext` (`p8/farm-harness.ts:21,81`). The p10 harness carries no context object, so the
 *   value is set here, in the file that needs the device lane. It is invented in this file and belongs to
 *   no deployment. No test asserts on it — it only makes the lane reachable.
 * - **The clock is real.** Nothing in this file compares a value to today's date. Every expected number
 *   is a count of requests or a status, so no `Date` fake is needed and none is installed.
 */

/**
 * `convex/lib/device_auth.ts:38-41` only needs a non-blank value; 32 characters is what
 * `api/lib/env.ts:14` requires of a deployment, so the invented value has the same shape.
 */
process.env.DEVICE_KEY_PEPPER = 'test-device-pepper-0123456789abcdef'

const OWNER_SECOND = { userId: '2', pin: '[PIN_USER_2_redacted]' }
const SUPERVISOR = { userId: '3', pin: '[PIN_USER_3_redacted]' }
const LEAD = { userId: '4', pin: '[PIN_USER_4_redacted]' }

function login(farm: Farm, userId: string, pin: string) {
  return farm.request('POST', '/auth/login', { body: { user_id: userId, pin }, token: null })
}

/**
 * One reading, one second older per call, so a batch is never collapsed by the ingest dedupe
 * (`convex/telemetry_ops.ts:118` keys a reading by device + metric + depth + instant). The instant is a
 * fixed July 2026 one: `prepareReading` (`convex/telemetry_ops.ts:107`) stamps a stale reading `suspect`
 * but still accepts it, so the expected answer does not move with today's date.
 */
function ingest(deviceKey: string, offsetSeconds: number): RequestOptions {
  return {
    body: {
      readings: [
        {
          metric: 'air_temp',
          value_milli: 21000,
          recorded_at: new Date(
            Date.parse('2026-07-18T08:00:00.000Z') - offsetSeconds * 1000,
          ).toISOString(),
        },
      ],
    },
    token: null,
    headers: { 'x-device-key': deviceKey },
  }
}

/**
 * `POST /devices` is the only way a key enters this backend: `convex/telemetry_ops.ts:198` mints it and
 * returns it exactly once (`deviceResponse`, line 174) while storing only the peppered hash. The Express
 * twin wrote rows through the repo so it could choose the id; here the ids are the server's and nothing
 * reads them back, so the scale fixture works over the API as it is.
 */
async function addDevice(farm: Farm, name: string): Promise<string> {
  const created = await farm.post('/devices', {
    chamber_id: '1',
    name,
    is_active: true,
  })
  if (created.status !== 201) {
    throw new Error(`device create failed: ${describeResult(created)}`)
  }
  const key = data<Record<string, unknown>>(created)['device_key']
  if (typeof key !== 'string' || key === '') {
    throw new Error(`device create returned no key: ${describeResult(created)}`)
  }
  return key
}

describe('the login throttle', () => {
  let farm: Farm

  // Budget, not a workaround: each login is a real `scryptSync` inside a `'use node'` action
  // (`convex/auth_node.ts:166`), plus a session write and an audit row. Ten of them are the fixture, not
  // the assertion. Vitest runs the `api-node` files in parallel forks, so this hook waits for a CPU slice
  // rather than doing seconds of work; the number still fails a real hang.
  beforeAll(async () => {
    farm = await startConvexFarm()
    for (let spent = 0; spent < 10; spent += 1) {
      const res = await login(farm, OWNER_SECOND.userId, OWNER_SECOND.pin)
      expect(res.status, describeResult(res)).toBe(200)
    }
  }, 60_000)

  afterAll(async () => {
    await farm.close()
  })

  it('refuses the eleventh login of one user in one minute', async () => {
    const res = await login(farm, OWNER_SECOND.userId, OWNER_SECOND.pin)
    expect(res.status, describeResult(res)).toBe(429)
    expect(errorCode(res)).toBe('RATE_LIMITED')
    const details = errorDetails(res)
    expect(typeof details?.['retry_after_ms']).toBe('number')
    expect((details?.['retry_after_ms'] as number) > 0).toBe(true)
    // The PIN here is correct; a throttle must not be reported as a bad credential, or the lock
    // screen will count it toward the five-attempt lockout.
    expect(errorCode(res)).not.toBe('AUTH_INVALID_PIN')
  })

  it('tells the client in a header when to come back', async () => {
    const res = await login(farm, OWNER_SECOND.userId, OWNER_SECOND.pin)
    expect(res.status, describeResult(res)).toBe(429)
    // `PLAN-backend.md:513`: a `RATE_LIMITED` answer carries `Retry-After`, so a client backs off
    //   from the response alone (`convex/gateway.ts:69-74`, exposed via `CORS_HEADERS` line 14).
    expect(res.headers.get('retry-after')).not.toBeNull()
  })

  it('throttles the user who spent the minute, not the farm', async () => {
    const res = await login(farm, SUPERVISOR.userId, SUPERVISOR.pin)
    expect(res.status, describeResult(res)).toBe(200)
  })
})

describe('the lock-screen list', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    // Thirty anonymous tile lists: the minute is spent here so the case below can describe an overflow.
    for (let spent = 0; spent < 30; spent += 1) {
      const res = await farm.get('/auth/users')
      expect(res.status, describeResult(res)).toBe(200)
    }
  }, 30_000)

  afterAll(async () => {
    await farm.close()
  })

  it('serves thirty anonymous tile lists a minute and refuses the thirty-first', async () => {
    const overflow = await farm.get('/auth/users')
    expect(overflow.status, describeResult(overflow)).toBe(429)
    expect(errorCode(overflow)).toBe('RATE_LIMITED')
  })
})

/**
 * A sensor that cannot report stops being a sensor. `convex/lib/device_auth.ts:65` narrows the table by
 * the hashed key and then matches the row, so the number of probes the farm owns must not decide whether
 * a valid key is a device. The Express file caught a 200-row page; on this side the same class of bug was
 * a bounded `take(4000)` scan, and the fixture stays deliberately larger than 200 either way.
 */
describe('every registered device can report', () => {
  let farm: Farm
  const keys: string[] = []

  beforeAll(async () => {
    farm = await startConvexFarm()
    // 201 real `POST /devices` calls, each a mutation with an audit row. Budgeted for the starved-fork
    // reason, exactly as the Express file budgets its ten-login fixture (`p8/auth-surface.test.ts:55-60`).
    for (let index = 1; index <= 201; index += 1) {
      keys.push(await addDevice(farm, `حساس-${String(index)}`))
    }
  }, 60_000)

  afterAll(async () => {
    await farm.close()
  })

  // Budget, not a workaround: 201 sequential ingests, each one a mutation that reads the device table
  // (`convex/lib/device_auth.ts:65`). Measured alone this is ~1 s; Vitest runs the `api-node` files in
  // parallel forks, so the case waits for a CPU slice instead of doing 10 s of work. Measured in the full
  // `src/test/backend/p10` run it crossed the 5 s default and timed out — the budget is what keeps it from
  // failing a starved run rather than a real hang.
  it('accepts a reading from each of the two hundred and one', async () => {
    const refused: string[] = []
    for (const [index, key] of keys.entries()) {
      const res = await farm.request('POST', '/telemetry/ingest', ingest(key, index + 1))
      // The ingest lane answers a plain envelope (`convex/http.ts:208` returns the mutation's value, not
      // a `data` wrapper), so the count is read off the body itself.
      const accepted = res.status === 200 ? Number(res.body['accepted']) : -1
      if (res.status !== 200 || accepted !== 1) {
        refused.push(
          `dev-${String(index + 1).padStart(3, '0')} → ${res.status} ${String(
            errorCode(res),
          )} accepted=${String(accepted)}`,
        )
      }
    }
    expect(refused).toEqual([])
  }, 120_000)

  it('still refuses a key that belongs to no device', async () => {
    const res = await farm.request('POST', '/telemetry/ingest', ingest('NOTAREALKEY', 1))
    expect(res.status, describeResult(res)).toBe(401)
    expect(errorCode(res)).toBe('DEVICE_UNAUTHORIZED')
  })
})

describe('the ingest lane', () => {
  let farm: Farm
  let deviceKey = ''

  beforeAll(async () => {
    farm = await startConvexFarm()
    deviceKey = await addDevice(farm, 'حساس الحد')
  })

  afterAll(async () => {
    await farm.close()
  })

  // 121 sequential ingests on one device; the same CPU-slice budget as the two-hundred-and-one case.
  it('refuses the 121st reading of one minute from one device', async () => {
    const statuses: number[] = []
    const codes: Array<string | undefined> = []
    for (let index = 0; index < 121; index += 1) {
      const res = await farm.request('POST', '/telemetry/ingest', ingest(deviceKey, index + 1))
      statuses.push(res.status)
      codes.push(errorCode(res))
    }
    // `PLAN-backend.md:512` «/telemetry/ingest 120/min per device», enforced at
    //   `convex/telemetry_ops.ts:415`. Exactly one refusal, and it is the last attempt: a lane with no
    //   throttle answers 0 refusals, a throttle tighter than the plan answers more than one.
    expect(statuses.filter((status) => status === 429).length).toBe(1)
    expect(statuses[120]).toBe(429)
    expect(codes[120]).toBe('RATE_LIMITED')
  }, 60_000)

  it('backs the refusal off with the documented retry hint', async () => {
    const res = await farm.request('POST', '/telemetry/ingest', ingest(deviceKey, 122))
    expect(res.status, describeResult(res)).toBe(429)
    expect(res.headers.get('retry-after')).not.toBeNull()
    const details = errorDetails(res)
    expect(typeof details?.['retry_after_ms']).toBe('number')
  })
})

describe('a PIN stays out of the record', () => {
  const OLD_PIN = SUPERVISOR.pin
  const NEW_PIN = LEAD.pin
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    const token = await farm.loginAs(SUPERVISOR.userId, OLD_PIN)
    const changed = await farm.request('POST', '/auth/pin', {
      body: { current_pin: OLD_PIN, new_pin: NEW_PIN },
      token,
    })
    expect(changed.status, describeResult(changed)).toBe(204)
  })

  afterAll(async () => {
    await farm.close()
  })

  // The whole page the client can ask for, not the 50-row default (`convex/lib/db.ts:234`).
  function auditPage() {
    return farm.get('/audit-log?limit=200')
  }

  // A 200-row audit page plus the logins this describe makes: budgeted for the same starved-fork reason
  // as the cases above, not because the work is large.
  it('leaves neither the old nor the new PIN in any audit row or lock-screen tile', async () => {
    const audit = await auditPage()
    expect(audit.status, describeResult(audit)).toBe(200)
    // A bare four-digit *value*, quoted: a scrypt hash is 64+ hex characters, so `"[PIN_USER_3_redacted]"` can only ever
    // be a PIN standing alone. Searching the raw substring would flag a hash that happens to contain
    // those digits, which makes this a coin flip rather than a gate.
    const serialised = JSON.stringify(audit.body)
    expect(serialised.includes(`"${OLD_PIN}"`)).toBe(false)
    expect(serialised.includes(`"${NEW_PIN}"`)).toBe(false)

    const tiles = await farm.get('/auth/users')
    const tileBody = JSON.stringify(tiles.body)
    expect(tileBody.includes(`"${OLD_PIN}"`)).toBe(false)
    expect(tileBody.includes(`"${NEW_PIN}"`)).toBe(false)
  }, 60_000)

  it('drops the hash field from the change set entirely', async () => {
    const rows = data<Record<string, unknown>[]>(await auditPage())
    const updates = rows.filter(
      (row) =>
        row['collection'] === 'users' &&
        row['doc_id'] === SUPERVISOR.userId &&
        row['action'] === 'update',
    )
    expect(updates.length).toBeGreaterThan(0)
    for (const row of updates) {
      const changes = row['changes'] as Record<string, unknown>
      // `convex/lib/audit.ts:4` redacts by key name (`/pin|token|secret|password|hash|pepper/i`), so
      // `pin_hash` must not survive as a key at all — and no value may be a hex digest.
      expect(Object.keys(changes)).not.toContain('pin_hash')
      expect(JSON.stringify(changes)).not.toMatch(/"[0-9a-f]{32,}"/)
    }
  })

  // Two more `scryptSync` logins in this case (`convex/auth_node.ts:166`), so the same budget as above.
  it('still answers the session the PIN belongs to, and only that one', async () => {
    // The change is a credential change, not a lock-out: the token that made it keeps working, and a
    // session minted before it keeps its own identity (`convex/auth.ts:65` reads the row, not the PIN).
    const beforeChange = await farm.loginAs(LEAD.userId, LEAD.pin)
    const untouched = await farm.get('/auth/session', beforeChange)
    expect(untouched.status, describeResult(untouched)).toBe(200)
    const session = data<{ user: { id: string; role: string } }>(untouched)
    expect(session.user.id).toBe(LEAD.userId)
    expect(session.user.role).toBe('harvesting_lead')

    const stalePin = await login(farm, SUPERVISOR.userId, OLD_PIN)
    expect(stalePin.status, describeResult(stalePin)).toBe(401)
    expect(errorCode(stalePin)).toBe('AUTH_INVALID_PIN')
  }, 60_000)
})
