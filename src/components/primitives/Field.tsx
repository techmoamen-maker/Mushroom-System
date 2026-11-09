import type { ReactNode } from 'react'
import { COPY } from '@/src/lib/i18n'

export function Label({
  htmlFor,
  children,
  required = false,
}: {
  htmlFor: string
  children: ReactNode
  required?: boolean
}): React.JSX.Element {
  return (
    <label htmlFor={htmlFor} className="block text-sm font-semibold text-ink">
      {children}
      {required ? <span className="ms-1 text-xs font-normal text-danger-strong">({COPY.common.required})</span> : null}
    </label>
  )
}

export function FieldError({ id, message }: { id: string; message: string | null }): React.JSX.Element | null {
  if (message === null || message === '') {
    return null
  }
  return (
    <p id={id} role="alert" className="text-xs font-semibold text-danger-strong">
      {message}
    </p>
  )
}

export function Hint({ children }: { children: ReactNode }): React.JSX.Element {
  return <p className="text-xs text-ink-3">{children}</p>
}
