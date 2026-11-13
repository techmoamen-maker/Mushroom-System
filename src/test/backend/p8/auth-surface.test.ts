import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mintDevPin } from '../../../../api/lib/dev-pins'
import { addDeviceFixture, data, errorDetails, errorCode, startFarm, type Farm } from './farm-harness'

/**
 * INV-8's third clause is "every request gets an answer the server computed", and
 * `PLAN-backend.md:511-513` fixes the throttle: «default 600 req/min; `/auth/login` 10/min;
 * `/telemetry/ingest` 120/min per device; `/ai/diagnose` 5/min. Exceeded → `429 RATE_LIMITED`,
 * `retryable:true`, `Retry-After` header». `api/lib/rate-limit.ts` implements the window and is
 * called from exactly two places (`api/routes/auth.ts:65,91`); everything else is unthrottled.
 *
 * The PIN cases are the same invariant's other side: a PIN is the only credential a farmer types,
 * so it must not appear in an audit row or on the lock screen that lists the farm's users.
 */

// These users are created by this test, so their PINs are minted at runtime (never literals).
// Two separate calls → two different values (old vs new PIN).
const OLD_PIN = mintDevPin()
const NEW_PIN = mintDevPin()

function ingest(deviceKey: string, offsetSeconds: number) {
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

async function createUser(farm: Farm, name: string, pin: string): Promise<string> {
  const created = await farm.request('POST', '/users', {
    body: { name, role: 'supervisor', pin, is_active: true, color: '112233' },
  })
  if (created.status !== 201) {
    throw new Error(`user create failed: ${created.status} ${JSON.stringify(created.body)}`)
  }
  return data<Record<string, unknown>>(created)['id'] as string
}

function login(farm: Farm, userId: string, pin: string) {
  return farm.request('POST', '/auth/login', { body: { user_id: userId, pin }, token: null })
}

describe('the login throttle', () => {
  let farm: Farm
  let throttled = ''
  let fresh = ''

  // Budget, not a workaround: measured unloaded this hook costs 1.9 s (613 ms seed + listen + owner
  // login, 138 ms two user creates, 1184 ms the ten logins — every one of them a synchronous
  // `scryptSync` at ~64 ms, `api/lib/pin.ts:7`). Vitest runs one `api-node` file per fork and there
  // are 25 files that call `startFarm`, so at full-suite load twelve forks contend for twelve
  // CPUs on the same KDF and this hook waits for a slice rather than doing 10 s of work. 30 s is
  // ~15× the measured cost: it still fails a real hang, it just stops failing a starved one.
  beforeAll(async () => {
    farm = await startFarm()
    throttled = await createUser(farm, 'مستخدم الحد', OLD_PIN)
    fresh = await createUser(farm, 'المستخدم الآخر', OLD_PIN)
    // The bucket key is `login:<ipHash>:<user_id>` and the window is 60 s, so ten logins spent here
    // describe a minute that is already used up — the state every test in this file asserts against.
    for (let spent = 0; spent < 10; spent += 1) {
      expect((await login(farm, throttled, OLD_PIN)).status).toBe(200)
    }
  }, 30_000)

  afterAll(async () => {
    await farm.close()
  })

  it('refuses the eleventh login of one user in one minute', async () => {
    const res = await login(farm, throttled, OLD_PIN)
    expect(res.status).toBe(429)
    expect(errorCode(res)).toBe('RATE_LIMITED')
    const details = errorDetails(res)
    expect(typeof details?.['retry_after_ms']).toBe('number')
    expect((details?.['retry_after_ms'] as number) > 0).toBe(true)
    // The PIN here is correct; a throttle must not be reported as a bad credential, or the lock
    // screen will count it toward the five-attempt lockout.
    expect(errorCode(res)).not.toBe('AUTH_INVALID_PIN')
  })

  it('tells the client in a header when to come back', async () => {
    const res = await login(farm, throttled, OLD_PIN)
    expect(res.status).toBe(429)
    // Guards PLAN-backend.md:513: `RATE_LIMITED` now carries a `Retry-After` header
    //   (api/lib/http.ts:91-99), so a client can back off from the response alone.
    expect(res.headers.get('retry-after')).not.toBeNull()
  })

  it('throttles the user who spent the minute, not the farm', async () => {
    const res = await login(farm, fresh, OLD_PIN)
    expect(res.status).toBe(200)
  })
})

describe('the lock-screen list', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startFarm()
    for (let spent = 0; spent < 30; spent += 1) {
      expect((await farm.get('/auth/users')).status).toBe(200)
    }
  })

  afterAll(async () => {
    await farm.close()
  })

  it('serves thirty anonymous tile lists a minute and refuses the thirty-first', async () => {
    const overflow = await farm.get('/auth/users')
    expect(overflow.status).toBe(429)
    expect(errorCode(overflow)).toBe('RATE_LIMITED')
  })
})

/**
 * A sensor that cannot report stops being a sensor: `authenticateDevice`
 * (`api/lib/device-auth.ts:51-58`) lists `limit: 200` with `cursor: null` and never asks for the
 * next page, so on a farm with more than 200 probes the ones outside the first page are unknown to
 * the server that stores them.
 */
describe('every registered device can report', () => {
  let farm: Farm
  const keys: string[] = []

  beforeAll(async () => {
    farm = await startFarm()
    for (let index = 1; index <= 201; index += 1) {
      keys.push(
        await addDeviceFixture(
          farm,
          `dev-${String(index).padStart(3, '0')}`,
          `حساس-${String(index)}`,
        ),
      )
    }
  })

  afterAll(async () => {
    await farm.close()
  })

  it('accepts a reading from each of the two hundred and one', async () => {
    const refused: string[] = []
    for (const [index, key] of keys.entries()) {
      const res = await farm.request('POST', '/telemetry/ingest', ingest(key, index + 1))
      if (res.status !== 200) {
        refused.push(
          `dev-${String(index + 1).padStart(3, '0')} → ${res.status} ${String(errorCode(res))}`,
        )
      }
    }
    // Guards the fix at api/lib/device-auth.ts:51-68: the probe is looked up by `key_hash` with an
    //   equality filter, so authentication no longer depends on how many devices the farm has. It
    //   used to scan one 200-row page and refuse the two-hundred-and-first valid key.
    expect(refused).toEqual([])
  })

  it('still refuses a key that belongs to no device', async () => {
    const res = await farm.request('POST', '/telemetry/ingest', ingest('NOTAREALKEY', 1))
    expect(errorCode(res)).toBe('DEVICE_UNAUTHORIZED')
  })
})

describe('the ingest lane', () => {
  let farm: Farm
  let deviceKey = ''

  beforeAll(async () => {
    farm = await startFarm()
    deviceKey = await addDeviceFixture(farm, 'dev-limit', 'حساس الحد')
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses the 121st reading of one minute from one device', async () => {
    const statuses: number[] = []
    for (let index = 0; index < 121; index += 1) {
      const res = await farm.request('POST', '/telemetry/ingest', ingest(deviceKey, index + 1))
      statuses.push(res.status)
    }
    // Guards PLAN-backend.md:512 «/telemetry/ingest 120/min per device», now enforced at
    //   api/routes/telemetry.ts:281. It used to have no call site outside api/routes/auth.ts, so one
    //   probe could flood the farm.
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0)
  })
})

describe('a PIN stays out of the record', () => {
  let farm: Farm
  let userId = ''

  beforeAll(async () => {
    farm = await startFarm()
    userId = await createUser(farm, 'مخزن', OLD_PIN)
    const token = await farm.loginAs(userId, OLD_PIN)
    const changed = await farm.request('POST', '/auth/pin', {
      body: { current_pin: OLD_PIN, new_pin: NEW_PIN },
      token,
    })
    expect(changed.status).toBe(204)
  })

  afterAll(async () => {
    await farm.close()
  })

  // The whole page the client can ask for, not the 50-row default.
  function auditPage() {
    return farm.get('/audit-log?limit=200')
  }

  it('leaves neither the old nor the new PIN in any audit row or lock-screen tile', async () => {
    const audit = await auditPage()
    expect(audit.status).toBe(200)
    // A bare four-digit *value*, quoted: a scrypt hash is 64+ hex characters, so a quoted PIN can only
    // ever be a PIN standing alone. Searching the raw substring would flag a hash that happens to
    // contain those digits, which makes this a coin flip rather than a gate.
    const serialised = JSON.stringify(audit.body)
    expect(serialised.includes(`"${OLD_PIN}"`)).toBe(false)
    expect(serialised.includes(`"${NEW_PIN}"`)).toBe(false)

    const tiles = await farm.get('/auth/users')
    const tileBody = JSON.stringify(tiles.body)
    expect(tileBody.includes(`"${OLD_PIN}"`)).toBe(false)
    expect(tileBody.includes(`"${NEW_PIN}"`)).toBe(false)
  })

  it('drops the hash field from the change set entirely', async () => {
    const rows = data<Record<string, unknown>[]>(await auditPage())
    const updates = rows.filter(
      (row) => row['collection'] === 'users' && row['doc_id'] === userId && row['action'] === 'update',
    )
    expect(updates.length).toBeGreaterThan(0)
    for (const row of updates) {
      const changes = row['changes'] as Record<string, unknown>
      // `api/lib/audit.ts:3` redacts by key name (`/pin|token|secret|password|hash|pepper/i`), so
      // `pin_hash` must not survive as a key at all — and no value may be a hex digest.
      expect(Object.keys(changes)).not.toContain('pin_hash')
      expect(JSON.stringify(changes)).not.toMatch(/"[0-9a-f]{32,}"/)
    }
  })
})
