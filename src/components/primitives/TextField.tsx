import { FieldError, Hint, Label } from '@/src/components/primitives/Field'

/**
 * Free-text entry (cycle number, close note, reason). One anatomy with
 * `NumberField`: visible label, `aria-describedby` error, 44px target (FE-9).
 */

interface BaseProps {
  id: string
  label: string
  value: string
  onValueChange: (value: string) => void
  error?: string | null
  hint?: string | null
  required?: boolean
  disabled?: boolean
  maxLength?: number
  placeholder?: string
}

const INPUT_CLASSES =
  'min-h-[var(--size-touch)] w-full rounded-[var(--radius-field)] border border-line bg-surface-2 px-3 py-2 text-base text-ink disabled:bg-brand-50 disabled:text-brand-900/50'

function describedBy(id: string, message: string | null): string | undefined {
  return message === null || message === '' ? undefined : `${id}-error`
}

export function TextField({
  id,
  label,
  value,
  onValueChange,
  error = null,
  hint = null,
  required = false,
  disabled = false,
  maxLength = undefined,
  placeholder = '',
}: BaseProps): React.JSX.Element {
  const message = error ?? null
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} required={required}>
        {label}
      </Label>
      <input
        id={id}
        type="text"
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder}
        maxLength={maxLength}
        value={value}
        aria-invalid={message !== null}
        aria-describedby={describedBy(id, message)}
        className={INPUT_CLASSES}
        onChange={(event) => onValueChange(event.target.value)}
      />
      <FieldError id={`${id}-error`} message={message} />
      {message !== null || hint === null ? null : <Hint>{hint}</Hint>}
    </div>
  )
}

export function TextArea({
  id,
  label,
  value,
  onValueChange,
  error = null,
  hint = null,
  required = false,
  disabled = false,
  maxLength = 1000,
  placeholder = '',
}: BaseProps): React.JSX.Element {
  const message = error ?? null
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} required={required}>
        {label}
      </Label>
      <textarea
        id={id}
        rows={3}
        disabled={disabled}
        placeholder={placeholder}
        maxLength={maxLength}
        value={value}
        aria-invalid={message !== null}
        aria-describedby={describedBy(id, message)}
        className={`${INPUT_CLASSES} resize-y`}
        onChange={(event) => onValueChange(event.target.value)}
      />
      <FieldError id={`${id}-error`} message={message} />
      {message !== null || hint === null ? null : <Hint>{hint}</Hint>}
    </div>
  )
}
