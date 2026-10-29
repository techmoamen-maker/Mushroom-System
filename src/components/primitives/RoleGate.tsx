import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { useSession } from '@/src/hooks/useSession'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'

/**
 * Data-level permission filtering (PLAN §1.3): the tab, CTA or block is not
 * rendered when the string is missing from the server's `permissions[]`.
 */
export function RoleGate({
  permission,
  children,
  fallback = null,
}: {
  permission: string | readonly string[]
  children: ReactNode
  fallback?: ReactNode
}): React.JSX.Element | null {
  const session = useSession()
  const needed = typeof permission === 'string' ? [permission] : permission
  if (session.canAny(needed)) {
    return <>{children}</>
  }
  return fallback === null ? null : <>{fallback}</>
}

/** Route guard: a direct URL without the permission lands here, never a silent bounce. */
export function RequirePermission({
  permission,
  children,
}: {
  permission: string | readonly string[]
  children: ReactNode
}): React.JSX.Element {
  const session = useSession()
  const navigate = useNavigate()
  const needed = typeof permission === 'string' ? [permission] : permission
  if (session.canAny(needed)) {
    return <>{children}</>
  }
  return (
    <div aria-live="polite" className="px-4 py-8">
      <EmptyState
        title={COPY.states.noAccess}
        helper={COPY.states.noAccessHelp}
        action={
          <Button variant="secondary" onClick={() => navigate('/')}>
            {COPY.common.backHome}
          </Button>
        }
      />
    </div>
  )
}
