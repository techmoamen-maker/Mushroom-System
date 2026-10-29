import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { COPY } from '@/src/lib/i18n'
import { ClientError } from '@/src/lib/errors'
import type { SessionUser } from '@/src/hooks/api'
import { toSessionUser } from '@/src/hooks/api'
import { getRuntime } from '@/src/hooks/runtime'

/**
 * Session (PRD §3.2): the token lives in memory only — every cold open lands on
 * the lock screen and a reload can never bypass it. Role/permissions come from
 * the server and gate navigation at the data level, not by hiding buttons.
 */

export type SessionStatus = 'locked' | 'ready'

export interface SessionValue {
  status: SessionStatus
  user: SessionUser | null
  can: (permission: string) => boolean
  canAny: (permissions: readonly string[]) => boolean
  login: (userId: string, pin: string) => Promise<void>
  logout: () => Promise<void>
}

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const runtime = getRuntime()
  const [user, setUser] = useState<SessionUser | null>(null)

  useEffect(() => runtime.onUnauthorized(() => setUser(null)), [runtime])

  const login = useCallback(
    async (userId: string, pin: string): Promise<void> => {
      const session = await runtime.api.login(userId, pin)
      setUser(toSessionUser(session.user))
      runtime.setToken(session.token)
      await runtime.countRows()
    },
    [runtime],
  )

  const logout = useCallback(async (): Promise<void> => {
    try {
      await runtime.api.logout()
    } catch (err) {
      const error = err instanceof ClientError ? err : null
      if (error !== null && error.code !== 'NETWORK_UNAVAILABLE') {
        runtime.toast('warning', error.message, { correlationId: error.correlationId })
      }
    }
    runtime.clearSession()
    setUser(null)
  }, [runtime])

  const value = useMemo<SessionValue>(() => {
    const permissions = user?.permissions ?? []
    return {
      status: user === null ? 'locked' : 'ready',
      user,
      can: (permission: string) => permissions.includes(permission),
      canAny: (permissionsNeeded: readonly string[]) => permissionsNeeded.some((item) => permissions.includes(item)),
      login,
      logout,
    }
  }, [user, login, logout])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (value === null) {
    throw new Error(COPY.states.errorGeneric)
  }
  return value
}
