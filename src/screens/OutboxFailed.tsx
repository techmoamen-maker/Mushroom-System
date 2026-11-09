import { useLiveQuery } from 'dexie-react-hooks'
import { COPY, collectionLabel, errorCodeLabel, outboxOpLabel } from '@/src/lib/i18n'
import { Bdi } from '@/src/components/Bdi'
import { getRuntime } from '@/src/hooks/runtime'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import type { OutboxRow } from '@/src/lib/data/db'
import { Button } from '@/src/components/primitives/Button'
import { Card, Chip, ScreenTitle, Skeleton } from '@/src/components/primitives/Surface'
import { EmptyState } from '@/src/components/primitives/EmptyState'

/**
 * `/outbox-failed` — PLAN §3.4. A rejected write has already been rolled back in
 * the cache, so this screen never re-applies it: it explains the server's answer
 * in the server's own Arabic and offers two honest moves — retry after a fresh
 * pull, or drop the row.
 */
function RowCard({ row }: { row: OutboxRow }): React.JSX.Element | null {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  if (typeof row.seq !== 'number') {
    return null
  }
  const seq = row.seq

  return (
    <Card as="li" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone="danger">{outboxOpLabel(row.op)}</Chip>
        <span className="text-sm font-semibold text-ink">{collectionLabel(row.collection)}</span>
        <Bdi className="text-xs text-ink-3">{row.doc_id}</Bdi>
        <span className="ms-auto text-xs text-ink-3">{errorCodeLabel(row.error_code)}</span>
      </div>
      <p className="text-sm text-ink-2">{row.error_message ?? COPY.states.errorGeneric}</p>
      {row.attempts > 0 ? (
        <p className="text-xs text-ink-3">{`${COPY.sync.attempts}: ${row.attempts}`}</p>
      ) : null}
      <div className="flex gap-2">
        <Button
          variant="secondary"
          disabled={snapshot.pendingCount > 0}
          onClick={() => {
            void runtime.retryFailed(seq).then(() => runtime.toast('info', COPY.sync.retried))
          }}
        >
          {COPY.sync.retryRow}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            void runtime.discard(seq).then(() => runtime.toast('info', COPY.sync.discarded))
          }}
        >
          {COPY.sync.discard}
        </Button>
      </div>
    </Card>
  )
}

export function OutboxFailedScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const failed = useLiveQuery(() => runtime.db.outbox.where('state').equals('failed').toArray(), [runtime])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={COPY.sync.failedHelp}>{COPY.nav.failedWrites}</ScreenTitle>
        <Button variant="secondary" onClick={() => void runtime.pump()}>
          {COPY.common.refresh}
        </Button>
      </div>

      {snapshot.pendingCount > 0 ? (
        <p role="status" className="rounded-[var(--radius-field)] bg-warning-soft px-3 py-2 text-sm font-semibold text-warning-strong">
          {`${COPY.sync.pendingCount}: ${snapshot.pendingCount}`}
        </p>
      ) : null}

      {failed === undefined ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-28 w-full" />
          ))}
        </div>
      ) : failed.length === 0 ? (
        <EmptyState title={COPY.sync.failedEmpty} helper={COPY.sync.failedHelp} />
      ) : (
        <ul className="flex flex-col gap-2">
          {failed.map((row) => (
            <RowCard key={row.seq ?? row.id} row={row} />
          ))}
        </ul>
      )}
    </div>
  )
}
