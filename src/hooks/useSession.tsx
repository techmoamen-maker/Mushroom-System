import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { COPY } from '@/src/lib/i18n'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import type { SessionUser } from '@/src/hooks/api'
import { toSessionUser } from '@/src/hooks/api'
import { getRuntime } from '@/src/hooks/runtime'
import {
  clearDeviceSession,
  isDeviceSessionExpired,
  loadDeviceSession,
  saveDeviceSession,
  verifyDevicePin,
  type DeviceSession,
} from '@/src/lib/data/deviceSession'

/**
 * Session (PRD §3.2): the PIN always goes to the server first. The device keeps a server-issued
 * token and an scrypt hash of the last accepted PIN so a cold start with no network can still open
 * the same user's locked cache — never a fake success, and every write still needs the server.
 * A reload can never bypass the lock screen: the UI stays locked until a PIN unlocks it.
 */

export type SessionStatus = 'locked' | 'ready'

export interface SessionValue {
  status: SessionStatus
  user: SessionUser | null
  /** The stored device session for the last online login, if any. It enables offline unlock. */
  device: DeviceSession | null
  can: (permission: string) => boolean
  canAny: (permissions: readonly string[]) => boolean
  login: (userId: string, pin: string) => Promise<{ mustChangePin: boolean }>
  logout: () => Promise<void>
  /** Called after a successful PIN change so the first-login prompt disappears at once. */
  markPinChanged: () => void
}

const SessionContext = createContext<SessionValue | null>(null)

function expiredError(): ClientError {
  return new ClientError({ code: 'AUTH_EXPIRED', message: COPY.lock.deviceExpired, status: 401, retryable: true })
}

export function SessionProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const runtime = getRuntime()
  const [user, setUser] = useState<SessionUser | null>(null)
  const [device, setDevice] = useState<DeviceSession | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const stored = await loadDeviceSession(runtime.db)
      if (!alive || stored === null) return
      setDevice(stored)
      // A live token is restored so the app can read its cache without a round trip; the UI stays
      // locked until the PIN is entered, and an expired one is not installed at all.
      if (!isDeviceSessionExpired(stored)) runtime.setToken(stored.token)
    })()
    return () => {
      alive = false
    }
  }, [runtime])

  useEffect(
    () =>
      runtime.onUnauthorized(() => {
        setUser(null)
        setDevice(null)
        void clearDeviceSession(runtime.db)
      }),
    [runtime],
  )

  const login = useCallback(
    async (userId: string, pin: string): Promise<{ mustChangePin: boolean }> => {
      try {
        const session = await runtime.api.login(userId, pin, { device: true })
        const nextUser = toSessionUser(session.user)
        setUser(nextUser)
        runtime.setToken(session.token)
        if (session.must_change_pin !== true) {
          const saved = await saveDeviceSession(runtime.db, {
            token: session.token,
            expiresAt: session.expires_at,
            user: nextUser,
            pin,
          })
          setDevice(saved)
        }
        await runtime.countRows()
        return { mustChangePin: session.must_change_pin === true }
      } catch (err) {
        const error = err instanceof ClientError ? err : null
        if (error?.code !== NETWORK_ERROR_CODE) throw err
        const stored = await loadDeviceSession(runtime.db)
        if (stored === null || stored.user.id !== userId) throw err
        if (isDeviceSessionExpired(stored)) throw expiredError()
        const unlocked = await verifyDevicePin(runtime.db, pin)
        setDevice(unlocked)
        setUser(unlocked.user)
        runtime.setToken(unlocked.token)
        await runtime.countRows()
        return { mustChangePin: false }
      }
    },
    [runtime],
  )

  const logout = useCallback(async (): Promise<void> => {
    try {
      await runtime.api.logout()
    } catch (err) {
      const error = err instanceof ClientError ? err : null
      if (error !== null && error.code !== NETWORK_ERROR_CODE) {
        runtime.toast('warning', error.message, { correlationId: error.correlationId })
      }
    }
    await clearDeviceSession(runtime.db)
    setDevice(null)
    runtime.clearSession()
    setUser(null)
  }, [runtime])

  const markPinChanged = useCallback((): void => {
    // The next cold start must prove the new PIN online: the old hash is no longer the truth.
    void clearDeviceSession(runtime.db)
    setDevice(null)
    setUser((current) => (current === null ? null : { ...current, pinChanged: true, mustChangePin: false }))
  }, [runtime])

  const value = useMemo<SessionValue>(() => {
    const permissions = user?.permissions ?? []
    return {
      status: user === null ? 'locked' : 'ready',
      user,
      device,
      can: (permission: string) => permissions.includes(permission),
      canAny: (permissionsNeeded: readonly string[]) => permissionsNeeded.some((item) => permissions.includes(item)),
      login,
      logout,
      markPinChanged,
    }
  }, [user, device, login, logout, markPinChanged])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (value === null) {
    throw new Error(COPY.states.errorGeneric)
  }
  return value
}
