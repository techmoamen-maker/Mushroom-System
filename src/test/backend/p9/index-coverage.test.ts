import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { enumerateReads } from '../../../../scripts/index-plan'
import type { DeclaredIndex, RequiredIndexShape, WhereClause } from '../fake-firestore'
import { indexCovers, indexesFromManifest, requiredIndexShape, serveMode } from '../fake-firestore'

/**
 * Which reads the deployed index manifest cannot serve.
 *
 * `firestore.indexes.json` is the list of composite indexes a deployed farm actually has, and a query
 * whose equality filters sit beside a sort on another field needs one of them (Firebase, index-overview:
 * an index is "Fields used in equality filters / Fields used in sort orders / Fields used in range and
 * inequality filters (that are not already included in sort orders)"). Two shapes need no composite
 * carrying everything: an equality-only query, and a multi-equality query with an orderBy, which
 * Firestore serves by merging one index per equality. Two things bite here.
 *
 * 1. Every list read pages by `created_at` — `api/lib/crud.ts:245` defaults the sort there and `listAll`
 *    forces it at `api/lib/aggregate.ts:27` — while the manifest indexes the business date fields
 *    instead (`occurred_at`, `harvest_date`, `start_date`, `work_date`, `performed_at`).
 * 2. The manifest declares its date sorts `DESCENDING`, and a descending index does not serve an
 *    ascending sort ("Descending … supports … sorting results in descending order based on this field
 *    value"). `listAll` reads ascending (`api/lib/aggregate.ts:33`), and `parseListQuery` lets every list
 *    ask for `?direction=asc`.
 *
 * This file checks every read shape the API can be handed — the CRUD surface through the real
 * `parseListQuery`, plus the hand-written reads that bypass it, each transcribed from its call site, all
 * of it enumerated in `scripts/index-plan.ts` — and fails while any of them needs an index nobody
 * declared, or one declared in the other direction. The same module is what `npx tsx
 * scripts/generate-indexes.ts` emits the manifest from, so the gate and the artifact cannot drift apart. The limit that remains: `__name__`
 * follows the last sorted field by default, so a read that carries a range field in that last position
 * needs an explicit `__name__` index which nothing here declares. That case is not modelled, so the list
 * stays a lower bound.
 */

const MANIFEST = JSON.parse(
  readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
) as {
  indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string; order?: string }> }>
}

const DECLARED = indexesFromManifest(MANIFEST)

/** The same declarations with the direction forgotten, which separates "no such index" from "wrong way". */
const DECLARED_EITHER_WAY: Record<string, DeclaredIndex[]> = Object.fromEntries(
  Object.entries(DECLARED).map(([collection, indexes]) => [
    collection,
    indexes.map((index) => index.map((entry) => (typeof entry === 'string' ? entry : entry.field))),
  ]),
)

type Kind = 'none' | 'wrong-direction' | 'merged-with-range'

interface Gap {
  collection: string
  need: RequiredIndexShape
  direction: 'asc' | 'desc'
  sources: string[]
  /**
   * `none`: no declaration carries these fields. `wrong-direction`: the fields are declared, but only in
   * the other sort direction. `merged-with-range`: only an undocumented merge can serve it.
   */
  kind: Kind
}

function gapOf(
  collection: string,
  wheres: WhereClause[],
  sort: string,
  direction: 'asc' | 'desc',
): Gap | null {
  const need = requiredIndexShape({ wheres, orders: [{ field: sort, descending: direction === 'desc' }] })
  if (need === null) {
    return null
  }
  const mode = serveMode(DECLARED[collection] ?? [], need)
  if (mode === 'direct' || mode === 'merged') {
    return null
  }
  const fieldsAreDeclaredSomewhere =
    serveMode(DECLARED_EITHER_WAY[collection] ?? [], need) !== 'none'
  return {
    collection,
    need,
    direction,
    sources: [],
    kind:
      mode === 'merged-with-range'
        ? 'merged-with-range'
        : fieldsAreDeclaredSomewhere
          ? 'wrong-direction'
          : 'none',
  }
}

/** The `none` gaps are direction-independent, so they collapse to one line per index shape. */
function keyOf(gap: Gap): string {
  const fields = `[${gap.need.fields.join(', ')}]`
  return gap.kind === 'none'
    ? `${gap.collection}: ${fields}`
    : `${gap.collection}: ${fields} ${gap.direction}`
}

/**
 * Would declaring the index `larger` needs also serve `smaller`? Then `smaller` is a second line for the
 * same work item and the report drops it. This is Firestore's own covering rule, not a subset test:
 * `[greenhouse_id, status, created_at]` does NOT serve `where(greenhouse_id) orderBy(created_at)`,
 * because the sorted field has to sit right after the query's own equality fields.
 */
function subsumes(smaller: Gap, larger: Gap): boolean {
  return (
    smaller.collection === larger.collection &&
    smaller.kind === larger.kind &&
    (smaller.kind === 'none' || smaller.direction === larger.direction) &&
    indexCovers(larger.need.fields, smaller.need)
  )
}

/**
 * The reads that hinge on merging one index per equality while ALSO carrying a range clause.
 *
 * Firestore states the merge for "queries with multiple equality (==) clauses and, optionally, an orderBy
 * clause" and never extends it to a range, so a read in this bucket is a read nobody can prove works.
 *
 * It was four entries on 2026-11-01 (`audit_log [collection, actor_user_id, at] desc`,
 * `expenses [cycle_id, expense_type, occurred_at] desc`, `expenses [cycle_id, status, occurred_at] desc`,
 * `expenses [status, expense_type, occurred_at] desc`), pinned then because `firestore.indexes.json`
 * covered only the plan's §2.4 list. `scripts/generate-indexes.ts` regenerated the manifest on 2026-11-02 and
 * declares a full composite for every range-carrying shape, so the set is empty — and stays a hard
 * invariant: a query that joins this bucket is red until the manifest carries it.
 */
const MERGE_WITH_RANGE_READS: readonly string[] = []

describe('index coverage of every read the API can serve', () => {
  it('lists the composite indexes the deployed manifest is missing', () => {
    const found = new Map<string, Gap>()
    const blocked = new Set<string>()
    const record = (gap: Gap | null, source: string): void => {
      if (gap === null) {
        return
      }
      const key = keyOf(gap)
      const existing = found.get(key)
      if (existing === undefined) {
        found.set(key, { ...gap, sources: [source] })
      } else if (!existing.sources.includes(source)) {
        existing.sources.push(source)
      }
    }

    // The read surface — the CRUD routes walked through the real `parseListQuery`, plus the hand-written
    // reads that bypass it — lives in `scripts/index-plan.ts`, which is also what `scripts/generate-indexes.ts`
    // emits the deployed manifest from. One transcription, so a regenerated manifest can never be green
    // against a list of reads the gate no longer checks.
    const surface = enumerateReads()
    for (const line of surface.blocked) {
      blocked.add(line)
    }
    for (const read of surface.reads) {
      record(gapOf(read.collection, read.wheres, read.sort, read.direction), read.source)
    }

    const all = [...found.values()]
    const minimal = all.filter(
      (gap) => !all.some((other) => other !== gap && subsumes(other, gap)),
    )
    const withSources = (gap: Gap): string =>
      `${keyOf(gap)}  ← ${gap.sources.slice(0, 3).join(', ')}` +
      `${gap.sources.length > 3 ? ` (+${gap.sources.length - 3} more)` : ''}`
    const byKind = (kind: Kind): Gap[] => minimal.filter((gap) => gap.kind === kind)

    const findings = [
      ...byKind('none').map((gap) => `undeclared index: ${withSources(gap)}`),
      ...byKind('wrong-direction').map(
        (gap) => `index declared, but only for the other sort direction (this read sorts ${gap.direction}): ${withSources(gap)}`,
      ),
      ...[...blocked].map((line) => `unreachable filter: ${line}`),
    ]
    const tally = [
      ['undeclared index', byKind('none').length],
      ['wrong sort direction', byKind('wrong-direction').length],
      ['unreachable filter', blocked.size],
    ]
      .map(([label, count]) => `${count} ${label}`)
      .join(', ')
    // The merge bucket rides along in the message: it is not a claimed failure, but a fix for the list
    // above should be reviewed with it, since both are about which indexes to declare.
    const merges = byKind('merged-with-range')
    const context = merges.length === 0 ? '' : `\n\nalso served only by an undocumented merge:\n${merges.map(withSources).join('\n')}`
    expect(findings, `${tally}\n\n${findings.join('\n')}${context}`).toEqual([])

    const mergeKeys = byKind('merged-with-range').map(keyOf).sort()
    expect(
      mergeKeys,
      'reads that would need index merging on top of a range clause — Firestore documents the merge for ' +
        'equality clauses plus an orderBy and never extends it to a range, so the manifest has to carry ' +
        `each of these outright (npx tsx scripts/generate-indexes.ts):\n${byKind(
          'merged-with-range',
        )
          .map(withSources)
          .join('\n')}`,
    ).toEqual(MERGE_WITH_RANGE_READS)
  })
})
