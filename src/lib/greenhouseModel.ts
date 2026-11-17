import { COPY } from './i18n'
import { LOCAL_ID_PREFIX } from './cycleRules'
import { parseNumberField } from '@/src/components/primitives/NumberField'
import type { ChamberRow } from './chambers'

export interface GreenhouseDraft {
  code: string
  name: string
  isOwned: boolean
  shelfAreaM2: string
  statusOverride: string
}

export type GreenhouseFieldError = 'code' | 'name' | 'shelfArea'

export function greenhouseBody(draft: GreenhouseDraft): {
  errors: Partial<Record<GreenhouseFieldError, string>>
  body: Record<string, unknown> | null
} {
  const errors: Partial<Record<GreenhouseFieldError, string>> = {}
  const code = draft.code.trim()
  if (code === '' || code.length > 20) {
    errors.code = COPY.chamber.errCode
  }
  const name = draft.name.trim()
  if (name === '' || name.length > 120) {
    errors.name = COPY.chamber.errName
  }
  const shelf = draft.shelfAreaM2.trim() === '' ? null : parseNumberField('count', draft.shelfAreaM2)
  if (draft.shelfAreaM2.trim() !== '' && (shelf === null || shelf < 0)) {
    errors.shelfArea = COPY.fields.errCount
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  const body: Record<string, unknown> = {
    code,
    name,
    is_owned: draft.isOwned,
  }
  body.shelf_area_cm2 = shelf === null ? null : shelf * 10000
  body.status_override = draft.statusOverride === '' ? null : draft.statusOverride
  return { errors, body }
}

export function dedupeGreenhouses(rows: readonly ChamberRow[]): ChamberRow[] {
  const seen = new Set<string>()
  const out: ChamberRow[] = []
  for (const row of rows) {
    if (seen.has(row.id)) {
      continue
    }
    seen.add(row.id)
    out.push(row)
  }
  return out
}

export function isLocalId(id: string): boolean {
  return id.startsWith(LOCAL_ID_PREFIX)
}

export function duplicateCode(rows: readonly ChamberRow[], code: string, excludeId: string | null = null): boolean {
  const needle = code.trim().toLowerCase()
  if (needle === '') {
    return false
  }
  return rows.some((row) => row.id !== excludeId && row.code.trim().toLowerCase() === needle)
}