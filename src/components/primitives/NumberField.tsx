import { COPY } from '@/src/lib/i18n'
import { textToMilli } from '@/src/lib/format'
import { parseEgpToPiastres } from '@/src/lib/money'
import { FieldError, Hint, Label } from './Field'

/**
 * FE-6: the field never floats. It collects text, sanitises it, and hands the
 * screen an integer through `parseNumberField` — money through `parseEgpToPiastres`
 * (the only parser in the codebase), quantities through the ×1000 helpers.
 */
export type NumberFieldMode = 'money' | 'weight' | 'count'

const DECIMALS: Record<NumberFieldMode, number> = { money: 2, weight: 3, count: 0 }
const WHOLE_DIGITS = 12
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'
const ERRORS: Record<NumberFieldMode, string> = {
  money: COPY.fields.errMoney,
  weight: COPY.fields.errWeight,
  count: COPY.fields.errCount,
}
const HINTS: Record<NumberFieldMode, string> = {
  money: COPY.fields.hintMoney,
  weight: COPY.fields.hintWeight,
  count: COPY.fields.hintCount,
}

/** Egyptian keyboards type Arabic-Indic digits and `٫`; the app always shows Western. */
function toWesternDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)))
    .replace(/٫/g, '.')
}

export function sanitizeNumber(mode: NumberFieldMode, raw: string): string {
  const parts = toWesternDigits(raw).replace(/[^0-9.]/g, '').split('.')
  const whole = (parts[0] ?? '').slice(0, WHOLE_DIGITS)
  if (parts.length === 1) {
    return whole
  }
  const allowed = DECIMALS[mode]
  if (allowed === 0) {
    return whole
  }
  return `${whole}.${(parts[1] ?? '').slice(0, allowed)}`
}

/** Text → the integer the API wants: piastres, `qty_milli`/`*_g`, or a plain count. */
export function parseNumberField(mode: NumberFieldMode, text: string): number | null {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed === '.') {
    return null
  }
  if (mode === 'money') {
    try {
      return parseEgpToPiastres(trimmed)
    } catch {
      return null
    }
  }
  if (mode === 'weight') {
    return textToMilli(trimmed)
  }
  return /^\d{1,12}$/.test(trimmed) ? Number(trimmed) : null
}

/** Validation copy for a whole value: null when the text parses, or while typing. */
export function numberFieldError(mode: NumberFieldMode, text: string): string | null {
  const trimmed = text.trim()
  // A trailing dot is a half-typed amount, not a wrong one — never flag it mid-entry.
  if (trimmed === '' || trimmed === '.' || trimmed.endsWith('.')) {
    return null
  }
  return parseNumberField(mode, text) === null ? ERRORS[mode] : null
}

export interface NumberFieldProps {
  id: string
  label: string
  mode: NumberFieldMode
  value: string
  onValueChange: (value: string) => void
  error?: string | null
  hint?: string | null
  required?: boolean
  disabled?: boolean
  placeholder?: string
  unit?: string | null
  'data-testid'?: string
}

export function NumberField({
  id,
  label,
  mode,
  value,
  onValueChange,
  error = null,
  hint = null,
  required = false,
  disabled = false,
  placeholder = '',
  unit = null,
  'data-testid': testId,
}: NumberFieldProps): React.JSX.Element {
  const errorId = `${id}-error`
  const shownError = error ?? numberFieldError(mode, value)
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} required={required}>
        {label}
      </Label>
      <div className="relative flex items-center">
        <input
          id={id}
          data-testid={testId}
          dir="ltr"
          type="text"
          inputMode={mode === 'count' ? 'numeric' : 'decimal'}
          autoComplete="off"
          disabled={disabled}
          placeholder={placeholder}
          value={value}
          aria-invalid={shownError !== null}
          aria-describedby={shownError !== null ? errorId : undefined}
          className={`min-h-[var(--size-touch)] w-full rounded-[var(--radius-field)] border border-line bg-surface-2 px-3 py-2 text-end text-base tabular-nums text-ink disabled:bg-brand-50 disabled:text-brand-900/50${
            unit === null ? '' : 'pe-12'
          }`}
          onChange={(event) => onValueChange(sanitizeNumber(mode, event.target.value))}
        />
        {unit === null ? null : (
          <span className="pointer-events-none absolute end-3 text-xs font-semibold text-ink-3">{unit}</span>
        )}
      </div>
      <FieldError id={errorId} message={shownError} />
      {shownError !== null || hint === null ? null : <Hint>{`${hint} — ${HINTS[mode]}`}</Hint>}
    </div>
  )
}
