import { cert, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { env } from './env'
import { ApiError } from './errors'

let cached: { app: App; db: Firestore } | null = null

function initialize(): { app: App; db: Firestore } {
  const projectId = env.FIREBASE_PROJECT_ID
  const clientEmail = env.FIREBASE_CLIENT_EMAIL
  const privateKeyRaw = env.FIREBASE_PRIVATE_KEY
  if (
    projectId === undefined ||
    clientEmail === undefined ||
    privateKeyRaw === undefined
  ) {
    throw ApiError.make('INTERNAL', {
      field: 'FIREBASE_PROJECT_ID',
      reason:
        'Firebase Admin credentials are not configured (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY)',
    })
  }
  const private_key = privateKeyRaw.replace(/\\n/g, '\n')
  const app = initializeApp({
    projectId,
    credential: cert({
      projectId,
      clientEmail,
      privateKey: private_key,
    }),
  })
  const db = getFirestore(app)
  db.settings({ ignoreUndefinedProperties: true })
  return { app, db }
}

export function getFirestoreDb(): Firestore {
  if (cached === null) {
    cached = initialize()
  }
  return cached.db
}
