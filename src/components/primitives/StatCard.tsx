import type { ReactNode } from 'react'
import { COPY } from '@/src/lib/i18n'
import { Skeleton, Card } from '@/src/components/primitives/Surface'
import { Bdi } from '@/src/components/Bdi'

type Tone = 'neutral' | 'positive' | 'negative'

const VALUE_TONES: Record<Tone, string> = {
  neutral: 'text-ink',
  positive: 'text-success',
  negative: 'text-danger-strong',
}

/**
 * FE-5: a StatCard renders a server field. It receives an already-formatted
 * string and never does arithmetic — the caller picks the formatter.
 */
export function StatCard({
  title,
  value,
  hint = null,
  tone = 'neutral',
  loading = false,
  footer = null,
  id,
}: {
  title: string
  value: string | null
  hint?: ReactNode
  tone?: Tone
  loading?: boolean
  footer?: ReactNode
  id?: string
}): React.JSX.Element {
  return (
    <Card as="section" className="flex flex-col gap-1">
      <h3 id={id} className="text-sm font-semibold text-ink-2">
        {title}
      </h3>
      {loading ? (
        <Skeleton className="h-8 w-24" />
      ) : (
        <p className={`text-2xl font-bold tabular-nums ${VALUE_TONES[tone]}`}>
          {value === null ? COPY.common.notAvailable : <Bdi>{value}</Bdi>}
        </p>
      )}
      {hint === null ? null : <p className="text-xs text-ink-3">{hint}</p>}
      {footer}
    </Card>
  )
}
