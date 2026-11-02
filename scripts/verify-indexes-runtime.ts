/**
 * Can the Firestore emulator verify `firestore.indexes.json`? Measured answer: no.
 *
 *     npx firebase emulators:exec --only firestore --project demo-test \
 *       'npx tsx scripts/verify-indexes-runtime.ts'
 *
 * `src/test/backend/p9/index-coverage.test.ts` decides coverage with `indexCovers`, a transcription of
 * Google's documented index rules, and `p9/firestore-routes.test.ts` makes the route tier refuse an
 * unindexed read through `FakeFirestore`. Both are models of the same rules, so neither is the engine.
 * This file asks the engine — and its only job is to find out whether the engine would answer at all.
 *
 * It issues one query whose composite index is declared nowhere: `cycles` filtered on a field no document
 * has, sorted on another. A real database refuses that with `FAILED_PRECONDITION` and a link to create the
 * index. If the emulator serves it, the emulator grants no index verdict, and replaying the API's 455 read
 * shapes through it would produce a green that proves nothing. That is what this script measures, and the
 * exit code says which way it went: 0 enforced (so the replay is worth adding), 2 not enforced (the
 * manifest stays verifiable only against a real deployment), 1 anything else.
 */

const PROJECT = 'demo-test'

interface Query {
  where: (field: string, op: string, value: unknown) => Query
  orderBy: (field: string, direction: 'asc' | 'desc') => Query
  get: () => Promise<unknown>
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The missing-index refusal: `FAILED_PRECONDITION` plus a console link that names the index. */
function needsIndex(err: unknown): boolean {
  const message = describe(err)
  return message.includes('requires an index') || message.includes('FAILED_PRECONDITION')
}

async function main(): Promise<void> {
  const host = process.env['FIRESTORE_EMULATOR_HOST']
  if (host === undefined || host === '') {
    process.stderr.write(
      'FIRESTORE_EMULATOR_HOST is unset — run this inside `npx firebase emulators:exec --only firestore ' +
        "--project demo-test 'npx tsx scripts/verify-indexes-runtime.ts'`.\n",
    )
    process.exit(1)
  }
  const { initializeApp, applicationDefault } = await import('firebase-admin/app')
  const { getFirestore } = await import('firebase-admin/firestore')
  initializeApp({ projectId: process.env['GCLOUD_PROJECT'] ?? PROJECT, credential: applicationDefault() })
  const db = getFirestore() as unknown as { collection: (name: string) => Query }

  const probe = db
    .collection('cycles')
    .where('probe_field_not_in_any_index', '==', 1)
    .orderBy('probe_sort_field_not_in_any_index', 'desc')

  let enforced: boolean
  let observation: string
  try {
    await probe.get()
    enforced = false
    observation = 'the emulator SERVED the query — no composite index was required'
  } catch (err) {
    enforced = needsIndex(err)
    observation = enforced
      ? `the emulator refused it for a missing index — ${describe(err).slice(0, 120)}`
      : `the emulator refused it for some other reason — ${describe(err).slice(0, 200)}`
  }
  await (getFirestore() as unknown as { terminate: () => Promise<void> }).terminate()

  process.stdout.write(`indexes: enforcement probe against ${host} — ${observation}\n`)
  if (enforced) {
    process.stdout.write(
      'indexes: the emulator does gate composites — replaying the read shapes in scripts/index-plan.ts ' +
        'through it is now worth adding; until that is done the manifest is still only statically verified\n',
    )
    return
  }
  process.stdout.write(
    'indexes: RUNTIME IMPOSSIBLE — the emulator grants no index verdict (upstream feature request ' +
      'firebase/firebase-tools#2027). What the manifest covers is decided by ' +
      'src/test/backend/p9/index-coverage.test.ts and the FakeFirestore refusal in p9/firestore-routes.test.ts; ' +
      'confirming it against the engine needs a real deployment, which is not authorized here.\n',
  )
  process.exitCode = 2
}

main().catch((err: unknown) => {
  process.stderr.write(`${describe(err)}\n`)
  process.exit(1)
})
