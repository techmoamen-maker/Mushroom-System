import type { ReactNode } from 'react'
import type { ChamberState } from '@/src/lib/data/schema/conventions'

/** Cards, chips, skeletons, headings — the only place surfaces and tints are defined. */

export function Card({
  children,
  className = '',
  as = 'div',
}: {
  children: ReactNode
  className?: string
  as?: 'div' | 'section' | 'li'
}): React.JSX.Element {
  const classes = `rounded-[var(--radius-card)] bg-surface-2 p-4 shadow-[var(--shadow-card)] border border-line ${className}`
  if (as === 'section') {
    return <section className={classes}>{children}</section>
  }
  if (as === 'li') {
    return <li className={classes}>{children}</li>
  }
  return <div className={classes}>{children}</div>
}

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info'

const CHIP_TONES: Record<Tone, string> = {
  // Text uses the -strong pairs so chip text passes AA (≥ 4.5:1) on the soft bg.
  neutral: 'bg-brand-50 text-ink-2',
  success: 'bg-success-soft text-success-strong',
  warning: 'bg-warning-soft text-warning-strong',
  danger: 'bg-danger-soft text-danger-strong',
  info: 'bg-info-soft text-info-strong',
}

export function Chip({
  children,
  tone = 'neutral',
  className = '',
}: {
  children: ReactNode
  tone?: Tone
  className?: string
}): React.JSX.Element {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-[var(--radius-chip)] px-3 py-1 text-xs font-semibold ${CHIP_TONES[tone]} ${className}`}
    >
      {children}
    </span>
  )
}

/**
 * Chamber status chip — PLAN §2.2. The Arabic word is the status; colour is
 * decoration only (FE-9: never colour-alone). Full class strings are literal so
 * Tailwind emits them.
 */
const CHAMBER_CHIP_CLASSES: Record<ChamberState, { chip: string; dot: string }> = {
  idle: { chip: 'bg-chamber-idle/20 text-ink', dot: 'bg-chamber-idle' },
  sanitation: { chip: 'bg-chamber-sanitation/20 text-brand-900', dot: 'bg-chamber-sanitation' },
  incubation: { chip: 'bg-chamber-incubation/20 text-brand-900', dot: 'bg-chamber-incubation' },
  casing: { chip: 'bg-chamber-casing/20 text-brand-900', dot: 'bg-chamber-casing' },
  cropping: { chip: 'bg-chamber-cropping/20 text-brand-900', dot: 'bg-chamber-cropping' },
  steam_out: { chip: 'bg-chamber-steam-out/20 text-brand-900', dot: 'bg-chamber-steam-out' },
  maintenance: { chip: 'bg-chamber-maintenance/20 text-ink', dot: 'bg-chamber-maintenance' },
}

export function ChamberChip({ state, label }: { state: ChamberState; label: string }): React.JSX.Element {
  const style = CHAMBER_CHIP_CLASSES[state]
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-[var(--radius-chip)] px-3 py-1 text-xs font-semibold ${style.chip}`}
      data-chamber-state={state}
    >
      <span aria-hidden="true" className={`size-2 rounded-full ${style.dot}`} />
      {label}
    </span>
  )
}

export function ChamberDot({ state }: { state: ChamberState }): React.JSX.Element {
  return <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${CHAMBER_CHIP_CLASSES[state].dot}`} />
}

export function Skeleton({ className = '' }: { className?: string }): React.JSX.Element {
  return <span aria-hidden="true" className={`block animate-shimmer rounded-[var(--radius-field)] bg-brand-100 ${className}`} />
}

export function SectionTitle({ children, id }: { children: ReactNode; id?: string }): React.JSX.Element {
  return (
    <h2 id={id} className="text-base font-semibold text-brand-700">
      {children}
    </h2>
  )
}

export function ScreenTitle({ children, subtitle = null }: { children: ReactNode; subtitle?: ReactNode }): React.JSX.Element {
  return (
    <header className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold text-brand-800">{children}</h1>
      {subtitle === null ? null : <p className="text-sm text-ink-2">{subtitle}</p>}
    </header>
  )
}
