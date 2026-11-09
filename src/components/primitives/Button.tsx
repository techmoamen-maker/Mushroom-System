import { Loader2 } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost'
type Size = 'default' | 'key'

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:bg-brand-200',
  secondary: 'bg-surface-2 text-ink border border-line hover:bg-ink/10',
  danger: 'bg-danger text-white hover:bg-danger disabled:bg-danger-soft disabled:text-danger-strong',
  ghost: 'bg-transparent text-ink-2 hover:bg-ink/10',
}

const SIZES: Record<Size, string> = {
  default: 'min-h-[var(--size-touch)] px-4 text-sm',
  key: 'min-h-[var(--size-key)] px-5 text-base',
}

/** `ComponentProps<'button'>` carries `ref` in React 19, so a screen can focus a button. */
export interface ButtonProps extends ComponentProps<'button'> {
  variant?: Variant
  size?: Size
  loading?: boolean
  icon?: ReactNode
  block?: boolean
}

export function Button({
  variant = 'primary',
  size = 'default',
  loading = false,
  icon = null,
  block = false,
  className = '',
  children,
  disabled,
  ...rest
}: ButtonProps): React.JSX.Element {
  const classes = [
    'inline-flex items-center justify-center gap-2 rounded-[var(--radius-field)] font-semibold',
    'transition-colors duration-150 disabled:cursor-not-allowed',
    VARIANTS[variant],
    SIZES[size],
    block ? 'w-full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button type="button" className={classes} disabled={disabled || loading} {...rest}>
      {loading ? <Loader2 size={18} aria-hidden="true" className="animate-spin-slow" /> : icon}
      {children}
    </button>
  )
}

export function IconButton({
  label,
  icon,
  className = '',
  ...rest
}: ComponentProps<'button'> & { label: string; icon: ReactNode }): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      className={`inline-flex size-[var(--size-touch)] items-center justify-center rounded-[var(--radius-field)] text-ink-2 hover:bg-ink/10 ${className}`}
      {...rest}
    >
      {icon}
    </button>
  )
}
