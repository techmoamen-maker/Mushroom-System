import { useNavigate } from 'react-router-dom'
import { AlertTriangle, Check, CloudOff, RefreshCw } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { formatTime } from '@/src/lib/format'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import type { SyncState } from '@/src/hooks/runtime'

const TEXT: Record<SyncState, string> = {
  idle: COPY.sync.idle,
  pending: COPY.sync.pending,
  offline: COPY.sync.offline,
  failed: COPY.sync.failed,
  blocked: COPY.sync.blocked,
}

const CLASSES: Record<SyncState, string> = {
  idle: 'bg-success-soft text-success',
  pending: 'bg-warning-soft text-warning',
  offline: 'bg-info-soft text-info',
  failed: 'bg-danger-soft text-danger-strong',
  blocked: 'bg-danger-soft text-danger-strong',
}

/** The one global write-state pill (PLAN §3.4) — `aria-live` so it is announced. */
export function SyncBadge(): React.JSX.Element {
  const snapshot = useSyncSnapshot()
  const navigate = useNavigate()
  const tappable = snapshot.state === 'failed' || snapshot.state === 'blocked'
  const icon =
    snapshot.state === 'idle' ? (
      <Check size={14} aria-hidden="true" />
    ) : snapshot.state === 'offline' ? (
      <CloudOff size={14} aria-hidden="true" />
    ) : snapshot.state === 'pending' ? (
      <RefreshCw size={14} aria-hidden="true" className="animate-spin-slow" />
    ) : (
      <AlertTriangle size={14} aria-hidden="true" />
    )

  const body = (
    <>
      {icon}
      <span>{TEXT[snapshot.state]}</span>
      {snapshot.pendingCount > 0 ? (
        <span className="font-bold">
          ({snapshot.pendingCount} {COPY.sync.pendingCount})
        </span>
      ) : null}
      {snapshot.state === 'idle' && snapshot.lastSyncAt !== null ? (
        <span className="text-xs opacity-80">{formatTime(snapshot.lastSyncAt)}</span>
      ) : null}
    </>
  )

  const classes = `inline-flex max-w-full items-center gap-2 rounded-[var(--radius-chip)] px-3 py-2 text-xs font-semibold ${CLASSES[snapshot.state]}`

  return (
    <div aria-live="polite" className="fixed bottom-[calc(var(--size-bar)+var(--float-badge-offset))] start-4 z-40">
      {tappable ? (
        <button type="button" className={classes} onClick={() => navigate('/outbox-failed')}>
          {body}
        </button>
      ) : (
        <span className={classes}>{body}</span>
      )}
    </div>
  )
}
