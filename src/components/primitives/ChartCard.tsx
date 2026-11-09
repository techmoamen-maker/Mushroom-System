import type { ReactNode } from 'react'
import { COPY } from '@/src/lib/i18n'
import type { ClientError } from '@/src/lib/errors'
import type { ResourceStatus } from '@/src/hooks/useApiResource'
import { ErrorState } from './ErrorState'
import { Skeleton } from './Surface'

/**
 * PLAN §2.3 + §5: the chart container owns the five read states and the
 * window/bucket selectors. The plot itself is a lazily imported chunk and is
 * passed as `children`, so a screen never shows an empty axis or a fake curve.
 */
export interface ChartOption {
  value: string
  label: string
}

export interface ChartCardProps {
  title: string
  status: ResourceStatus
  children?: ReactNode
  windows?: ChartOption[] | null
  activeWindow?: string
  onWindowChange?: (value: string) => void
  buckets?: ChartOption[] | null
  activeBucket?: string
  onBucketChange?: (value: string) => void
  error?: ClientError | null
  /** FE-4: the error branch must be retryable, so the caller always supplies it. */
  onRetry: () => void
  empty?: ReactNode
  note?: ReactNode
  heightClass?: string
}

export function ChartCard({
  title,
  status,
  children = null,
  windows = null,
  activeWindow = '',
  onWindowChange = undefined,
  buckets = null,
  activeBucket = '',
  onBucketChange = undefined,
  error = null,
  onRetry,
  empty = null,
  note = null,
  heightClass = 'h-64',
}: ChartCardProps): React.JSX.Element {
  return (
    <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface-2 p-4 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        {windows === null ? null : (
          <div className="flex gap-1" role="group" aria-label={COPY.chamber.chartTab}>
            {windows.map((window) => (
              <button
                key={window.value}
                type="button"
                aria-pressed={window.value === activeWindow}
                onClick={() => onWindowChange?.(window.value)}
                className={`min-h-[var(--size-touch)] rounded-[var(--radius-chip)] px-3 text-xs font-semibold ${
                  window.value === activeWindow ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-900'
                }`}
              >
                {window.label}
              </button>
            ))}
          </div>
        )}
        {buckets === null ? null : (
          <div className="flex gap-1" role="group" aria-label={COPY.chamber.metric}>
            {buckets.map((bucket) => (
              <button
                key={bucket.value}
                type="button"
                aria-pressed={bucket.value === activeBucket}
                onClick={() => onBucketChange?.(bucket.value)}
                className={`min-h-[var(--size-touch)] rounded-[var(--radius-chip)] px-3 text-xs font-semibold ${
                  bucket.value === activeBucket ? 'bg-brand-100 text-brand-900' : 'bg-brand-50 text-brand-900'
                }`}
              >
                {bucket.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div aria-live="polite" className={children === null ? '' : heightClass}>
        {status === 'loading' ? (
          <div className={`flex items-end gap-1 ${heightClass}`}>
            {Array.from({ length: 12 }, (_, index) => (
              <Skeleton key={index} className="h-full flex-1" />
            ))}
          </div>
        ) : status === 'error' || status === 'offline' ? (
          <ErrorState error={error} onRetry={onRetry} />
        ) : status === 'empty' ? (
          empty ?? <p className="py-8 text-center text-sm text-ink-3">{COPY.chamber.noReadings}</p>
        ) : (
          children
        )}
      </div>

      {note === null ? null : <div className="flex flex-col gap-1 text-xs text-ink-3">{note}</div>}
    </section>
  )
}
