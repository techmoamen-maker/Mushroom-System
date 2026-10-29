import { COPY } from '@/src/lib/i18n'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'

/** FE-4: a failed read is always Arabic, always retryable, always traceable. */
export function ErrorState({
  error,
  onRetry,
  title = COPY.states.errorGeneric,
}: {
  error: ClientError | null
  onRetry: () => void
  title?: string
}): React.JSX.Element {
  const offline = error?.code === NETWORK_ERROR_CODE
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-danger-soft bg-danger-soft/40 p-4"
    >
      <p className="text-sm font-semibold text-ink">{offline ? COPY.states.offlineBanner : title}</p>
      {error === null ? null : (
        <p className="text-sm text-ink-2">
          {error.message}
          {error.correlationId === null ? null : (
            <>
              {' — '}
              <Bdi className="text-xs">{error.correlationId}</Bdi>
            </>
          )}
        </p>
      )}
      <Button variant="secondary" onClick={onRetry}>
        {COPY.common.retry}
      </Button>
    </div>
  )
}
