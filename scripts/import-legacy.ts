import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { hasFirebaseCredentials } from '../api/lib/env'
import { parseEgpDecimalToPiastres } from '../api/lib/money'
import { MemoryRepo } from '../api/lib/repo/memory'
import type { RepoBackend } from '../api/lib/repo/repo'
import { DERIVED_FIELDS, type CollectionName } from '../src/lib/data/schema'
import { documentMatches } from './lib/doc-compare'

/**
 * Legacy `shared-data.json` import (PLAN-backend.md §10.2).
 *
 * - read-only input, keyed-object (`{"4": {...}}`) or array shape
 * - legacy ids preserved verbatim as document ids
 * - EGP numbers converted to integer piastres exactly once
 * - `greenhouse_id`/`cycle_id` (and every `*_id`) coerced to strings
 * - `petty_cash.current_balance` never imported as a field: reconciled into
 *   `opening_balance_piastres` against imported transfers, then dropped
 * - derived-only fields are dropped so INV-2 holds
 * - idempotent by id + content: a second run writes nothing
 * - every created document gets one `audit_log` row with `actor:"import"`
 */

export interface LegacyImportResult {
  created: number
  updated: number
  unchanged: number
  skipped: number
  unknownKeys: string[]
  auditRows: number
}

type LegacyDoc = Record<string, unknown>

const COLLECTION_ALIASES: Record<string, CollectionName> = {
  users: 'users',
  greenhouses: 'greenhouses',
  chambers: 'greenhouses',
  varieties: 'varieties',
  partners: 'partners',
  suppliers: 'suppliers',
  customers: 'customers',
  price_list: 'price_list_items',
  price_list_items: 'price_list_items',
  employees: 'employees',
  cycles: 'cycles',
  production: 'production',
  harvests: 'production',
  waste: 'waste_logs',
  waste_logs: 'waste_logs',
  operational_logs: 'operational_logs',
  chamber_phase_history: 'chamber_phase_history',
  inventory: 'inventory_items',
  inventory_items: 'inventory_items',
  inventory_movements: 'inventory_movements',
  invoices: 'invoices',
  transactions: 'transactions',
  payments: 'payments',
  expenses: 'expenses',
  petty_cash: 'petty_cash',
  petty_cash_transfers: 'petty_cash_transfers',
  labour: 'labour_entries',
  labour_entries: 'labour_entries',
  payroll: 'payroll_entries',
  payroll_entries: 'payroll_entries',
  utilities: 'utility_readings',
  utility_readings: 'utility_readings',
  assets: 'assets',
  maintenance_logs: 'maintenance_logs',
}

/** Legacy EGP field → new piastre field. */
const MONEY_FIELDS: Record<string, string> = {
  initial_investment: 'initial_investment_piastres',
  amount: 'amount_piastres',
  unit_price: 'unit_price_piastres',
  price: 'price_piastres',
  credit_limit: 'credit_limit_piastres',
  default_unit_cost: 'default_unit_cost_piastres',
  unit_cost: 'unit_cost_piastres',
  purchase_value: 'purchase_value_piastres',
  salvage_value: 'salvage_value_piastres',
  rate: 'rate_piastres',
  cost: 'cost_piastres',
  opening_balance: 'opening_balance_piastres',
}

const NEVER_IMPORT = new Set(['id', 'current_balance', 'qty_on_hand', 'below_safety'])

export function legacyToDocs(
  collection: CollectionName,
  raw: unknown,
): Array<{ id: string; data: Record<string, unknown> }> {
  const entries: Array<{ id: string; data: LegacyDoc }> = []
  if (Array.isArray(raw)) {
    raw.forEach((value, index) => {
      if (isRecord(value)) {
        const id = value['id'] === undefined ? String(index + 1) : String(value['id'])
        entries.push({ id, data: value })
      }
    })
  } else if (isRecord(raw)) {
    for (const [id, value] of Object.entries(raw)) {
      if (isRecord(value)) {
        entries.push({ id, data: value })
      }
    }
  }

  const derived = new Set(DERIVED_FIELDS[collection] ?? [])
  return entries.map(({ id, data }) => {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(data)) {
      if (NEVER_IMPORT.has(key) || derived.has(key)) {
        continue
      }
      if (collection === 'greenhouses' && (key === 'monthly_rent' || key === 'annual_rent')) {
        continue
      }
      if (key.endsWith('_id') && typeof value === 'number') {
        out[key] = String(value)
        continue
      }
      if (MONEY_FIELDS[key] !== undefined) {
        out[MONEY_FIELDS[key]] = egpToPiastres(value)
        continue
      }
      out[key] = value
    }

    if (collection === 'greenhouses') {
      if (typeof data['monthly_rent'] === 'number') {
        out['rent_amount_piastres'] = egpToPiastres(data['monthly_rent'])
        out['rent_period'] = 'monthly'
      } else if (typeof data['annual_rent'] === 'number') {
        out['rent_amount_piastres'] = egpToPiastres(data['annual_rent'])
        out['rent_period'] = 'annual'
      }
    }
    return { id, data: out }
  })
}

function egpToPiastres(value: unknown): number {
  if (typeof value === 'number') {
    const scaled = value * 100
    if (!Number.isSafeInteger(Math.round(scaled)) || Math.abs(scaled - Math.round(scaled)) > 1e-6) {
      throw new Error(`EGP value is not exactly convertible to piastres: ${value}`)
    }
    return Math.round(scaled)
  }
  if (typeof value === 'string') {
    return parseEgpDecimalToPiastres(value)
  }
  throw new Error(`money field is neither number nor decimal string: ${String(value)}`)
}

export async function importLegacy(
  repo: RepoBackend,
  legacy: Record<string, unknown>,
  options: { actor?: string; now?: () => string } = {},
): Promise<LegacyImportResult> {
  const actor = options.actor ?? 'import'
  const now = options.now ?? (() => new Date().toISOString())
  const result: LegacyImportResult = {
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    unknownKeys: [],
    auditRows: 0,
  }

  const batches: Array<{ collection: CollectionName; docs: Array<{ id: string; data: Record<string, unknown> }> }> = []
  for (const [key, raw] of Object.entries(legacy)) {
    const collection = COLLECTION_ALIASES[key]
    if (collection === undefined) {
      result.unknownKeys.push(key)
      continue
    }
    batches.push({ collection, docs: legacyToDocs(collection, raw) })
  }

  reconcilePettyCash(batches, extractPettyBalances(legacy['petty_cash']))

  for (const { collection, docs } of batches) {
    for (const doc of docs) {
      const current = await repo.get(collection, doc.id)
      if (current !== null && documentMatches(current, doc.data)) {
        result.unchanged += 1
        continue
      }
      if (current === null) {
        await repo.create(collection, { id: doc.id, data: doc.data, actor })
        result.created += 1
        await writeAudit(repo, collection, doc.id, actor, now())
        result.auditRows += 1
      } else {
        await repo.update(collection, doc.id, doc.data, current.rev as number, actor)
        result.updated += 1
      }
    }
  }

  return result
}

function extractPettyBalances(raw: unknown): Map<string, number> {
  const balances = new Map<string, number>()
  const visit = (id: string, value: unknown): void => {
    if (!isRecord(value) || value['current_balance'] === undefined) {
      return
    }
    balances.set(id, egpToPiastres(value['current_balance']))
  }
  if (Array.isArray(raw)) {
    raw.forEach((value, index) => {
      const id = isRecord(value) && value['id'] !== undefined ? String(value['id']) : String(index + 1)
      visit(id, value)
    })
  } else if (isRecord(raw)) {
    for (const [id, value] of Object.entries(raw)) {
      visit(id, value)
    }
  }
  return balances
}

/**
 * `current_balance` was a stored aggregate. If transfers are imported, the opening
 * balance becomes `current_balance − net(transfers)`, so the derived balance shown
 * to the user is unchanged; with no transfers it is the balance itself.
 */
function reconcilePettyCash(
  batches: Array<{ collection: CollectionName; docs: Array<{ id: string; data: Record<string, unknown> }> }>,
  legacyBalances: Map<string, number>,
): void {
  const cashBatch = batches.find((batch) => batch.collection === 'petty_cash')
  if (cashBatch === undefined) {
    return
  }
  const transfers = batches.find((batch) => batch.collection === 'petty_cash_transfers')
  const netByAccount = new Map<string, number>()
  for (const transfer of transfers?.docs ?? []) {
    const amount = transfer.data['amount_piastres']
    if (typeof amount !== 'number') {
      continue
    }
    const from = String(transfer.data['from_account'] ?? '')
    const to = String(transfer.data['to_account'] ?? '')
    if (from !== '') {
      netByAccount.set(from, (netByAccount.get(from) ?? 0) - amount)
    }
    if (to !== '') {
      netByAccount.set(to, (netByAccount.get(to) ?? 0) + amount)
    }
  }
  for (const doc of cashBatch.docs) {
    const balance = legacyBalances.get(doc.id)
    if (balance === undefined) {
      continue
    }
    doc.data['opening_balance_piastres'] = balance - (netByAccount.get(doc.id) ?? 0)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function writeAudit(
  repo: RepoBackend,
  collection: string,
  docId: string,
  actor: string,
  at: string,
): Promise<void> {
  await repo.append('audit_log', {
    actor,
    data: {
      at,
      actor_user_id: actor,
      action: 'create',
      collection,
      doc_id: docId,
      changes: {},
      result: 'ok',
      correlation_id: `import:${collection}:${docId}`,
      ip_hash: null,
      session_id: null,
    },
  })
}

async function main(): Promise<void> {
  const path = process.argv[2] ?? 'shared-data.json'
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    process.stderr.write(
      `cannot read ${path} — pass the legacy export path as the first argument\n`,
    )
    process.exitCode = 1
    return
  }
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed)) {
    process.stderr.write('legacy export must be a JSON object of collection → {id → doc}\n')
    process.exitCode = 1
    return
  }

  const repo = hasFirebaseCredentials()
    ? new (await import('../api/lib/repo/firestore')).FirestoreRepo()
    : new MemoryRepo()
  if (!hasFirebaseCredentials()) {
    process.stderr.write(
      'Firebase Admin credentials are not set — importing into an in-memory repo; nothing is persisted.\n',
    )
  }
  const result = await importLegacy(repo, parsed)
  process.stdout.write(
    `${result.created} created, ${result.updated} updated, ${result.unchanged} unchanged, ` +
      `${result.auditRows} audit rows\n`,
  )
  if (result.unknownKeys.length > 0) {
    process.stdout.write(`unmapped legacy keys (skipped): ${result.unknownKeys.join(', ')}\n`)
  }
}

const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectRun) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
}
