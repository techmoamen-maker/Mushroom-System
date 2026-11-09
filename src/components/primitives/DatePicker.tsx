import { COPY } from '@/src/lib/i18n'
import { daysInMonth, isoDateParts, isoDateShift, isoDateToday } from '@/src/lib/format'
import { FieldError, Label } from './Field'

/**
 * PLAN §2.3: day/month/year selects, prefilled with today in `Africa/Cairo`,
 * Western digits, and two one-tap chips (FE-7). No native `<input type=date>` —
 * its picker renders Latin and the layout differs per browser, which breaks the
 * RTL + Western-digit rule on the phones the farm actually uses.
 */
const YEARS_BACK = 5
const YEARS_AHEAD = 1

export interface DatePickerProps {
  id: string
  label: string
  /** ISO `YYYY-MM-DD` — the wire format every date field on the API uses. */
  value: string | null
  onValueChange: (iso: string) => void
  error?: string | null
  required?: boolean
  disabled?: boolean
  /** Restricts the year list for backfill screens; defaults to the working range. */
  anchorIso?: string | null
}

function optionList(count: number, offset = 1): { value: number; label: string }[] {
  return Array.from({ length: count }, (_, index) => ({ value: index + offset, label: String(index + offset) }))
}

const selectClasses =
  'min-h-[var(--size-touch)] w-full rounded-[var(--radius-field)] border border-line bg-surface-2 px-2 text-base tabular-nums text-ink disabled:bg-brand-50 disabled:text-brand-900/50'

export function DatePicker({
  id,
  label,
  value,
  onValueChange,
  error = null,
  required = false,
  disabled = false,
  anchorIso = null,
}: DatePickerProps): React.JSX.Element {
  const fallback = anchorIso ?? isoDateToday()
  const picked = isoDateParts(value) ?? isoDateParts(fallback)
  const year = picked?.year ?? Number(fallback.slice(0, 4))
  const month = picked?.month ?? 1
  const day = picked?.day ?? 1

  const thisYear = Number(isoDateToday().slice(0, 4))
  const years = optionList(YEARS_BACK + YEARS_AHEAD + 1, thisYear - YEARS_BACK)
  const days = optionList(daysInMonth(year, month))

  const emit = (nextYear: number, nextMonth: number, nextDay: number): void => {
    const clampedDay = Math.min(nextDay, daysInMonth(nextYear, nextMonth))
    onValueChange(
      `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`,
    )
  }

  const errorId = `${id}-error`
  const shownError = error ?? (value === null && required ? COPY.fields.errIncomplete : null)

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={`${id}-day`} required={required}>
        {label}
      </Label>
      <div className="grid grid-cols-[1fr_1.4fr_1fr] gap-2">
        <select
          id={`${id}-day`}
          aria-label={COPY.fields.day}
          className={selectClasses}
          disabled={disabled}
          value={day}
          onChange={(event) => emit(year, month, Number(event.target.value))}
        >
          {days.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <select
          id={`${id}-month`}
          aria-label={COPY.fields.month}
          className={selectClasses}
          disabled={disabled}
          value={month}
          onChange={(event) => emit(year, Number(event.target.value), day)}
        >
          {COPY.fields.monthNames.map((name, index) => (
            <option key={name} value={index + 1}>
              {`${index + 1} — ${name}`}
            </option>
          ))}
        </select>
        <select
          id={`${id}-year`}
          aria-label={COPY.fields.year}
          className={selectClasses}
          disabled={disabled}
          value={year}
          onChange={(event) => emit(Number(event.target.value), month, day)}
        >
          {years.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={disabled}
          className="min-h-[var(--size-touch)] rounded-[var(--radius-chip)] border border-line bg-surface-2 px-3 text-xs font-semibold text-gold-400 disabled:bg-brand-50 disabled:text-brand-900/50"
          onClick={() => onValueChange(isoDateShift(-1))}
        >
          {COPY.common.yesterday}
        </button>
        <button
          type="button"
          disabled={disabled}
          className="min-h-[var(--size-touch)] rounded-[var(--radius-chip)] border border-line bg-surface-2 px-3 text-xs font-semibold text-gold-400 disabled:bg-brand-50 disabled:text-brand-900/50"
          onClick={() => onValueChange(isoDateToday())}
        >
          {COPY.common.today}
        </button>
      </div>
      <FieldError id={errorId} message={shownError} />
    </div>
  )
}
