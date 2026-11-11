import { useCallback, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { cssColor } from '@/src/lib/format'
import { roleLabel } from '@/src/lib/adminModel'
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
 *
 * FE-3 redesign: the users render as a two-column grid of equal role cards —
 * the two general-management cards on row one, then the supervisor and the
 * operator — and the fourth keypad press submits automatically.
 */
const PIN_LENGTH = 4

/** Managers (owner) come first; every other role keeps its server order after them. */
function roleRank(role: string): number {
  return role === 'owner' ? 0 : 1
}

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

function RoleCard({
  user,
  selected,
  onSelect,
}: {
  user: LockUser
  selected: boolean
  onSelect: () => void
}): React.JSX.Element {
  const tag =
    user.role === undefined || user.role === null || user.role === '' || user.role === 'unknown'
      ? null
      : roleLabel(user.role)
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`flex min-h-[var(--size-role-card)] flex-col justify-center gap-1 rounded-[var(--radius-card)] border p-3 text-start transition-colors ${
        selected
          ? 'border-gold-500 bg-brand-50 text-brand-900 shadow-card'
          : 'border-line bg-surface-2 text-ink hover:border-ink/20'
      }`}
    >
      <span className="flex items-center gap-2">
        {/* The dot is the user's own colour from their server record, not a design token. */}
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white"
          style={{ backgroundColor: cssColor(user.color) }}
        >
          {initialsOf(user.name)}
        </span>
        <span data-testid="lock-card-name" className="text-sm font-bold leading-tight">{user.name}</span>
      </span>
      {tag === null ? null : (
        <span data-testid="lock-card-role" className={`text-xs font-semibold ${selected ? 'text-brand-700' : 'text-ink-3'}`}>
          {tag}
        </span>
      )}
    </button>
  )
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

  /**
   * Managers first (row one of the FE-3 grid), everything else after, each group
   * stable in server order — the seed's عين/محمود then the two operational roles.
   */
  const cards = useMemo(() => {
    const list = [...(users.data ?? [])]
    return list.sort((a, b) => roleRank(a.role) - roleRank(b.role))
  }, [users.data])

  const submitGuard = useRef(false)
  /**
   * The fourth digit auto-submits, so the visible "دخول" button is a fallback and
   * can be pressed again while the first answer is already on screen. Re-sending
   * the same PIN would burn a second server attempt (and a rate-limit slot) for
   * one user action, so an unchanged PIN is only submitted once. Editing or
   * clearing the PIN resets this; a network failure also does, because retrying
   * the same digits after the connection returns is real.
   */
  const lastAttempt = useRef<string | null>(null)

  const runLogin = useCallback(
    async (value: string): Promise<void> => {
      if (
        userId === null ||
        value.length !== PIN_LENGTH ||
        submitGuard.current ||
        noConnection ||
        lastAttempt.current === value
      ) {
        return
      }
      lastAttempt.current = value
      submitGuard.current = true
      setChecking(true)
      setMessage(null)
      try {
        const { mustChangePin } = await session.login(userId, value)
        const state = location.state as { from?: string } | null
        navigate(mustChangePin ? '/change-pin' : (state?.from ?? '/'), { replace: true })
      } catch (caught: unknown) {
        const error = caught instanceof ClientError ? caught : null
        if (error === null || error.code === NETWORK_ERROR_CODE) {
          lastAttempt.current = null
        }
        setMessage(error === null ? COPY.states.errorGeneric : lockMessage(error))
        setErrorSeq((seq) => seq + 1)
        // The digits the user typed stay; only a wrong PIN clears nothing (PLAN §4.1).
      } finally {
        setChecking(false)
        submitGuard.current = false
      }
    },
    [userId, noConnection, session, location.state, navigate],
  )

  const submit = useCallback((): void => {
    void runLogin(pin)
  }, [runLogin, pin])

  const press = (digit: string): void => {
    if (pin.length >= PIN_LENGTH) {
      return
    }
    setMessage(null)
    lastAttempt.current = null
    const next = `${pin}${digit}`
    setPin(next)
    // FE-3: the fourth digit submits on its own — Enter is only a fallback.
    if (next.length === PIN_LENGTH && noConnection === false) {
      void runLogin(next)
    }
  }

  const wipe = (): void => {
    setMessage(null)
    lastAttempt.current = null
    setPin('')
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
          lastAttempt.current = null
          setPin((current) => current.slice(0, -1))
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      }}
    >
      <div className="flex flex-col items-center gap-2">
        {/* F0 asset: the mark is fixed artwork, never mirrored (PLAN §2.4). */}
        <img src="/mushroom-badge-128.webp" alt={COPY.app.name} width={64} height={64} className="size-16" />
        <p className="text-sm font-semibold text-gold-400">{COPY.app.brandLine}</p>
      </div>

      <section aria-labelledby="lock-user-heading" className="w-full max-w-sm">
        <h2 id="lock-user-heading" className="mb-2 text-sm font-semibold text-ink">
          {COPY.lock.pickUser}
        </h2>
        {users.status === 'loading' ? (
          <div className="grid grid-cols-2 gap-2">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-[var(--size-role-card)] rounded-[var(--radius-card)]" />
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
          <div className="grid grid-cols-2 gap-2" data-testid="lock-role-grid">
            {cards.map((user) => (
              <RoleCard
                key={user.id}
                user={user}
                selected={user.id === userId}
                onSelect={() => {
                  setUserId(user.id)
                  lastAttempt.current = null
                  setMessage(null)
                }}
              />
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
              className={`size-4 rounded-full ${index < pin.length ? 'bg-gold-400' : 'bg-ink/15'}`}
            />
          ))}
        </div>

        <div aria-live="assertive" className="mb-3 min-h-6 text-center text-sm font-semibold text-danger-strong">
          {message === null ? null : message}
        </div>

        {noConnection ? (
          <p role="status" className="mb-3 rounded-[var(--radius-field)] bg-warning-soft px-3 py-2 text-center text-sm font-semibold text-warning-strong">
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
            onClick={wipe}
            className="min-h-[var(--size-key)] rounded-[var(--radius-field)] border border-line bg-brand-50 text-sm font-semibold text-brand-900"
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
          {/* The label stays "دخول" while the server verifies: the spinner is the
              progress signal, and a stable accessible name keeps Enter/click and
              assistive tech pointing at the same control. */}
          <Button
            size="key"
            onClick={submit}
            loading={checking}
            aria-busy={checking}
            disabled={userId === null || pin.length !== PIN_LENGTH || noConnection || session.status === 'ready'}
          >
            {COPY.lock.enter}
          </Button>
        </div>

        <p className="mt-3 text-center text-xs text-ink-3">{COPY.lock.serverVerifyNote}</p>
        {pin.length === 0 ? <p className="mt-1 text-center text-xs text-ink-3">{COPY.lock.needPin}</p> : null}
      </section>
    </main>
  )
}
