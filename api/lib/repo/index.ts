import { env, hasFirebaseCredentials } from '../env'
import { FirestoreRepo } from './firestore'
import { SqliteRepo } from './sqlite'
import type { RepoBackend } from './repo'

/**
 * Firestore when credentials exist, otherwise a file on this machine. The fallback used to be
 * `MemoryRepo`, which accepted every write and lost them all on restart — a server that looked
 * healthy and kept nothing.
 */
export function makeRepo(): RepoBackend {
  return hasFirebaseCredentials() ? new FirestoreRepo() : new SqliteRepo({ path: env.SQLITE_PATH })
}

/**
 * Scripts must not silently write to a throwaway memory store when the operator
 * expects Firestore. `requireRepo` fails loudly; tests inject `new MemoryRepo()` directly.
 */
export function requireRepo(): RepoBackend {
  if (!hasFirebaseCredentials()) {
    throw new Error(
      'Firebase Admin credentials are not configured (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY)',
    )
  }
  return new FirestoreRepo()
}
