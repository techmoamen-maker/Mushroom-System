import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { COLLECTION_NAMES } from '../src/lib/data/schema'
import { GENERATED_INDEXES } from './indexes-expected.generated'

/**
 * Static verification for `firestore.rules` and `firestore.indexes.json`.
 *
 * The rules are deny-all for every client; the API uses the Admin SDK, which bypasses rules. This file
 * parses the rule text; `scripts/verify-rules-runtime.ts` drives the same assertions against the Firestore
 * emulator, which is the half that a static parse cannot prove.
 *
 * The index manifest is checked two ways, because it has two duties:
 *
 * - every composite `PLAN-backend.md` §2.4 names stays deployed, and
 * - the manifest equals `GENERATED_INDEXES`, the set `scripts/generate-indexes.ts` derives from the reads
 *   the API issues — so a hand-added index is as loud as a missing one, and the set only moves by
 *   regenerating it. `src/test/backend/p9/index-coverage.test.ts` is what proves that set covers the code.
 */

export interface IndexSpec {
  collection: string
  fields: Array<{ field: string; direction: 'ASCENDING' | 'DESCENDING' }>
}

/** PLAN-backend.md §2.4 — the 33 composite entries; single-field rows are automatic. */
export const EXPECTED_INDEXES: IndexSpec[] = [
  { collection: 'cycles', fields: [f('greenhouse_id', 'ASC'), f('status', 'ASC')] },
  { collection: 'cycles', fields: [f('status', 'ASC'), f('start_date', 'ASC')] },
  { collection: 'production', fields: [f('cycle_id', 'ASC'), f('harvest_date', 'DESC')] },
  { collection: 'production', fields: [f('cycle_id', 'ASC'), f('grade', 'ASC')] },
  { collection: 'production', fields: [f('worker_id', 'ASC'), f('harvest_date', 'DESC')] },
  {
    collection: 'sensor_readings',
    fields: [f('chamber_id', 'ASC'), f('metric', 'ASC'), f('recorded_at', 'DESC')],
  },
  { collection: 'sensor_readings', fields: [f('chamber_id', 'ASC'), f('recorded_at', 'DESC')] },
  { collection: 'sensor_readings', fields: [f('device_id', 'ASC'), f('recorded_at', 'DESC')] },
  { collection: 'transactions', fields: [f('cycle_id', 'ASC'), f('grade', 'ASC')] },
  { collection: 'transactions', fields: [f('customer_id', 'ASC'), f('created_at', 'DESC')] },
  { collection: 'invoices', fields: [f('customer_id', 'ASC'), f('issued_at', 'DESC')] },
  { collection: 'invoices', fields: [f('status', 'ASC'), f('due_date', 'ASC')] },
  { collection: 'inventory_movements', fields: [f('item_id', 'ASC'), f('occurred_at', 'DESC')] },
  { collection: 'inventory_movements', fields: [f('cycle_id', 'ASC'), f('type', 'ASC')] },
  { collection: 'expenses', fields: [f('cycle_id', 'ASC'), f('occurred_at', 'DESC')] },
  { collection: 'expenses', fields: [f('status', 'ASC'), f('occurred_at', 'DESC')] },
  { collection: 'expenses', fields: [f('expense_type', 'ASC'), f('occurred_at', 'DESC')] },
  { collection: 'labour_entries', fields: [f('cycle_id', 'ASC'), f('work_date', 'DESC')] },
  { collection: 'labour_entries', fields: [f('employee_id', 'ASC'), f('work_date', 'DESC')] },
  { collection: 'operational_logs', fields: [f('cycle_id', 'ASC'), f('log_date', 'DESC')] },
  { collection: 'operational_logs', fields: [f('chamber_id', 'ASC'), f('log_date', 'DESC')] },
  {
    collection: 'chamber_phase_history',
    fields: [f('chamber_id', 'ASC'), f('effective_at', 'DESC')],
  },
  {
    collection: 'chamber_phase_history',
    fields: [f('cycle_id', 'ASC'), f('effective_at', 'ASC')],
  },
  { collection: 'payments', fields: [f('party_id', 'ASC'), f('occurred_at', 'DESC')] },
  { collection: 'price_list_items', fields: [f('customer_id', 'ASC'), f('grade', 'ASC')] },
  { collection: 'maintenance_logs', fields: [f('asset_id', 'ASC'), f('performed_at', 'DESC')] },
  { collection: 'audit_log', fields: [f('collection', 'ASC'), f('at', 'DESC')] },
  { collection: 'audit_log', fields: [f('actor_user_id', 'ASC'), f('at', 'DESC')] },
  { collection: 'auth_attempts', fields: [f('user_id', 'ASC'), f('at', 'DESC')] },
  { collection: 'devices', fields: [f('chamber_id', 'ASC'), f('is_active', 'ASC')] },
  { collection: 'waste_logs', fields: [f('chamber_id', 'ASC'), f('occurred_at', 'DESC')] },
  { collection: 'utility_readings', fields: [f('chamber_id', 'ASC'), f('period', 'ASC')] },
  { collection: 'payroll_entries', fields: [f('period', 'ASC'), f('employee_id', 'ASC')] },
]

function f(field: string, direction: 'ASC' | 'DESC'): {
  field: string
  direction: 'ASCENDING' | 'DESCENDING'
} {
  return { field, direction: direction === 'ASC' ? 'ASCENDING' : 'DESCENDING' }
}

export interface VerificationReport {
  ok: boolean
  failures: string[]
  collectionsChecked: number
  indexesChecked: number
}

export function verifyRulesText(rules: string): string[] {
  const failures: string[] = []
  for (const collection of COLLECTION_NAMES) {
    const clause = new RegExp(`match /${collection}/\\{docId\\}\\s*\\{([^}]*)\\}`)
    const match = clause.exec(rules)
    if (match === null) {
      failures.push(`rules: no explicit clause for ${collection}`)
      continue
    }
    const body = match[1] ?? ''
    if (!/allow\s+read\s*,\s*write\s*:\s*if\s+false\s*;/.test(body)) {
      failures.push(`rules: ${collection} is not explicitly deny-all`)
    }
  }
  if (!/match \/\{document=\*\*\}\s*\{/.test(rules)) {
    failures.push('rules: missing the catch-all deny clause')
  }
  return failures
}

function specKey(spec: IndexSpec): string {
  return `${spec.collection}|${spec.fields.map((x) => `${x.field}:${x.direction}`).join(',')}`
}

export function verifyIndexesManifest(manifest: unknown): string[] {
  if (typeof manifest !== 'object' || manifest === null) {
    return ['indexes: manifest is not an object']
  }
  const indexes = (manifest as { indexes?: unknown }).indexes
  if (!Array.isArray(indexes)) {
    return ['indexes: missing "indexes" array']
  }
  const actual = new Set<string>()
  for (const entry of indexes) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const record = entry as {
      collectionGroup?: unknown
      fields?: Array<{ fieldPath?: unknown; order?: unknown }>
    }
    const fields = (record.fields ?? [])
      .map((field) => `${String(field.fieldPath)}:${String(field.order)}`)
      .join(',')
    actual.add(`${String(record.collectionGroup)}|${fields}`)
  }
  const failures: string[] = []
  // The plan's list is a floor: whatever the queries need on top of it may be added, a §2.4 entry may not
  // be dropped.
  for (const entry of EXPECTED_INDEXES.map(specKey)) {
    if (!actual.has(entry)) {
      failures.push(`indexes: missing from the plan's §2.4 set ${entry}`)
    }
  }
  // The generated list is an equality: it is what the API's own reads were measured against.
  const generated = new Set(GENERATED_INDEXES.map(specKey))
  for (const entry of generated) {
    if (!actual.has(entry)) {
      failures.push(`indexes: missing ${entry}`)
    }
  }
  for (const entry of actual) {
    if (!generated.has(entry)) {
      failures.push(`indexes: unexpected ${entry}`)
    }
  }
  return failures
}

export async function verifyProject(
  rulesPath = 'firestore.rules',
  indexesPath = 'firestore.indexes.json',
): Promise<VerificationReport> {
  const failures: string[] = []
  let rules = ''
  try {
    rules = await readFile(rulesPath, 'utf8')
  } catch {
    failures.push(`rules: cannot read ${rulesPath}`)
  }
  failures.push(...verifyRulesText(rules))

  let manifest: unknown = null
  try {
    manifest = JSON.parse(await readFile(indexesPath, 'utf8'))
  } catch {
    failures.push(`indexes: cannot read/parse ${indexesPath}`)
  }
  failures.push(...verifyIndexesManifest(manifest))

  return {
    ok: failures.length === 0,
    failures,
    collectionsChecked: COLLECTION_NAMES.length,
    indexesChecked: GENERATED_INDEXES.length,
  }
}

async function main(): Promise<void> {
  const report = await verifyProject()
  if (!report.ok) {
    for (const failure of report.failures) {
      process.stderr.write(`${failure}\n`)
    }
    process.exitCode = 1
    return
  }
  process.stdout.write(
    `rules: ${report.collectionsChecked} collections deny-all + catch-all — STATIC OK\n`,
  )
  process.stdout.write(
    `rules: the parse above is static; the emulator verdict is a separate command — ` +
      `"npx firebase emulators:exec --only firestore --project demo-test 'npx tsx scripts/verify-rules-runtime.ts"` +
      ' (needs a JRE 21+)\n',
  )
  process.stdout.write(
    `indexes: ${report.indexesChecked} composites present — the set scripts/generate-indexes.ts derives from the API's reads\n`,
  )
  process.stdout.write(
    'indexes: the emulator cannot confirm them (it serves a query whose composite is declared nowhere — ' +
      'npx tsx scripts/verify-indexes-runtime.ts); p9/index-coverage.test.ts is the gate\n',
  )
}

const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectRun) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
}
