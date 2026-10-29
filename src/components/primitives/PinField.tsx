import { COPY } from '@/src/lib/i18n'
import { sanitizeNumber } from './NumberField'
import { FieldError, Hint, Label } from './Field'

/**
 * A 4-digit PIN field — the `NumberField` shape (FE-6 sanitise-on-type, Western digits
 * only) with the server's rule baked in: `/^\d{4}$/` is what `POST /users` and
 * `POST /auth/pin` accept. It is a form field, not the lock screen's keypad: a PIN typed
 * inside a longer form has to be readable while the farmer checks the name above it.
 */
const PIN_LENGTH = 4
const PIN_PATTERN = /^\d{4}$/

export interface PinFieldProps {
  id: string
  label: string
  value: string
  onValueChange: (value: string) => void
  error?: string | null
  hint?: string | null
  required?: boolean
  'data-testid'?: string
}

export function PinField({
  id,
  label,
  value,
  onValueChange,
  error = null,
  hint = null,
  required = true,
  'data-testid': testId,
}: PinFieldProps): React.JSX.Element {
  const errorId = `${id}-error`
  // Half-typed digits are not a wrong PIN; the submit is what refuses them.
  const shownError = error ?? (value.length === PIN_LENGTH && !PIN_PATTERN.test(value) ? COPY.users.errPin : null)
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} required={required}>
        {label}
      </Label>
      <input
        id={id}
        data-testid={testId}
        dir="ltr"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        value={value}
        aria-invalid={shownError !== null}
        aria-describedby={shownError !== null ? errorId : undefined}
        className="min-h-[var(--size-touch)] w-full rounded-[var(--radius-field)] border border-line bg-surface-2 px-3 py-2 text-center text-lg font-bold tracking-[0.5em] tabular-nums text-ink"
        onChange={(event) => onValueChange(sanitizeNumber('count', event.target.value).slice(0, PIN_LENGTH))}
      />
      <FieldError id={errorId} message={shownError} />
      {hint === null ? null : <Hint>{hint}</Hint>}
    </div>
  )
}
