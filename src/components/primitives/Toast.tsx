import { X } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { Bdi } from '@/src/components/Bdi'
import { getRuntime, type ToastTone } from '@/src/hooks/runtime'
import { useToasts } from '@/src/hooks/useSyncState'

const TONE_CLASSES: Record<ToastTone, string> = {
  success: 'bg-success-soft text-success border-success',
  error: 'bg-danger-soft text-danger-strong border-danger',
  warning: 'bg-warning-soft text-warning border-warning',
  info: 'bg-info-soft text-info border-info',
}

/** Bottom stack (PLAN §2.3): 4 s for success, sticky with dismiss for errors. */
export function ToastHost(): React.JSX.Element | null {
  const runtime = getRuntime()
  const toasts = useToasts()
  if (toasts.length === 0) {
    return null
  }
  return (
    <div
      aria-live="polite"
      className="fixed bottom-[calc(var(--size-bar)+var(--float-toast-offset))] start-4 z-50 flex w-[min(92vw,26rem)] flex-col gap-2"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`animate-toast-in flex items-start gap-2 rounded-[var(--radius-card)] border p-3 text-sm font-semibold shadow-[var(--shadow-card)] ${TONE_CLASSES[toast.tone]}`}
        >
          <p className="flex-1">
            {toast.text}
            {toast.correlationId === null ? null : (
              <>
                {' — '}
                <Bdi className="text-xs">{toast.correlationId}</Bdi>
              </>
            )}
          </p>
          <button
            type="button"
            aria-label={COPY.common.close}
            onClick={() => runtime.dismissToast(toast.id)}
            className="shrink-0 rounded-[var(--radius-field)] p-1"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  )
}
