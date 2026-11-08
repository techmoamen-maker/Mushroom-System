import { useCallback, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { cssColor } from '@/src/lib/format'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import { fetchLockUsers } from '@/src/hooks/api'
import type { LockUser } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useSession } from '@/src/hooks/useSession'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { EmptyLink } from '@/src/components/primitives/EmptyState'
import { Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/lock` — PLAN §4.1. The PIN is verified on the server on every open: there is
 * no local hash, no cached PIN, and no offline unlock path. The submit button is
 * disabled while the network is down, because "offline login" would be a fiction.
 */
const PIN_LENGTH = 4

function lockMessage(error: ClientError): string {
  switch (error.code) {
    case 'AUTH_INVALID_PIN':
      return COPY.lock.wrongPin
    case 'RATE_LIMITED':
      return COPY.lock.rateLimited
    case 'AUTH_LOCKED':
      return COPY.lock.locked
    case 'AUTH_USER_INACTIVE':
      return COPY.lock.inactive
    case NETWORK_ERROR_CODE:
      return COPY.lock.offline
    default:
      // Any other server answer is shown in the server's own Arabic (FE-4).
      return error.message
  }
}

function initialsOf(name: string): string {
  return name.trim().slice(0, 1)
}

export function LockScreen(): React.JSX.Element {
  const session = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const snapshot = useSyncSnapshot()
  const users = useApiResource(fetchLockUsers, [], { isEmpty: (list: LockUser[]) => list.length === 0 })
  const [userId, setUserId] = useState<string | null>(null)
  const [pin, setPin] = useState('')
  const [checking, setChecking] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [errorSeq, setErrorSeq] = useState(0)

  const noConnection =
    snapshot.lastErrorCode === NETWORK_ERROR_CODE ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)

  const submitGuard = useRef(false)

  const submit = useCallback(async (): Promise<void> => {
    if (userId === null || pin.length !== PIN_LENGTH || submitGuard.current) {
      return
    }
    submitGuard.current = true
    setChecking(true)
    setMessage(null)
    try {
      await session.login(userId, pin)
      const state = location.state as { from?: string } | null
      navigate(state?.from ?? '/', { replace: true })
    } catch (caught: unknown) {
      const error = caught instanceof ClientError ? caught : null
      setMessage(error === null ? COPY.states.errorGeneric : lockMessage(error))
      setErrorSeq((value) => value + 1)
      // The digits the user typed stay; only a wrong PIN clears nothing (PLAN §4.1).
    } finally {
      setChecking(false)
      submitGuard.current = false
    }
  }, [userId, pin, session, location.state, navigate])

  const press = (digit: string): void => {
    setMessage(null)
    setPin((current) => (current.length >= PIN_LENGTH ? current : `${current}${digit}`))
  }

  return (
    <main
      dir="rtl"
      lang="ar"
      className="flex min-h-screen flex-col items-center justify-center gap-5 bg-surface px-4 py-6"
      onKeyDown={(event) => {
        if (/^[0-9]$/.test(event.key)) {
          event.preventDefault()
          press(event.key)
          return
        }
        if (event.key === 'Backspace') {
          event.preventDefault()
          setPin((current) => current.slice(0, -1))
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          void submit()
        }
      }}
    >
      <div className="flex flex-col items-center gap-2">
        {/* F0 asset: the mark is fixed artwork, never mirrored (PLAN §2.4). */}
        <img src="/mushroom-badge-192.png" alt={COPY.app.name} width={64} height={64} className="size-16" />
        <p className="text-sm font-semibold text-brand-700">{COPY.app.brandLine}</p>
      </div>

      <section aria-labelledby="lock-user-heading" className="w-full max-w-sm">
        <h2 id="lock-user-heading" className="mb-2 text-sm font-semibold text-ink">
          {COPY.lock.pickUser}
        </h2>
        {users.status === 'loading' ? (
          <div className="flex gap-2">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="size-[var(--size-key)] rounded-full" />
            ))}
          </div>
        ) : users.status === 'empty' ? (
          <EmptyLink title={COPY.lock.noUsers} label={COPY.common.refresh} onAction={users.reload} />
        ) : users.status === 'error' || users.status === 'offline' ? (
          <EmptyLink
            title={users.error === null ? COPY.lock.noUsers : lockMessage(users.error)}
            label={COPY.common.refresh}
            onAction={users.reload}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            {(users.data ?? []).map((user) => (
              <button
                key={user.id}
                type="button"
                aria-pressed={user.id === userId}
                onClick={() => setUserId(user.id)}
                className={`flex min-h-[var(--size-key)] items-center gap-2 rounded-[var(--radius-chip)] border px-3 text-sm font-semibold ${
                  user.id === userId ? 'border-brand-600 bg-brand-50 text-brand-900' : 'border-line bg-surface-2 text-ink-2'
                }`}
              >
                {/* The dot is the user's own colour from their server record, not a design token. */}
                <span
                  aria-hidden="true"
                  className="flex size-7 items-center justify-center rounded-full text-xs font-bold text-white"
                  style={{ backgroundColor: cssColor(user.color) }}
                >
                  {initialsOf(user.name)}
                </span>
                {user.name}
              </button>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="lock-pin-heading" className="w-full max-w-sm">
        <h2 id="lock-pin-heading" className="mb-2 text-sm font-semibold text-ink">
          {COPY.lock.pinLabel}
        </h2>

        <div
          key={errorSeq}
          role="group"
          aria-label={`${COPY.lock.pinLabel} — ${PIN_LENGTH}`}
          className={`mb-3 flex justify-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface-2 py-4 ${
            message === null ? '' : 'animate-shake border-danger'
          }`}
        >
          {Array.from({ length: PIN_LENGTH }, (_, index) => (
            <span
              key={index}
              aria-hidden="true"
              className={`size-4 rounded-full ${index < pin.length ? 'bg-brand-600' : 'bg-brand-100'}`}
            />
          ))}
        </div>

        <div aria-live="assertive" className="mb-3 min-h-6 text-center text-sm font-semibold text-danger">
          {message === null ? null : message}
        </div>

        {noConnection ? (
          <p role="status" className="mb-3 rounded-[var(--radius-field)] bg-warning-soft px-3 py-2 text-center text-sm font-semibold text-brand-900">
            {COPY.lock.offline}
          </p>
        ) : null}

        <div className="grid grid-cols-3 gap-2" data-testid="pin-keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => press(digit)}
              className="min-h-[var(--size-key)] rounded-[var(--radius-field)] border border-line bg-surface-2 text-xl font-bold tabular-nums text-ink"
            >
              <Bdi>{digit}</Bdi>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setPin('')}
            className="min-h-[var(--size-key)] rounded-[var(--radius-field)] border border-line bg-brand-50 text-sm font-semibold text-brand-700"
          >
            {COPY.lock.clear}
          </button>
          <button
            type="button"
            onClick={() => press('0')}
            className="min-h-[var(--size-key)] rounded-[var(--radius-field)] border border-line bg-surface-2 text-xl font-bold tabular-nums text-ink"
          >
            <Bdi>0</Bdi>
          </button>
          <Button
            size="key"
            onClick={() => void submit()}
            loading={checking}
            disabled={userId === null || pin.length !== PIN_LENGTH || noConnection || session.status === 'ready'}
          >
            {checking ? COPY.lock.checking : COPY.lock.enter}
          </Button>
        </div>

        <p className="mt-3 text-center text-xs text-ink-3">{COPY.lock.serverVerifyNote}</p>
        {pin.length === 0 ? <p className="mt-1 text-center text-xs text-ink-3">{COPY.lock.needPin}</p> : null}
      </section>
    </main>
  )
}
