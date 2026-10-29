import { pathToFileURL } from 'node:url'
import { hasFirebaseCredentials } from '../api/lib/env'
import { MemoryRepo } from '../api/lib/repo/memory'
import type { ListResult, RepoBackend } from '../api/lib/repo/repo'

/**
 * Raw telemetry retention (PLAN-backend.md §6.5): delete readings older than
 * 90 days. Nothing is downsampled or stored as an aggregate (INV-2).
 */
export async function pruneTelemetry(
  repo: RepoBackend,
  cutoffIso: string,
  options: { batch?: number; dryRun?: boolean } = {},
): Promise<{ deleted: number; scanned: number }> {
  const batch = options.batch ?? 200
  let deleted = 0
  let scanned = 0
  for (;;) {
    const page: ListResult<Record<string, unknown>> = await repo.list('sensor_readings', {
      limit: batch,
      cursor: null,
      sortField: 'recorded_at',
      direction: 'asc',
      filters: [{ field: 'recorded_at', op: '<', value: cutoffIso }],
      includeDeleted: true,
    })
    if (page.data.length === 0) {
      return { deleted, scanned }
    }
    scanned += page.data.length
    for (const doc of page.data) {
      const id = String(doc['id'] ?? '')
      if (id === '') {
        continue
      }
      if (options.dryRun !== true) {
        await repo.hardDelete('sensor_readings', id)
      }
      deleted += 1
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const daysArg = args.find((arg) => arg.startsWith('--days='))
  const days = daysArg === undefined ? 90 : Number.parseInt(daysArg.slice('--days='.length), 10)
  if (!Number.isSafeInteger(days) || days < 1) {
    process.stderr.write('usage: npm run prune-telemetry -- [--days=90] [--dry-run]\n')
    process.exitCode = 1
    return
  }
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  const dryRun = args.includes('--dry-run')

  if (!hasFirebaseCredentials()) {
    // Self-check only: the memory adapter holds nothing to prune.
    const repo = new MemoryRepo()
    const result = await pruneTelemetry(repo, cutoff, { dryRun })
    process.stderr.write(
      'Firebase Admin credentials are not set — memory self-check only; nothing persisted.\n',
    )
    process.stdout.write(`cutoff ${cutoff}: ${result.deleted} deleted (${result.scanned} scanned)\n`)
    return
  }
  const { FirestoreRepo } = await import('../api/lib/repo/firestore')
  const result = await pruneTelemetry(new FirestoreRepo(), cutoff, { dryRun })
  process.stdout.write(
    `cutoff ${cutoff}: ${result.deleted} ${dryRun ? 'would be deleted' : 'deleted'} (${result.scanned} scanned)\n`,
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
