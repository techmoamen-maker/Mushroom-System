import { COLLECTION_NAMES } from '../src/lib/data/schema'

/**
 * Runtime verification for `firestore.rules`, against the Firestore emulator.
 *
 *     PATH="$HOME/.local/opt/jre21/jdk-21.0.13+9-jre/bin:$PATH" \
 *       npx firebase emulators:exec --only firestore --project demo-test \
 *       'npx tsx scripts/verify-rules-runtime.ts'
 *
 * `scripts/verify-rules.ts` only parses the rule text, so it proves the file *says* deny-all; it cannot
 * prove the rules engine reaches that verdict. This file does, and it needs two things the static check
 * does not: a Java runtime (the emulator is a JAR; firebase-tools 15.x requires JRE 21+) and network on
 * first boot to download that JAR. Neither is a project dependency and nothing here installs one.
 *
 * The claim under test is the one in the rules header: *a client session grants nothing*. Two controls
 * keep the 403s from being vacuous:
 *
 * - **Same verb, admin credential.** Each probe is replayed with `Authorization: Bearer owner`, the
 *   emulator's trusted caller. If those were refused too, the refusals would mean the emulator or the
 *   REST surface is broken rather than the rules doing their job.
 * - **Admin SDK, the production path.** The API this app ships talks to Firestore through `firebase-admin`
 *   over gRPC. A real read through it is run here as well, because "the API is unaffected by these rules"
 *   is half of the policy and a REST-only check would not touch it.
 *
 * A fresh emulator holds no documents, so an allowed client `get` answers 404 while a denied one answers
 * 403: rules are evaluated before the document is looked up. The harness therefore counts 403 — and only
 * 403 — as "denied", and prints the response body for anything else.
 */

const PROJECT = 'demo-test'
const DATABASE = '(default)'
const ROOT = `/v1/projects/${PROJECT}/databases/${DATABASE}/documents`
/** The emulator's trusted caller: `@firebase/rules-unit-testing` calls this credential "admin". */
const OWNER = 'owner'

interface Probe {
  verb: 'list' | 'get' | 'create' | 'update' | 'delete'
  method: string
  path: string
  body?: Record<string, unknown>
  /** Statuses the same probe may answer when it is not the rules stopping it. */
  adminOk: number[]
}

const FIELDS = { name: { stringValue: 'probe' } }

function probesFor(collection: string): Probe[] {
  return [
    { verb: 'list', method: 'GET', path: `${ROOT}/${collection}?pageSize=1`, adminOk: [200] },
    { verb: 'get', method: 'GET', path: `${ROOT}/${collection}/probe`, adminOk: [200, 404] },
    {
      verb: 'create',
      method: 'POST',
      path: `${ROOT}/${collection}?documentId=probe`,
      body: { fields: FIELDS },
      adminOk: [200, 409],
    },
    {
      verb: 'update',
      method: 'PATCH',
      path: `${ROOT}/${collection}/probe?updateMask.fieldPaths=name`,
      body: { fields: FIELDS },
      adminOk: [200, 404],
    },
    { verb: 'delete', method: 'DELETE', path: `${ROOT}/${collection}/probe`, adminOk: [200, 404] },
  ]
}

async function call(
  base: string,
  probe: Probe,
  token: string | null,
): Promise<{ code: number; body: string }> {
  const res = await fetch(`${base}${probe.path}`, {
    method: probe.method,
    headers: {
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...(probe.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(probe.body === undefined ? {} : { body: JSON.stringify(probe.body) }),
  })
  return { code: res.status, body: (await res.text()).slice(0, 200) }
}

function describe(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}

/** The other half of the policy: the Admin SDK the API uses is not restricted by these rules. */
async function adminSdkCheck(): Promise<{ failures: string[]; notes: string[] }> {
  const failures: string[] = []
  const notes: string[] = []
  const { default: admin } = await import('firebase-admin')
  admin.initializeApp({ projectId: process.env['GCLOUD_PROJECT'] ?? PROJECT })
  const db = admin.firestore()
  try {
    const read = await db.collection('cycles').get()
    notes.push(`admin sdk: listed cycles over gRPC (${String(read.size)} docs) — the API's path works`)
    const written = await db.collection('cycles').doc('admin-probe').set({ probe: true })
    notes.push(
      `admin sdk: wrote cycles/admin-probe at ${written.writeTime.toDate().toISOString()}`,
    )
    await db.collection('cycles').doc('admin-probe').delete()
  } catch (err) {
    failures.push(`admin sdk: the bypass control itself failed, so client 403s prove nothing — ${describe(err)}`)
  }
  await db.terminate()
  return { failures, notes }
}

async function main(): Promise<void> {
  const host = process.env['FIRESTORE_EMULATOR_HOST']
  if (host === undefined || host === '') {
    process.stderr.write(
      'FIRESTORE_EMULATOR_HOST is unset — run this inside `npx firebase emulators:exec --only firestore ' +
        "--project demo-test 'npx tsx scripts/verify-rules-runtime.ts'` (needs a JRE 21+ on PATH).\n",
    )
    process.exit(1)
  }
  const base = `http://${host}`
  const failures: string[] = []
  const notes: string[] = [`emulator: ${host}`]

  const sdk = await adminSdkCheck()
  failures.push(...sdk.failures)
  notes.push(...sdk.notes)

  const collections: string[] = [...COLLECTION_NAMES, 'not_named_in_the_rules_file']
  let denied = 0
  let allowedForOwner = 0
  let checked = 0
  for (const collection of collections) {
    for (const probe of probesFor(collection)) {
      checked += 1
      const client = await call(base, probe, null)
      if (client.code === 403) {
        denied += 1
      } else {
        failures.push(
          `rules: an unauthenticated client ${probe.method} ${probe.verb} on ${collection} was NOT denied ` +
            `— got ${String(client.code)} ${client.body}`,
        )
      }
      const owner = await call(base, probe, OWNER)
      if (probe.adminOk.includes(owner.code)) {
        allowedForOwner += 1
      } else {
        failures.push(
          `control: the trusted caller's ${probe.method} ${probe.verb} on ${collection} got ` +
            `${String(owner.code)} ${owner.body}, so a refusal here is not the rules doing their job — ` +
            `wanted one of ${probe.adminOk.map(String).join('/')}`,
        )
      }
    }
  }
  notes.push(
    `client: ${String(denied)}/${String(checked)} unauthenticated verbs denied across ` +
      `${String(collections.length)} collections, including one no clause names (catch-all)`,
  )
  notes.push(`control: ${String(allowedForOwner)}/${String(checked)} of the same verbs passed for the owner`)

  // No clause names a subcollection path: `match /production/{docId}` is one document deep, so
  // `cycles/{id}/production` falls to the catch-all alone. Nothing in this API writes subcollections
  // (`api/lib/repo/firestore.ts` addresses every collection flat), but the path exists in the product
  // surface — a cycle with children — so the fall-through is probed rather than assumed.
  for (const path of [`${ROOT}/cycles/4/production?pageSize=1`, `${ROOT}/anything/deep/here`]) {
    checked += 1
    const client = await call(base, { verb: 'list', method: 'GET', path, adminOk: [200, 404] }, null)
    if (client.code === 403) {
      denied += 1
    } else {
      failures.push(
        `rules: an unauthenticated client GET on the nested path ${path} was NOT denied — ` +
          `got ${String(client.code)} ${client.body}`,
      )
    }
  }
  notes.push(
    `catch-all: ${String(denied)}/${String(checked)} denied in total, including two subcollection paths ` +
      'no clause names',
  )

  for (const note of notes) {
    process.stdout.write(`${note}\n`)
  }
  if (failures.length > 0) {
    for (const failure of failures) {
      process.stderr.write(`${failure}\n`)
    }
    process.exitCode = 1
    return
  }
  process.stdout.write('rules: RUNTIME OK — deny-all enforced by the emulator, Admin SDK unaffected\n')
}

main().catch((err: unknown) => {
  process.stderr.write(`${describe(err)}\n`)
  process.exit(1)
})
