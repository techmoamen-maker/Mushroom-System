import type { ReactNode } from 'react'

/**
 * FE-2: every Latin or digit run inside Arabic text is isolated with `<bdi dir="ltr">`
 * (chamber codes, batch ids, invoice numbers, money, correlation ids, units).
 */
export function Bdi({ children, className }: { children: ReactNode; className?: string }): React.JSX.Element {
  return (
    <bdi dir="ltr" lang="en" className={className}>
      {children}
    </bdi>
  )
}
