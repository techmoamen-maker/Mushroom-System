import { DERIVED_FIELDS, type CollectionName } from '../../src/lib/data/schema'
import { ApiError } from './errors'
import { isIsoUtc } from './validate'

export type Direction = 'asc' | 'desc'
export type WhereOp = '==' | '!=' | '>=' | '<=' | 'in'

export interface FilterSpec {
  field: string
  op: WhereOp
}

export type FieldSpec =
  | { t: 'text'; max?: number; nullable?: boolean }
  | { t: 'id'; nullable?: boolean }
  | { t: 'int'; min?: number; max?: number; nullable?: boolean }
  | { t: 'bool'; nullable?: boolean }
  | { t: 'date'; nullable?: boolean }
  | { t: 'iso'; nullable?: boolean }
  | { t: 'enum'; values: readonly string[]; nullable?: boolean }
  | { t: 'enumArray'; values: readonly string[] }
  | { t: 'phaseTemplate' }

export const text = (max = 500): FieldSpec => ({ t: 'text', max })
export const textOrNull = (max = 500): FieldSpec => ({ t: 'text', max, nullable: true })
export const idField = (): FieldSpec => ({ t: 'id' })
export const idOrNull = (): FieldSpec => ({ t: 'id', nullable: true })
export const int = (min = 0, max = Number.MAX_SAFE_INTEGER): FieldSpec => ({ t: 'int', min, max })
export const intOrNull = (min = 0, max = Number.MAX_SAFE_INTEGER): FieldSpec => ({
  t: 'int',
  min,
  max,
  nullable: true,
})
export const bool = (): FieldSpec => ({ t: 'bool' })
export const dateField = (): FieldSpec => ({ t: 'date' })
export const dateOrNull = (): FieldSpec => ({ t: 'date', nullable: true })
export const isoField = (): FieldSpec => ({ t: 'iso' })
export const isoOrNull = (): FieldSpec => ({ t: 'iso', nullable: true })
export const enumOf = (values: readonly string[]): FieldSpec => ({ t: 'enum', values })
export const enumOrNull = (values: readonly string[]): FieldSpec => ({
  t: 'enum',
  values,
  nullable: true,
})
export const enumArray = (values: readonly string[]): FieldSpec => ({ t: 'enumArray', values })
export const phaseTemplate = (): FieldSpec => ({ t: 'phaseTemplate' })

export interface ResourceConfig {
  segment: string
  collection: CollectionName
  read: string
  create: string | null
  update: string | null
  remove: string | null
  fields: Record<string, FieldSpec>
  required: readonly string[]
  filters: Record<string, FilterSpec>
  sortField?: string
  sortable?: readonly string[]
  direction?: Direction
  cycleField?: string
  appendOnly?: boolean
  numericId?: boolean
  derivedExtra?: readonly string[]
  ownerOnly?: boolean
  validate?: (data: Record<string, unknown>, mode: 'create' | 'update') => void
  guardUpdate?: (current: Record<string, unknown>, patch: Record<string, unknown>) => void
  updateWindowHours?: number
  sanitize?: (doc: Record<string, unknown>) => Record<string, unknown>
}

export function parseFieldValue(spec: FieldSpec, raw: unknown, field: string): unknown {
  if (raw === null) {
    if ('nullable' in spec && spec.nullable === true) {
      return null
    }
    throw ApiError.make('VALIDATION_FAILED', { field, reason: 'null not allowed' })
  }
  switch (spec.t) {
    case 'text': {
      if (typeof raw !== 'string') {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      const normalised = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
      if (normalised.length === 0 || normalised.length > (spec.max ?? 500)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return normalised
    }
    case 'id': {
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > 120 || /\s/.test(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    }
    case 'int': {
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      if (
        raw < (spec.min ?? Number.MIN_SAFE_INTEGER) ||
        raw > (spec.max ?? Number.MAX_SAFE_INTEGER)
      ) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    }
    case 'bool':
      if (typeof raw !== 'boolean') {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    case 'date':
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    case 'iso':
      if (typeof raw !== 'string' || !isIsoUtc(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw
    case 'enum':
      if (typeof raw !== 'string' || !spec.values.includes(raw)) {
        throw ApiError.make('VALIDATION_FAILED', { field, allowed: spec.values })
      }
      return raw
    case 'enumArray':
      if (
        !Array.isArray(raw) ||
        raw.length > 20 ||
        !raw.every((value) => typeof value === 'string' && spec.values.includes(value))
      ) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return [...new Set(raw)]
    case 'phaseTemplate': {
      if (!Array.isArray(raw) || raw.length > 12) {
        throw ApiError.make('VALIDATION_FAILED', { field })
      }
      return raw.map((item) => {
        if (typeof item !== 'object' || item === null) {
          throw ApiError.make('VALIDATION_FAILED', { field })
        }
        const record = item as Record<string, unknown>
        const phase = record['phase']
        const minDays = record['min_days']
        const maxDays = record['max_days']
        const defaultDays = record['default_days']
        if (
          typeof phase !== 'string' ||
          typeof minDays !== 'number' ||
          typeof maxDays !== 'number' ||
          typeof defaultDays !== 'number' ||
          !Number.isSafeInteger(minDays) ||
          !Number.isSafeInteger(maxDays) ||
          !Number.isSafeInteger(defaultDays) ||
          minDays < 0 ||
          maxDays < minDays ||
          defaultDays < minDays ||
          defaultDays > maxDays
        ) {
          throw ApiError.make('VALIDATION_FAILED', { field })
        }
        return { phase, min_days: minDays, max_days: maxDays, default_days: defaultDays }
      })
    }
    default: {
      const exhaustive: never = spec
      throw new Error(`unhandled field kind: ${JSON.stringify(exhaustive)}`)
    }
  }
}

export function rejectDerivedFields(
  collection: CollectionName,
  body: Record<string, unknown>,
  derivedExtra: readonly string[] = [],
): void {
  const derived = [...(DERIVED_FIELDS[collection] ?? []), ...derivedExtra]
  for (const field of derived) {
    if (body[field] !== undefined) {
      throw ApiError.make('FIELD_DERIVED', { field })
    }
  }
}

export function parseWriteBody(
  config: ResourceConfig,
  body: unknown,
  mode: 'create' | 'update',
): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  const record = body as Record<string, unknown>
  rejectDerivedFields(config.collection, record, config.derivedExtra)
  const out: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(record)) {
    if (value === undefined) {
      continue
    }
    const spec = config.fields[field]
    if (spec === undefined) {
      throw ApiError.make('VALIDATION_FAILED', { field, reason: 'unknown field' })
    }
    out[field] = parseFieldValue(spec, value, field)
  }
  if (mode === 'create') {
    for (const field of config.required) {
      if (out[field] === undefined) {
        throw ApiError.make('VALIDATION_FAILED', { field, reason: 'required' })
      }
    }
  } else if (Object.keys(out).length === 0) {
    throw ApiError.make('VALIDATION_FAILED', { reason: 'empty patch' })
  }
  config.validate?.(out, mode)
  return out
}
