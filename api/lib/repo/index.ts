import { hasFirebaseCredentials } from '../env'
import { FirestoreRepo } from './firestore'
import { MemoryRepo } from './memory'
import type { RepoBackend } from './repo'

export function makeRepo(): RepoBackend {
  return hasFirebaseCredentials() ? new FirestoreRepo() : new MemoryRepo()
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
