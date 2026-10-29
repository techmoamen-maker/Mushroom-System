import type { ReactNode } from 'react'
import { CircleSlash } from 'lucide-react'
import { Button } from '@/src/components/primitives/Button'

export function EmptyState({
  title,
  helper = null,
  action = null,
}: {
  title: string
  helper?: ReactNode
  action?: ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-2 rounded-[var(--radius-card)] border border-dashed border-line bg-surface-2 p-6 text-center">
      <CircleSlash aria-hidden="true" className="text-ink-3" size={28} />
      <p className="text-base font-semibold text-ink">{title}</p>
      {helper === null ? null : <p className="text-sm text-ink-2">{helper}</p>}
      {action}
    </div>
  )
}

export function EmptyLink({
  title,
  helper,
  label,
  onAction,
}: {
  title: string
  helper?: string
  label: string
  onAction: () => void
}): React.JSX.Element {
  return (
    <EmptyState
      title={title}
      helper={helper}
      action={
        <Button variant="secondary" onClick={onAction}>
          {label}
        </Button>
      }
    />
  )
}
