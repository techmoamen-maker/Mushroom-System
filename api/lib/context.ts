import { env, requireSessionSecret } from './env'
import { makeRepo } from './repo'
import type { RepoBackend } from './repo/repo'

export interface ServerContext {
  repo: RepoBackend
  now: () => Date
  /** Resolved lazily so a missing secret fails at login, not at import. */
  sessionSecret: string | null
  devicePepper: string | null
  /** In-process session-revocation cache (60 s), keyed by session id. */
  sessionCache: Map<string, { revokedAt: string | null; checkedAt: number }>
  /** Sliding-window rate-limit buckets. */
  rateBuckets: Map<string, number[]>
}

export interface ServerContextOverrides {
  repo?: RepoBackend
  now?: () => Date
  sessionSecret?: string
  devicePepper?: string
}

export function createServerContext(overrides: ServerContextOverrides = {}): ServerContext {
  return {
    repo: overrides.repo ?? makeRepo(),
    now: overrides.now ?? (() => new Date()),
    sessionSecret:
      overrides.sessionSecret ?? (env.SESSION_SECRET === undefined ? null : requireSessionSecret()),
    devicePepper: overrides.devicePepper ?? env.DEVICE_KEY_PEPPER ?? null,
    sessionCache: new Map(),
    rateBuckets: new Map(),
  }
}

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000
/** Mirrors `convex/lib/constants.ts`: the long session a device asks for to open offline. */
export const DEVICE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const SESSION_CACHE_MS = 60 * 1000
export const MAX_LOGIN_ATTEMPTS = 5
export const LOCKOUT_MS = 15 * 60 * 1000
