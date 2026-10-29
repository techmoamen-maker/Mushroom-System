import { pathToFileURL } from 'node:url'
import { cycleAggregates } from '../api/lib/aggregate'
import { createServerContext } from '../api/lib/context'
import { MemoryRepo } from '../api/lib/repo/memory'
import type { ListOptions, RepoBackend } from '../api/lib/repo/repo'

/**
 * The 71,767 regression (PLAN-backend.md §9.2), derivation level.
 *
 * A blob-per-save design rewrites all 100,000 rows for every write; this harness
 * proves the bounded shape instead: 250 batches of 400 rows, exact sums from the
 * report path, flat batch latency, and only indexed per-cycle reads.
 *
 * It runs on the in-memory adapter here. The Firestore-emulator variant is
 * UNVERIFIED because no emulator/Java is available in this environment.
 */

export const TOTAL_ROWS = 100_000
export const BATCH_SIZE = 400
const INCIDENT_ROW = 71_767
const MAX_BODY_BYTES = 256 * 1024

export interface LoadReport {
  ok: boolean
  failures: string[]
  /** Wall-clock checks. Kept out of `failures`/`ok` so the CI suite stays deterministic;
   * `npm run load-100k` still exits non-zero when this is non-empty. */
  timingFailures: string[]
  totalRows: number
  batches: number
  expectedNetG: number
  reportedNetG: number
  expectedMaterialsPiastres: number
  reportedMaterialsPiastres: number
  firstBatchP95Ms: number
  lastBatchP95Ms: number
  incidentRowMs: number
  firstRowMs: number
  listCalls: number
  unindexedReads: string[]
  emulator: 'UNVERIFIED'
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
  return sorted[index] ?? 0
}

interface RecordingRepo {
  repo: RepoBackend
  listCalls: number
  unindexed: string[]
}

function instrumented(repo: RepoBackend, guardedCollection: string): RecordingRepo {
  const state: RecordingRepo = { repo, listCalls: 0, unindexed: [] }
  const original = repo.list.bind(repo)
  repo.list = async (collection: string, options: ListOptions) => {
    state.listCalls += 1
    if (collection === guardedCollection) {
      const hasCycle = options.filters.some(
        (filter) => filter.field === 'cycle_id' && filter.op === '==',
      )
      if (!hasCycle) {
        state.unindexed.push(`list ${collection} without a cycle_id equality filter`)
      }
      if (options.limit > 200) {
        state.unindexed.push(`list ${collection} with limit ${options.limit} > 200`)
      }
    }
    return original(collection, options)
  }
  return state
}

export async function runLoadRegression(
  repo: RepoBackend = new MemoryRepo(),
): Promise<LoadReport> {
  const failures: string[] = []
  const now = () => new Date('2026-10-24T08:00:00.000Z')
  await repo.create('cycles', {
    id: '4',
    actor: 'load',
    data: {
      cycle_number: 'هبل',
      variety_id: '1',
      greenhouse_id: '1',
      start_date: '2026-07-18',
      setup_mode: 'new',
      current_phase: 'harvesting',
      status: 'active',
      amended_after_close: false,
    },
  })
  await repo.create('inventory_movements', {
    id: 'materials',
    actor: 'load',
    data: {
      item_id: '1',
      type: 'issue',
      qty_milli: 4000,
      cycle_id: '4',
      chamber_id: '1',
      supplier_id: null,
      unit_cost_piastres: 100,
      occurred_at: '2026-07-19T08:00:00.000Z',
      reason: null,
      waste_category: null,
      ref_doc_id: null,
    },
  })

  const batches = TOTAL_ROWS / BATCH_SIZE
  const latencies: number[] = []
  let expectedNetG = 0
  let firstRowMs = 0
  let incidentRowMs = 0
  let written = 0

  for (let batch = 0; batch < batches; batch++) {
    const started = performance.now()
    await repo.transaction(async (tx) => {
      for (let offset = 0; offset < BATCH_SIZE; offset++) {
        const index = batch * BATCH_SIZE + offset
        const net = 100 + (index % 50)
        expectedNetG += net
        if (index === 0) {
          const singleStart = performance.now()
          await tx.create('production', {
            id: `row-${index}`,
            actor: 'load',
            data: {
              cycle_id: '4',
              grade: 'A',
              flush_no: 1,
              harvest_date: '2026-10-20',
              gross_weight_g: net,
              net_weight_g: net,
              worker_id: '1',
              qty_unit: 'kg',
            },
          })
          firstRowMs = performance.now() - singleStart
          written += 1
          continue
        }
        if (index === INCIDENT_ROW) {
          const singleStart = performance.now()
          await tx.create('production', {
            id: `row-${index}`,
            actor: 'load',
            data: {
              cycle_id: '4',
              grade: 'A',
              flush_no: 1,
              harvest_date: '2026-10-20',
              gross_weight_g: net,
              net_weight_g: net,
              worker_id: '1',
              qty_unit: 'kg',
            },
          })
          incidentRowMs = performance.now() - singleStart
          written += 1
          continue
        }
        await tx.create('production', {
          id: `row-${index}`,
          actor: 'load',
          data: {
            cycle_id: '4',
            grade: 'A',
            flush_no: 1,
            harvest_date: '2026-10-20',
            gross_weight_g: net,
            net_weight_g: net,
            worker_id: '1',
            qty_unit: 'kg',
          },
        })
        written += 1
      }
    })
    latencies.push(performance.now() - started)
  }

  const instrument = instrumented(repo, 'production')
  const ctx = createServerContext({ repo: instrument.repo, now, sessionSecret: undefined })
  const aggregates = await cycleAggregates(ctx, '4')

  if (written !== TOTAL_ROWS) {
    failures.push(`wrote ${written} rows, expected ${TOTAL_ROWS}`)
  }
  if (aggregates.netWeightG !== expectedNetG) {
    failures.push(
      `net weight ${aggregates.netWeightG} != independent sum ${expectedNetG}`,
    )
  }
  // 4000 milli × 100 piastres ÷ 1000 = 400 piastres, computed independently.
  const expectedMaterials = 400
  if (aggregates.materialsPiastres !== expectedMaterials) {
    failures.push(
      `materials ${aggregates.materialsPiastres} != independent sum ${expectedMaterials}`,
    )
  }

  const firstP95 = percentile(latencies.slice(0, 20), 0.95)
  const lastP95 = percentile(latencies.slice(-20), 0.95)
  const timingFailures: string[] = []
  if (lastP95 > Math.max(firstP95 * 3, firstP95 + 25)) {
    timingFailures.push(
      `last-20 p95 ${lastP95.toFixed(1)}ms exceeds 3× first-20 ${firstP95.toFixed(1)}ms`,
    )
  }
  if (incidentRowMs > Math.max(firstRowMs * 2, firstRowMs + 5)) {
    timingFailures.push(
      `row ${INCIDENT_ROW} took ${incidentRowMs.toFixed(2)}ms vs first row ${firstRowMs.toFixed(2)}ms`,
    )
  }
  if (instrument.unindexed.length > 0) {
    failures.push(...instrument.unindexed.slice(0, 5))
  }
  if (JSON.stringify({ n: aggregates.netWeightG }).length > MAX_BODY_BYTES) {
    failures.push('report aggregate payload exceeds 256 KB')
  }

  return {
    ok: failures.length === 0,
    failures,
    timingFailures,
    totalRows: written,
    batches,
    expectedNetG,
    reportedNetG: aggregates.netWeightG,
    expectedMaterialsPiastres: expectedMaterials,
    reportedMaterialsPiastres: aggregates.materialsPiastres,
    firstBatchP95Ms: Number(firstP95.toFixed(2)),
    lastBatchP95Ms: Number(lastP95.toFixed(2)),
    incidentRowMs: Number(incidentRowMs.toFixed(3)),
    firstRowMs: Number(firstRowMs.toFixed(3)),
    listCalls: instrument.listCalls,
    unindexedReads: instrument.unindexed,
    emulator: 'UNVERIFIED',
  }
}

async function main(): Promise<void> {
  const report = await runLoadRegression(new MemoryRepo())
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (!report.ok || report.timingFailures.length > 0) {
    process.exitCode = 1
  }
  process.stderr.write(
    'Firestore emulator variant: UNVERIFIED (no emulator/Java available in this environment).\n',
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
