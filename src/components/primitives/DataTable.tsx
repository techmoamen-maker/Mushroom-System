import type { ReactNode } from 'react'
import { COPY } from '@/src/lib/i18n'
import type { ClientError } from '@/src/lib/errors'
import { Bdi } from '@/src/components/Bdi'
import { ErrorState } from './ErrorState'
import { Skeleton } from './Surface'
import { Button } from './Button'

/**
 * PLAN §2.3 + FE-8. One list shell for every collection and every cursor page:
 * loading / empty / error / offline-cached / end-of-list, sticky header, ≥44 px
 * rows, server-sorted (no client sort) and **no footer total** — a total the
 * server never produced is a lie (FE-5).
 *
 * Rows are plain cells here; a screen that needs row memoization wraps its own
 * memoized row component and passes it through `cell`.
 */
export type Align = 'start' | 'end'

export interface Column<T> {
  key: string
  header: string
  cell: (row: T) => ReactNode
  /** `text-end` for numbers — logical only, never `text-left`/`text-right`. */
  align?: Align
  width?: string
}

const ALIGN: Record<Align, string> = {
  start: 'text-start',
  end: 'text-end',
}

const SKELETON_ROWS = 5

export interface DataTableProps<T> {
  caption: string
  columns: Column<T>[]
  rows: readonly T[]
  rowKey: (row: T) => string
  loading?: boolean
  error?: ClientError | null
  /** FE-4: an error state is always retryable, so the caller must supply it. */
  onRetry: () => void
  /** Cached rows shown while the network is down (FE-3). */
  offline?: boolean
  empty?: ReactNode
  pendingKeys?: ReadonlySet<string> | null
  hasNext?: boolean | null
  loadingMore?: boolean
  onLoadMore?: () => void
}

export function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  loading = false,
  error = null,
  onRetry,
  offline = false,
  empty = null,
  pendingKeys = null,
  hasNext = null,
  loadingMore = false,
  onLoadMore = undefined,
}: DataTableProps<T>): React.JSX.Element {
  if (error !== null && error !== undefined) {
    return (
      <div role="status" aria-live="polite">
        <ErrorState error={error} onRetry={onRetry} />
      </div>
    )
  }

  if (loading && rows.length === 0) {
    return (
      <div role="status" aria-live="polite" className="flex flex-col gap-2 p-4">
        <span className="sr-only">{COPY.common.loading}</span>
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <Skeleton key={index} className="h-[var(--size-touch)] w-full" />
        ))}
      </div>
    )
  }

  if (rows.length === 0) {
    return (
      <div role="status" aria-live="polite">
        {empty ?? <p className="p-6 text-center text-sm text-ink-3">{COPY.common.noResults}</p>}
      </div>
    )
  }

  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface-2">
      {offline ? (
        <p role="status" className="border-b border-line bg-info-soft px-3 py-2 text-xs font-semibold text-info">
          {COPY.common.offlineCached}
        </p>
      ) : null}
      <table className="w-full border-collapse">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="sticky top-0 z-10 bg-brand-50">
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={`px-3 py-3 text-xs font-semibold text-brand-900 ${ALIGN[column.align ?? 'start']} ${column.width ?? ''}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = rowKey(row)
            return (
              <tr key={key} className="border-t border-line align-middle">
                {columns.map((column) => (
                  <td key={column.key} className={`px-3 py-3 text-sm text-ink ${ALIGN[column.align ?? 'start']}`}>
                    {column.cell(row)}
                    {pendingKeys !== null && pendingKeys.has(key) ? (
                      <span className="ms-2 inline-flex items-center rounded-[var(--radius-chip)] bg-warning-soft px-2 py-1 text-xs font-semibold text-warning-strong">
                        {COPY.sync.pendingCount}
                      </span>
                    ) : null}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2">
        {hasNext === true ? (
          <Button variant="secondary" loading={loadingMore} onClick={onLoadMore}>
            {COPY.fields.loadMore}
          </Button>
        ) : (
          <span className="text-xs text-ink-3">{COPY.common.endOfList}</span>
        )}
      </div>
    </div>
  )
}
