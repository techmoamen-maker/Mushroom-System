import { describe, expect, it } from 'vitest'
import { createDb } from '@/src/lib/data/db'
import { toSessionUser } from '@/src/hooks/api'
import {
  clearDeviceSession,
  isDeviceSessionExpired,
  loadDeviceSession,
  LOCAL_LOCKOUT_MS,
  MAX_LOCAL_ATTEMPTS,
  saveDeviceSession,
  verifyDevicePin,
} from '@/src/lib/data/deviceSession'
import { COPY } from '@/src/lib/i18n'

const USER = toSessionUser({
  id: '1',
  name: 'المالك',
  role: 'owner',
  permissions: ['cycles.read'],
  pin_changed: true,
})

function freshDb(tag: string) {
  return createDb(`device-session-${tag}-${Math.random().toString(36).slice(2)}`)
}

async function store(db: ReturnType<typeof freshDb>, pin = '1234', expiresAt = new Date(Date.now() + 86_400_000).toISOString()) {
  return saveDeviceSession(db, { token: 'tok-1', expiresAt, user: USER, pin })
}

describe('device session storage', () => {
  it('stores a salted slow hash, never the PIN, and verifies it', async () => {
    const db = freshDb('hash')
    const stored = await store(db)

    expect(stored.pinHash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/)
    expect(stored.pinHash).not.toContain('1234')
    expect(JSON.stringify(await loadDeviceSession(db))).not.toContain('"pin"')

    const unlocked = await verifyDevicePin(db, '1234')
    expect(unlocked.user.id).toBe('1')
    expect(unlocked.failedAttempts).toBe(0)
  })

  it('refuses a wrong PIN and keeps the stored session', async () => {
    const db = freshDb('wrong')
    await store(db)
    await expect(verifyDevicePin(db, '9999')).rejects.toMatchObject({
      code: 'AUTH_INVALID_PIN',
      message: COPY.lock.wrongPin,
    })
    expect(await loadDeviceSession(db)).not.toBeNull()
  })

  it('locks after the server limit and refuses even the correct PIN until the lockout ends', async () => {
    const db = freshDb('lockout')
    await store(db)
    for (let attempt = 0; attempt < MAX_LOCAL_ATTEMPTS; attempt += 1) {
      await expect(verifyDevicePin(db, '0000')).rejects.toBeDefined()
    }
    const locked = await loadDeviceSession(db)
    expect(locked?.lockedUntil).toBeGreaterThan(Date.now())
    expect(locked?.lockedUntil).toBeLessThanOrEqual(Date.now() + LOCAL_LOCKOUT_MS + 1_000)

    await expect(verifyDevicePin(db, '1234')).rejects.toMatchObject({ code: 'AUTH_LOCKED' })
    // The lockout is time-based, not permanent: the same PIN works once it has passed.
    const after = await verifyDevicePin(db, '1234', Date.now() + LOCAL_LOCKOUT_MS + 1)
    expect(after.failedAttempts).toBe(0)
    expect(after.lockedUntil).toBeNull()
  })

  it('detects an expired session and clears it on logout', async () => {
    const db = freshDb('expiry')
    const stored = await store(db, '1234', new Date(Date.now() - 1_000).toISOString())
    expect(isDeviceSessionExpired(stored)).toBe(true)
    await clearDeviceSession(db)
    expect(await loadDeviceSession(db)).toBeNull()
  })
})
