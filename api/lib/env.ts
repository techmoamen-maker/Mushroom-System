import 'dotenv/config'
import { z } from 'zod'

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8787),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SESSION_SECRET: z.string().min(32).optional(),
  /** Used whenever Firestore credentials are absent; `data/` is created on first write. */
  SQLITE_PATH: z.string().min(1).default('data/mushroom.sqlite'),
  FIREBASE_PROJECT_ID: z.string().min(1).optional(),
  FIREBASE_CLIENT_EMAIL: z.string().email().optional(),
  FIREBASE_PRIVATE_KEY: z.string().min(50).optional(),
  DEVICE_KEY_PEPPER: z.string().min(32).optional(),
})

export const env = EnvSchema.parse(process.env)

export const APP_VERSION = '0.1.0'

const PIN_HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{128}$/

export function getPinHashes(): Map<number, string> {
  const out = new Map<number, string>()
  for (let i = 1; i <= 4; i++) {
    const raw = process.env[`PIN_HASH_USER_${i}`]
    if (raw === undefined || raw === '') {
      continue
    }
    if (!PIN_HASH_RE.test(raw)) {
      throw new Error(`PIN_HASH_USER_${i} has an invalid format; expected "<salt16hex>:<scrypt64hex>"`)
    }
    out.set(i, raw)
  }
  return out
}

export function requireSessionSecret(): string {
  if (env.SESSION_SECRET === undefined) {
    throw new Error(
      'SESSION_SECRET is not configured; set it to 32+ hex bytes before issuing tokens',
    )
  }
  return env.SESSION_SECRET
}

export function requireDeviceKeyPepper(): string {
  if (env.DEVICE_KEY_PEPPER === undefined) {
    throw new Error('DEVICE_KEY_PEPPER is not configured; sensor devices cannot authenticate')
  }
  return env.DEVICE_KEY_PEPPER
}

export function hasFirebaseCredentials(): boolean {
  return (
    env.FIREBASE_PROJECT_ID !== undefined &&
    env.FIREBASE_CLIENT_EMAIL !== undefined &&
    env.FIREBASE_PRIVATE_KEY !== undefined
  )
}
