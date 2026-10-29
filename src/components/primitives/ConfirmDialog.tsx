import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { COPY } from '@/src/lib/i18n'
import { Button } from './Button'

/**
 * PLAN §2.3 + FE-9: a modal that keeps RTL, traps focus, closes on Escape, and
 * puts the danger colour only on a destructive action. Rendered in a portal so a
 * parent's `overflow` can never clip it.
 */
export interface ConfirmDialogProps {
  open: boolean
  title: string
  body?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

export function ConfirmDialog({
  open,
  title,
  body = null,
  confirmLabel,
  cancelLabel = COPY.common.cancel,
  destructive = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps): React.JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    const previous = document.activeElement
    confirmRef.current?.focus()

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
        return
      }
      if (event.key !== 'Tab' || panelRef.current === null) {
        return
      }
      const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (nodes.length === 0) {
        return
      }
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === document.body)) {
        event.preventDefault()
        last?.focus()
        return
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault()
        first?.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (previous instanceof HTMLElement) {
        previous.focus()
      }
    }
  }, [open, onCancel])

  if (!open) {
    return null
  }

  return createPortal(
    <div dir="rtl" lang="ar" className="fixed inset-0 z-[60] flex items-end justify-center bg-ink/40 p-4 sm:items-center">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="animate-sheet-in w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface-2 p-4 shadow-[var(--shadow-modal)]"
      >
        <h2 id="confirm-dialog-title" className="text-lg font-semibold text-brand-700">
          {title}
        </h2>
        {body === null ? null : <div className="mt-2 text-sm text-ink-2">{body}</div>}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant={destructive ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={busy}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
