import { readFile, writeFile } from 'node:fs/promises'
import { EXPECTED_INDEXES, type IndexSpec } from './verify-rules'
import { enumerateReads } from './index-plan'
import { requiredIndexShape } from '../src/test/backend/fake-firestore'

/**
 * Regenerates `firestore.indexes.json` and `scripts/indexes-expected.generated.ts`.
 *
 * Run it with `npx tsx scripts/generate-indexes.ts` after any change to a list query, a `ResourceConfig`
 * filter map, or an aggregate read, then re-run `npx vitest run --project api-node
 * src/test/backend/p9/index-coverage.test.ts`, which is the gate that decides whether the emitted set is
 * enough. Both are produced from one derivation (`scripts/index-plan.ts`), so the deployed artifact and
 * the static check cannot disagree.
 *
 * What gets declared, measured over this API's 579 read shapes (571 distinct) on 2026-11-02:
 *
 * | policy | composites | reads needing an undocumented merge-with-range |
 * |---|---|---|
 * | one index per equality only | 137 | 81 shapes |
 * | this file: full composite once a range rides along | **177** | **0** |
 * | full composite for every shape | 251 | 0, but over the 200-per-database cap |
 *
 * 177 is what the reads needed; the deployed manifest carried 187 because `EXPECTED_INDEXES` — the list
 * `PLAN-backend.md` §2.4 names by hand — adds 10 composites no current read asks for, and none of its 33
 * may be dropped.
 *
 * Delta measured 2026-11-03, when the P&L stopped summing `maintenance_logs.cost_piastres` (PLAN §13.28):
 * one read shape goes away (578 walked, was 579) and with it one read-derived composite, so this policy
 * now declares 176 and the manifest 186. The 10 §2.4 extras are unchanged — re-running this script over
 * the pruned manifest kept 186 and added 0, which is what proves the removed entry came from a read and
 * not from the floor.
 *
 * So the rule is: a query's equality clauses alone are served by index merging, which Google documents
 * ("queries with multiple equality (== or in) clauses and, optionally, an orderBy clause"), so declaring
 * `[<one equality>, <sort and range fields, in the query's directions>]` per equality is enough and the
 * filter permutations the UI never sends cost no index. The moment a *range* rides along, the merge is no
 * longer documented anywhere, and no read is left to depend on it: the whole equality set gets its own
 * composite. That keeps the deployed set inside the 200-index limit of a database without billing (1000
 * with it, plus a support path to raise it) while leaving nothing to guess about.
 *
 * Equality fields are declared `ASCENDING`: the mode of a field the query pins with `==` or `in` does not
 * constrain the query, so one mode serves both (`indexCovers` ignores the head's order and direction).
 */

interface ManifestField {
  fieldPath: string
  order: 'ASCENDING' | 'DESCENDING'
}

interface ManifestEntry {
  collectionGroup: string
  queryScope: 'COLLECTION'
  fields: ManifestField[]
}

const MANIFEST_PATH = 'firestore.indexes.json'
const GENERATED_PATH = 'scripts/indexes-expected.generated.ts'

function key(collection: string, fields: readonly ManifestField[]): string {
  return `${collection}|${fields.map((f) => `${f.fieldPath}:${f.order}`).join(',')}`
}

function specToEntry(spec: IndexSpec): ManifestEntry {
  return {
    collectionGroup: spec.collection,
    queryScope: 'COLLECTION',
    fields: spec.fields.map((f) => ({ fieldPath: f.field, order: f.direction })),
  }
}

/**
 * The indexes one read needs: one composite per equality clause, or a single composite carrying them all
 * as soon as a range clause joins the query (see the table at the top of the file).
 */
function declarationsFor(
  collection: string,
  wheres: readonly { field: string; op: string }[],
  sort: string,
  direction: 'asc' | 'desc',
): ManifestEntry[] {
  const need = requiredIndexShape({
    wheres: wheres.map((clause) => ({ field: clause.field, op: clause.op, value: null })),
    orders: [{ field: sort, descending: direction === 'desc' }],
  })
  if (need === null) {
    return []
  }
  const tail = need.tail.map((field, i) => ({
    fieldPath: field,
    order: (need.tailDirections[i] === 'desc' ? 'DESCENDING' : 'ASCENDING') as 'ASCENDING' | 'DESCENDING',
  }))
  const equalities = need.equalities.map((field) => ({ fieldPath: field, order: 'ASCENDING' as const }))
  const head = (fields: ManifestField[]): ManifestEntry => ({
    collectionGroup: collection,
    queryScope: 'COLLECTION' as const,
    fields,
  })
  if (need.equalities.length >= 2 && need.hasRange) {
    return [head([...equalities, ...tail])]
  }
  return need.equalities.map((equality) =>
    head([{ fieldPath: equality, order: 'ASCENDING' as const }, ...tail]),
  )
}

async function main(): Promise<void> {
  // `fieldOverrides` is passed through untouched: this script only owns the composite set.
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8')) as {
    indexes: ManifestEntry[]
    fieldOverrides?: unknown[]
  }
  // The entries that are already deployed stay exactly where they are, so the diff shows only additions.
  const existing = manifest.indexes
  const byKey = new Map<string, ManifestEntry>()
  for (const entry of existing) {
    byKey.set(key(entry.collectionGroup, entry.fields), entry)
  }

  let declarations = 0
  const { reads } = enumerateReads()
  for (const read of reads) {
    for (const entry of declarationsFor(read.collection, read.wheres, read.sort, read.direction)) {
      declarations += 1
      const k = key(entry.collectionGroup, entry.fields)
      if (!byKey.has(k)) {
        byKey.set(k, entry)
      }
    }
  }

  // Nothing the plan named in §2.4 may silently disappear from the deployed artifact.
  for (const spec of EXPECTED_INDEXES) {
    const entry = specToEntry(spec)
    byKey.set(key(entry.collectionGroup, entry.fields), entry)
  }

  const additions = [...byKey.entries()].filter(([k]) => !existing.some((e) => key(e.collectionGroup, e.fields) === k))
  const grouped = new Map<string, ManifestEntry[]>()
  for (const [, entry] of additions) {
    grouped.set(entry.collectionGroup, [...(grouped.get(entry.collectionGroup) ?? []), entry])
  }
  const ordered: ManifestEntry[] = [
    ...existing,
    ...[...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([, entries]) =>
        entries.sort((a, b) =>
          JSON.stringify(a.fields).localeCompare(JSON.stringify(b.fields)),
        ),
      ),
  ]

  const sorted = [...byKey.values()].sort((a, b) =>
    a.collectionGroup === b.collectionGroup
      ? JSON.stringify(a.fields).localeCompare(JSON.stringify(b.fields))
      : a.collectionGroup.localeCompare(b.collectionGroup),
  )
  const line = (entry: ManifestEntry): string =>
    `  { collection: '${entry.collectionGroup}', fields: [${entry.fields
      .map((field) => `f('${field.fieldPath}', '${field.order === 'DESCENDING' ? 'DESC' : 'ASC'}')`)
      .join(', ')}] },`
  const generated = `// GENERATED by scripts/generate-indexes.ts — do not hand-edit.
// Regenerate with \`npx tsx scripts/generate-indexes.ts\`, then re-run
// src/test/backend/p9/index-coverage.test.ts, which is what proves this set covers the API's reads.
import type { IndexSpec } from './verify-rules'

/** Every composite index \`firestore.indexes.json\` is expected to carry (${String(sorted.length)}). */
export const GENERATED_INDEXES: IndexSpec[] = [
${sorted.map(line).join('\n')}
]

function f(field: string, direction: 'ASC' | 'DESC'): { field: string; direction: 'ASCENDING' | 'DESCENDING' } {
  return { field, direction: direction === 'ASC' ? 'ASCENDING' : 'DESCENDING' }
}
`
  await writeFile(GENERATED_PATH, generated)
  await writeFile(
    MANIFEST_PATH,
    `${JSON.stringify({ indexes: ordered, fieldOverrides: manifest.fieldOverrides ?? [] }, null, 2)}\n`,
  )

  process.stdout.write(
    `reads walked: ${reads.length}, declarations tried: ${declarations}, ` +
      `indexes now declared: ${ordered.length} (${existing.length} kept + ${additions.length} added)\n`,
  )
  if (ordered.length > 200) {
    process.stdout.write(
      `WARNING: ${ordered.length} composites exceeds the 200-per-database limit Firestore applies ` +
        'to a project without billing.\n',
    )
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
  process.exit(1)
})
