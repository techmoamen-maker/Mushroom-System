import schema from '../schema'
import type { WhereFilter } from './db'

/**
 * Which index (if any) can serve a read, decided from the live `convex/schema.ts`.
 *
 * `lib/db.ts:scanAll` walks a whole table and then filters in memory; `schema.ts` declares 106 indexes
 * that almost nothing asks for. This module is the bridge: it reads the schema object at runtime and
 * answers, for a given collection and filter set, either "ask the database for this index range" or
 * "no declared index can serve this, so scan — and here is why".
 *
 * The plan is derived, never typed out by hand, so there is no second list of index names to rot and no
 * way for a read to ask for an index the schema does not declare. A wrong name would be a runtime error
 * on the deployment (and `convex-test` throws `… is not declared in the schema`), which
 * `src/test/backend/p10/indexed-reads.test.ts` pins.
 *
 * ## Why narrowing cannot change the answer
 *
 * The caller keeps applying every filter it did before (`lib/db.ts:matchesFilter`); the index only
 * removes rows that the filter would have removed anyway. That is only true if each pushed term means
 * the same thing in both engines, so two divergences are fenced off:
 *
 * 1. **Value type.** `matchesFilter('==')` is `===`, while an index compares encoded key bytes. A string
 *    bound against a numeric field would match nothing in the index yet compare equal in memory under no
 *    circumstance, and a range bound would silently disagree (`compareValues` falls back to `String()`
 *    when the two sides differ in type). So a term is pushed only when the field's own validator admits
 *    that value's type.
 * 2. **Null ordering.** An index sorts `null` *before* every other value; `compareValues` sorts it
 *    *last*. A range bound on a nullable column could therefore drop a row the scan kept. So equality is
 *    pushed on nullable fields (a `null` never equals a concrete value in either engine) but a range is
 *    pushed only on a field that is required and cannot hold `null`.
 *
 * `in`, `!=` and any term that skips an index field stay residual and keep being filtered in memory,
 * exactly as before.
 */

export interface IndexTerm {
  readonly op: 'eq' | 'gt' | 'gte' | 'lt' | 'lte'
  readonly field: string
  readonly value: unknown
}

export type ReadPlan =
  | {
      readonly kind: 'index'
      readonly index: string
      readonly terms: readonly IndexTerm[]
      /** Filters no pushed term covers. The caller must still apply every one of them. */
      readonly residual: readonly WhereFilter[]
    }
  | {
      readonly kind: 'scan'
      /** Why no declared index can serve this read. This is the "explicit, inspectable" half. */
      readonly reason: string
    }

interface IndexShape {
  readonly name: string
  readonly fields: readonly string[]
}

interface FieldShape {
  /** Value kinds the field can hold, `null` excluded. Empty for a field the table does not declare. */
  readonly kinds: readonly string[]
  readonly literals: readonly unknown[]
  readonly admitsNull: boolean
  readonly required: boolean
}

interface TableShape {
  readonly indexes: readonly IndexShape[]
  readonly fields: ReadonlyMap<string, FieldShape>
}

const NO_FIELD: FieldShape = { kinds: [], literals: [], admitsNull: true, required: false }

/** `null` means the collection is not in the schema; caching it keeps the miss cheap too. */
const cache = new Map<string, TableShape | null>()

/** Flattens unions and records the kinds a field can actually hold. */
function collectFields(validator: any, into: string[], literals: unknown[], nullRef: { yes: boolean }): void {
  if (validator === undefined || validator === null) {
    return
  }
  switch (validator.kind) {
    case 'union':
      for (const member of (validator.members ?? []) as any[]) {
        collectFields(member, into, literals, nullRef)
      }
      return
    case 'optional':
      collectFields(validator.value, into, literals, nullRef)
      return
    case 'null':
      nullRef.yes = true
      return
    case 'literal':
      literals.push(validator.value)
      into.push('literal')
      return
    default:
      if (typeof validator.kind === 'string') {
        into.push(validator.kind)
      }
  }
}

function tableShape(collection: string): TableShape | null {
  if (cache.has(collection)) {
    return cache.get(collection) as TableShape | null
  }
  const tables = (schema as unknown as { tables: Record<string, any> }).tables
  const definition = tables[collection]
  if (definition === undefined) {
    cache.set(collection, null)
    return null
  }
  const indexes: IndexShape[] = (definition.indexes as Array<{ indexDescriptor: string; fields: string[] }>).map(
    (index) => ({ name: index.indexDescriptor, fields: [...index.fields] }),
  )
  const fields = new Map<string, FieldShape>()
  const fieldValidators = (definition.validator as { fields?: Record<string, any> } | undefined)?.fields ?? {}
  for (const [name, validator] of Object.entries(fieldValidators)) {
    const into: string[] = []
    const literals: unknown[] = []
    const nullRef = { yes: false }
    collectFields(validator, into, literals, nullRef)
    fields.set(name, {
      kinds: [...new Set(into)],
      literals,
      admitsNull: nullRef.yes || validator?.isOptional === 'optional',
      required: validator?.isOptional === 'required',
    })
  }
  const shape: TableShape = { indexes, fields }
  cache.set(collection, shape)
  return shape
}

/** Every index `convex/schema.ts` declares for a table, in declaration order. */
export function declaredIndexes(collection: string): readonly IndexShape[] {
  return tableShape(collection)?.indexes ?? []
}

function fieldShape(collection: string, field: string): FieldShape {
  return tableShape(collection)?.fields.get(field) ?? NO_FIELD
}

/** Does the field's own validator admit this value, as a concrete (non-null) value of one type? */
function valueFits(shape: FieldShape, value: unknown): boolean {
  if (value === null || value === undefined) {
    return false
  }
  if (typeof value === 'string') {
    return shape.kinds.includes('string') || shape.kinds.includes('id') || shape.literals.includes(value)
  }
  if (typeof value === 'number') {
    return shape.kinds.includes('float64') || shape.kinds.includes('int64') || shape.literals.includes(value)
  }
  if (typeof value === 'boolean') {
    return shape.kinds.includes('boolean') || shape.literals.includes(value)
  }
  return false
}

/** Can a range bound on this field be ordered identically by the index and by `compareValues`? */
function rangeSafe(shape: FieldShape, value: unknown): boolean {
  if (!valueFits(shape, value)) {
    return false
  }
  if (shape.admitsNull || !shape.required) {
    return false
  }
  // One scalar kind, so index byte order and `compareValues` order agree on every stored value.
  const kinds = new Set(shape.kinds.filter((kind) => kind !== 'literal'))
  if (shape.kinds.length > 0 && kinds.size > 1) {
    return false
  }
  if (kinds.size === 0) {
    // A pure enum field: ordering only makes sense against a literal the field actually holds.
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
  }
  return kinds.size === 1
}

const LOWER: Record<string, 'gt' | 'gte'> = { '>': 'gt', '>=': 'gte' }
const UPPER: Record<string, 'lt' | 'lte'> = { '<=': 'lte', '<': 'lt' }

/**
 * Pick the most specific declared index that can carry this filter set, or explain the scan.
 *
 * Score = 2 per equality-pinned index field + 1 per ranged field; ties go to the index declared first in
 * `schema.ts`, so the choice is deterministic and reviewable.
 */
export function planRead(collection: string, filters: readonly WhereFilter[]): ReadPlan {
  const shape = tableShape(collection)
  if (shape === null) {
    return { kind: 'scan', reason: `table "${collection}" is not declared in convex/schema.ts` }
  }
  if (filters.length === 0) {
    return { kind: 'scan', reason: 'no filter: every row of the table is wanted, so every row is read' }
  }

  let best: { index: IndexShape; terms: IndexTerm[]; consumed: Set<WhereFilter>; score: number } | null = null
  const unusable: string[] = []

  for (const index of shape.indexes) {
    const terms: IndexTerm[] = []
    const consumed = new Set<WhereFilter>()
    let position = 0
    // 1. The equality prefix, in index field order.
    while (position < index.fields.length) {
      const field = index.fields[position] as string
      const match = filters.find(
        (filter) =>
          filter.op === '==' &&
          filter.field === field &&
          valueFits(fieldShape(collection, field), filter.value),
      )
      if (match === undefined) {
        break
      }
      terms.push({ op: 'eq', field, value: match.value })
      consumed.add(match)
      position += 1
    }
    // 2. At most one lower and one upper bound on the next index field.
    if (position < index.fields.length) {
      const field = index.fields[position] as string
      const shapeOfField = fieldShape(collection, field)
      const lower = filters.find(
        (filter) =>
          filter.field === field &&
          LOWER[filter.op] !== undefined &&
          rangeSafe(shapeOfField, filter.value),
      )
      const upper = filters.find(
        (filter) =>
          filter.field === field &&
          UPPER[filter.op] !== undefined &&
          rangeSafe(shapeOfField, filter.value),
      )
      if (lower !== undefined) {
        terms.push({ op: LOWER[lower.op] as 'gt' | 'gte', field, value: lower.value })
        consumed.add(lower)
      }
      if (upper !== undefined) {
        terms.push({ op: UPPER[upper.op] as 'lt' | 'lte', field, value: upper.value })
        consumed.add(upper)
      }
    }
    if (terms.length === 0) {
      unusable.push(index.name)
      continue
    }
    const score = terms.reduce((sum, term) => sum + (term.op === 'eq' ? 2 : 1), 0)
    if (best === null || score > best.score) {
      best = { index, terms, consumed, score }
    }
  }

  if (best === null) {
    return {
      kind: 'scan',
      reason:
        `no index of "${collection}" starts with a field this filter set pins` +
        ` (declared: ${shape.indexes.map((index) => `${index.name}[${index.fields.join(',')}]`).join(' ')})`,
    }
  }
  const residual = filters.filter((filter) => !best?.consumed.has(filter))
  return { kind: 'index', index: best.index.name, terms: best.terms, residual }
}

/** The reason a read still scans. Used by the tests to pin the deliberate fallthroughs. */
export function scanReason(collection: string, filters: readonly WhereFilter[]): string | null {
  const plan = planRead(collection, filters)
  return plan.kind === 'scan' ? plan.reason : null
}
