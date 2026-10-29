import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, Search } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { Label, FieldError, Hint } from '@/src/components/primitives/Field'

export interface Option {
  value: string
  label: string
  hint?: string
  disabled?: boolean
}

/**
 * FE-7: one-tap entry. ≤8 options is a native select; more than that becomes a
 * search-filtered listbox so a farm with 40 items stays usable with gloves.
 */
export function Select({
  label,
  value,
  options,
  onChange,
  id,
  required = false,
  disabled = false,
  error = null,
  placeholder = null,
  hint = null,
  filterable,
}: {
  label: string
  value: string
  options: Option[]
  onChange: (value: string) => void
  id?: string
  required?: boolean
  disabled?: boolean
  error?: string | null
  placeholder?: string | null
  hint?: string | null
  filterable?: boolean
}): React.JSX.Element {
  const autoId = useId()
  const fieldId = id ?? `select-${autoId}`
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const wantsFilter = filterable ?? options.length > 8
  const errorId = `${fieldId}-error`

  const selected = useMemo(() => options.find((option) => option.value === value) ?? null, [options, value])
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (term === '') {
      return options
    }
    return options.filter((option) => option.label.toLowerCase().includes(term))
  }, [options, search])

  useEffect(() => {
    if (!open) {
      return
    }
    const onDocClick = (event: MouseEvent): void => {
      if (boxRef.current !== null && !boxRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  if (!wantsFilter) {
    return (
      <div className="flex flex-col gap-1">
        <Label htmlFor={fieldId} required={required}>
          {label}
        </Label>
        <div className="relative">
          <select
            id={fieldId}
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            aria-invalid={error !== null}
            aria-describedby={error === null ? undefined : errorId}
            className="w-full appearance-none rounded-[var(--radius-field)] border border-line bg-surface-2 ps-3 pe-9 text-sm text-ink disabled:bg-brand-50"
          >
            {placeholder === null ? null : <option value="">{placeholder}</option>}
            {options.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled === true}>
                {option.hint === undefined ? option.label : `${option.label} — ${option.hint}`}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden="true"
            size={16}
            className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-ink-3"
          />
        </div>
        {hint === null ? null : <Hint>{hint}</Hint>}
        <FieldError id={errorId} message={error} />
      </div>
    )
  }

  const pick = (option: Option): void => {
    if (option.disabled === true) {
      return
    }
    onChange(option.value)
    setOpen(false)
    setSearch('')
  }

  return (
    <div className="flex flex-col gap-1" ref={boxRef}>
      <Label htmlFor={fieldId} required={required}>
        {label}
      </Label>
      <button
        type="button"
        id={fieldId}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={error !== null}
        aria-describedby={error === null ? undefined : errorId}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setOpen(true)
          }
        }}
        className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-field)] border border-line bg-surface-2 px-3 py-2 text-start text-sm text-ink disabled:bg-brand-50"
      >
        <span className={selected === null ? 'text-ink-3' : ''}>{selected?.label ?? placeholder ?? COPY.common.search}</span>
        <ChevronDown aria-hidden="true" size={16} data-flip="true" className={open ? 'rotate-180' : ''} />
      </button>

      {open ? (
        <div className="rounded-[var(--radius-card)] border border-line bg-surface-2 p-2 shadow-[var(--shadow-modal)]">
          <div className="mb-2 flex items-center gap-2 rounded-[var(--radius-field)] border border-line px-2">
            <Search aria-hidden="true" size={16} className="text-ink-3" />
            <input
              autoFocus
              type="text"
              value={search}
              placeholder={COPY.common.search}
              aria-label={COPY.common.search}
              onChange={(event) => {
                setSearch(event.target.value)
                setActiveIndex(0)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setOpen(false)
                }
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setActiveIndex((index) => Math.min(visible.length - 1, index + 1))
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setActiveIndex((index) => Math.max(0, index - 1))
                }
                if (event.key === 'Enter') {
                  const option = visible[activeIndex]
                  if (option !== undefined) {
                    pick(option)
                  }
                }
              }}
              className="w-full bg-transparent py-2 text-sm text-ink outline-none"
            />
          </div>
          <ul role="listbox" aria-label={label} className="max-h-56 overflow-y-auto">
            {visible.length === 0 ? <li role="presentation" className="px-2 py-3 text-sm text-ink-3">{COPY.common.noResults}</li> : null}
            {visible.map((option, index) => (
              <li key={option.value} role="presentation">
                {/* ARIA forbids a focusable element inside `role=option`, so the button *is* the option. */}
                <button
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  disabled={option.disabled === true}
                  onClick={() => pick(option)}
                  className={`flex w-full flex-col rounded-[var(--radius-field)] px-2 py-2 text-start text-sm hover:bg-brand-50 disabled:text-ink-3 ${
                    index === activeIndex ? 'bg-brand-50' : ''
                  }`}
                >
                  <span className="font-semibold text-ink">{option.label}</span>
                  {option.hint === undefined ? null : <span className="text-xs text-ink-3">{option.hint}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {hint === null ? null : <Hint>{hint}</Hint>}
      <FieldError id={errorId} message={error} />
    </div>
  )
}
