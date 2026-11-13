import { pathToFileURL } from 'node:url'
import { devPinIsFromEnv, devPins } from '../api/lib/dev-pins'
import { getPinHashes, hasFirebaseCredentials } from '../api/lib/env'
import { devSaltFor, hashPin } from '../api/lib/pin'
import { MemoryRepo } from '../api/lib/repo/memory'
import type { ListResult, RepoBackend } from '../api/lib/repo/repo'
import type { CyclePhase } from '../src/lib/data/schema/conventions'
import { documentMatches } from './lib/doc-compare'

/**
 * Idempotent seed for the first deploy (PLAN-backend.md §10.1).
 *
 * Deterministic document ids; a document is written only when its documented
 * payload differs from what is stored. A second run therefore writes nothing and
 * `rev` does not move.
 *
 * Absent PRD values (areas, rent, capacity, insulation, safety stock) stay null —
 * nothing is guessed.
 */

export interface SeedDoc {
  collection: string
  id: string
  data: Record<string, unknown>
}

export interface SeedOptions {
  /** Dev/test only: use the runtime dev PINs instead of `PIN_HASH_USER_*`. */
  withDevPins?: boolean
}

export interface SeedResult {
  written: number
  unchanged: number
  counters: 'written' | 'unchanged'
  pinWarning: string | null
}

const PHASE_TEMPLATE: Array<{
  phase: CyclePhase
  min_days: number
  max_days: number
  default_days: number
}> = [
  { phase: 'incubation', min_days: 12, max_days: 14, default_days: 13 },
  { phase: 'casing', min_days: 7, max_days: 9, default_days: 8 },
  { phase: 'pinning', min_days: 3, max_days: 5, default_days: 4 },
  { phase: 'harvesting', min_days: 3, max_days: 5, default_days: 4 },
  { phase: 'rest', min_days: 3, max_days: 7, default_days: 5 },
  { phase: 'steam_out', min_days: 1, max_days: 2, default_days: 2 },
]

function resolvePinHashes(
  options: SeedOptions,
): { hashes: Map<string, string>; warning: string | null } {
  const configured = getPinHashes()
  if (options.withDevPins === true) {
    const hashes = new Map<string, string>()
    for (const [id, pin] of Object.entries(devPins())) {
      hashes.set(id, hashPin(pin, devSaltFor(id)))
    }
    return { hashes, warning: null }
  }
  if (configured.size === 0) {
    return {
      hashes: new Map(),
      warning: 'عيّن أرقام سرية قبل التشغيل — users/1..4 seeded locked (pin_hash:null)',
    }
  }
  const hashes = new Map<string, string>()
  for (const [index, hash] of configured) {
    hashes.set(String(index), hash)
  }
  return { hashes, warning: null }
}

export function buildSeedDocs(options: SeedOptions = {}): {
  docs: SeedDoc[]
  pinWarning: string | null
} {
  const { hashes, warning } = resolvePinHashes(options)
  const users: Array<{ id: string; name: string; role: string; color: string }> = [
    { id: '1', name: 'الإدارة العامة (مؤمن)', role: 'owner', color: '8B5CF6' },
    { id: '2', name: 'الإدارة العامة (محمود)', role: 'owner', color: '2563EB' },
    { id: '3', name: 'المشرف المناوب', role: 'supervisor', color: '059669' },
    { id: '4', name: 'المشغل الفني', role: 'harvesting_lead', color: 'D97706' },
  ]

  const docs: SeedDoc[] = [
    ...users.map((user) => ({
      collection: 'users',
      id: user.id,
      data: {
        name: user.name,
        role: user.role,
        pin_hash: hashes.get(user.id) ?? null,
        is_active: true,
        last_login_at: null,
        failed_attempts: 0,
        locked_until: null,
        color: user.color,
      },
    })),
    {
      collection: 'greenhouses',
      id: '1',
      data: {
        code: 'GH01',
        name: 'صوبة 1',
        total_area_cm2: null,
        shelf_area_cm2: null,
        shelf_count: null,
        capacity_qty: null,
        capacity_unit: null,
        rent_amount_piastres: null,
        rent_period: null,
        is_owned: true,
        insulation_efficiency_bp: null,
        status_override: null,
      },
    },
    {
      collection: 'varieties',
      id: '1',
      data: {
        name: 'هبل',
        code: null,
        phase_template: PHASE_TEMPLATE,
        casing_g_per_m2: null,
        expected_be_bp: null,
        notes: null,
      },
    },
    {
      collection: 'cycles',
      id: '4',
      data: {
        batch_id: null,
        cycle_number: 'هبل',
        variety_id: '1',
        greenhouse_id: '1',
        start_date: '2026-07-18',
        setup_mode: 'migrated',
        current_phase: 'harvesting',
        phase_start_date: '2026-07-18',
        active_flush: 1,
        compost_supplier_id: null,
        compost_qty_g: null,
        compost_dry_weight_g: null,
        compost_type: null,
        lot_number: null,
        spawn_qty_g: null,
        casing_qty_g: null,
        initial_investment_piastres: 45400,
        status: 'active',
        closed_at: null,
        closed_by: null,
        close_note: null,
        amended_after_close: false,
      },
    },
    {
      collection: 'petty_cash',
      id: '1',
      data: {
        name: 'الخزنة الرئيسية',
        opening_balance_piastres: 0,
        opened_at: '2026-07-18',
        is_active: true,
      },
    },
    {
      collection: 'settings',
      id: 'app',
      data: {
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        credit_enforcement: true,
        production_edit_window_hours: 24,
        write_mode: 'api',
        schema_version: 1,
      },
    },
    {
      collection: 'settings',
      id: 'approval_limits',
      data: {
        owner: null,
        supervisor: 200000,
        harvesting_lead: 50000,
        storekeeper: 200000,
        accountant: 1000000,
      },
    },
    {
      collection: 'settings',
      id: 'thresholds',
      data: {
        // Only the PRD's documented values are seeded; everything else is null (§6.5).
        incubation: {
          air_temp_min_milli: 24000,
          air_temp_max_milli: 25000,
          humidity_min_milli: 95000,
          humidity_max_milli: 95000,
          co2_max_milli: null,
        },
        pinning: {
          air_temp_min_milli: 16000,
          air_temp_max_milli: 18000,
          humidity_min_milli: null,
          humidity_max_milli: null,
          co2_max_milli: null,
        },
      },
    },
    {
      collection: 'settings',
      id: 'allocation',
      data: {
        overhead_basis: 'area_days',
        labour_basis: 'chamber_days',
        depreciation_basis: 'chamber_days',
      },
    },
  ]

  return { docs, pinWarning: warning }
}

export async function runSeed(
  repo: RepoBackend,
  options: SeedOptions = {},
): Promise<SeedResult> {
  const { docs, pinWarning } = buildSeedDocs(options)
  let written = 0
  let unchanged = 0
  for (const doc of docs) {
    const current = await repo.get(doc.collection, doc.id)
    if (current === null) {
      await repo.create(doc.collection, { id: doc.id, data: doc.data, actor: 'seed' })
      written += 1
      continue
    }
    if (documentMatches(current, doc.data)) {
      unchanged += 1
      continue
    }
    await repo.update(doc.collection, doc.id, doc.data, current.rev as number, 'seed')
    written += 1
  }

  const countersChanged = await writeCounters(repo)
  return {
    written,
    unchanged,
    counters: countersChanged ? 'written' : 'unchanged',
    pinWarning,
  }
}

async function writeCounters(repo: RepoBackend): Promise<boolean> {
  const counters: Record<string, number> = {}
  const users = await repo.list('users', {
    limit: 200,
    cursor: null,
    sortField: 'created_at',
    direction: 'asc',
    filters: [],
    includeDeleted: false,
  })
  counters['users'] = users.data.length
  for (const collection of ['cycles', 'greenhouses']) {
    counters[collection] = (await nextNumericId(repo, collection)) + 1
  }

  const current = await repo.get('meta', 'counters')
  const payload = { counters }
  if (current !== null && documentMatches(current, payload)) {
    return false
  }
  if (current === null) {
    await repo.create('meta', { id: 'counters', data: payload, actor: 'seed' })
  } else {
    await repo.update('meta', 'counters', payload, current.rev as number, 'seed')
  }
  return true
}

async function nextNumericId(repo: RepoBackend, collection: string): Promise<number> {
  let max = 0
  let cursor: string | null = null
  for (;;) {
    const page: ListResult<Record<string, unknown>> = await repo.list(collection, {
      limit: 200,
      cursor,
      sortField: 'created_at',
      direction: 'asc',
      filters: [],
      includeDeleted: true,
    })
    for (const doc of page.data) {
      const id = String((doc as Record<string, unknown>)['id'] ?? '')
      const parsed = Number.parseInt(id, 10)
      if (Number.isSafeInteger(parsed) && parsed > max) {
        max = parsed
      }
    }
    cursor = page.next_cursor
    if (cursor === null) {
      return max
    }
  }
}

/** The live Convex deployment. Seeding it is never accidental. */
const PRODUCTION_DEPLOYMENTS = new Set(['dynamic-rabbit-776'])

function isProductionEnvironment(): boolean {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production') {
    return true
  }
  const deployment = process.env.CONVEX_DEPLOYMENT ?? ''
  return PRODUCTION_DEPLOYMENTS.has(deployment) || /\bprod\b/i.test(deployment)
}

/**
 * A seed rewrites the four accounts' PIN hashes and the baseline master data, so it
 * must never reach a production deployment by accident. `--force-production` is the
 * operator saying so out loud.
 */
function assertSeedIsAllowed(force: boolean): void {
  if (force || !isProductionEnvironment()) {
    return
  }
  throw new Error(
    'Refusing to seed a production environment. Re-run with --force-production if that is what you want.',
  )
}

/**
 * The minted PINs, once, on stdout. Nothing writes them to a file and they are not
 * in the repository — an operator needs them once to log in, then rotates them.
 */
function reportDevPins(): void {
  const minted = Object.entries(devPins()).filter(([id]) => !devPinIsFromEnv(id))
  if (minted.length === 0) {
    return
  }
  const lines = minted.map(([id, pin]) => `  user ${id}: ${pin}`).join('\n')
  process.stdout.write(
    `Seeded dev PINs (shown once, stored nowhere):\n${lines}\nRotate them after the first login.\n`,
  )
}

async function main(): Promise<void> {
  const withDevPins = process.argv.includes('--with-dev-pins')
  const forceProduction = process.argv.includes('--force-production')
  assertSeedIsAllowed(forceProduction)
  const options: SeedOptions = { withDevPins }

  if (!hasFirebaseCredentials()) {
    // No credentials: prove idempotence in-process against the memory adapter.
    process.stderr.write(
      'Firebase Admin credentials are not set — running the seed as a self-check in memory.\n',
    )
    const repo = new MemoryRepo()
    const first = await runSeed(repo, options)
    const second = await runSeed(repo, options)
    report('first run', first)
    report('second run', second)
    process.stderr.write(
      'Nothing was persisted. Set FIREBASE_* and re-run to seed the real project.\n',
    )
    return
  }

  const { FirestoreRepo } = await import('../api/lib/repo/firestore')
  const repo = new FirestoreRepo()
  report('seed', await runSeed(repo, options))
  reportDevPins()
}

function report(label: string, result: SeedResult): void {
  process.stdout.write(
    `${label}: ${result.written} written, ${result.unchanged} unchanged (counters ${result.counters})\n`,
  )
  if (result.pinWarning !== null) {
    process.stderr.write(`${result.pinWarning}\n`)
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
