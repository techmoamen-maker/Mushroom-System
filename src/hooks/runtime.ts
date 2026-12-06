import { ApiClient } from '@/src/lib/data/api-client'
import { createDb, getMeta, readRecord, setMeta, type MushroomDb, type OutboxOp } from '@/src/lib/data/db'
import { discardFailed, discardStuckLocalRows, enqueueWrite, flushOutbox, hasPendingWrite } from '@/src/lib/data/outbox'
import { pullCollection, syncAll, SYNC_COLLECTIONS } from '@/src/lib/data/sync'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import { COPY } from '@/src/lib/i18n'
import type { ReactNode } from 'react'

/**
 * Client runtime (PLAN-frontend.md §3.1): the backend-owned Dexie layer *is* the
 * store, so this module only wires it — optimistic writes, an outbox drain, delta
 * pulls on the server clock, and the one status object every screen reads.
 * No timers or storage of business data outside Dexie (FE-3, INV-5).
 */

export type SyncState = 'idle' | 'pending' | 'offline' | 'failed' | 'blocked'

export interface SyncSnapshot {
  state: SyncState
  pendingCount: number
  failedCount: number
  reachable: boolean
  lastSyncAt: string | null
  lastErrorCode: string | null
  lastErrorMessage: string | null
}

export type ToastTone = 'success' | 'error' | 'warning' | 'info'

export interface Toast {
  id: string
  tone: ToastTone
  /**
   * `ReactNode` because a confirmation toast has to carry the server's own number
   * (`الفاتورة اتحفظت — INV-2026-0142`), and a Latin/digit run inside Arabic only
   * reads right inside `<bdi dir="ltr">` (FE-1). `ToastHost` already renders it.
   */
  text: ReactNode
  sticky: boolean
  correlationId: string | null
}

export interface WriteInput {
  collection: string
  op: OutboxOp
  docId: string
  payload: Record<string, unknown> | null
  ifMatch?: number | null
  idempotencyKey?: string
}

export interface WriteResult {
  queued: boolean
  duplicate: boolean
  message: string | null
}

export interface RuntimeOptions {
  db?: MushroomDb
  fetchImpl?: typeof fetch
  /** Overrides `apiBaseUrl()`; unset means "ask the build". */
  baseUrl?: string
  /** Test seam: pull only these collections. */
  collections?: readonly string[]
  flushIntervalMs?: number
  pullIntervalMs?: number
  /** Test seam: how long a non-sticky toast survives. Defaults to `TOAST_TTL_MS`. */
  toastTtlMs?: number
  now?: () => number
}

/**
 * Where the API lives. `VITE_CONVEX_SITE_URL` is the Convex deployment's HTTP address, and
 * `convex/http.ts` serves the same `/api` surface there that `vite.config.ts` proxies to Express on this
 * machine, so switching backends is this one string. Unset keeps the relative `/api`: the Express server
 * still works unchanged, and so does every test that never mentions the variable.
 */
export function apiBaseUrl(): string {
  const site = import.meta.env.VITE_CONVEX_SITE_URL
  if (site === undefined || site.trim() === '') {
    return '/api'
  }
  return `${site.trim().replace(/\/+$/, '')}/api`
}

const FLUSH_INTERVAL_MS = 2_000
const PULL_INTERVAL_MS = 60_000
/**
 * A confirmation toast is gone after this. Errors are sticky and do not use it. It is a field, not a
 * literal at the call site, because a UI test that reads a toast off the screen must not be racing a
 * wall clock (`src/test/ui/mock-server.ts:installRuntime` lengthens it; `src/test/client/toast-ttl.test.ts`
 * pins the rule itself with a controlled clock).
 */
const TOAST_TTL_MS = 4_000

/** Marks the one-time cleanup of failed rows whose payload points at an id that was never created. */
const STUCK_LOCAL_MIGRATION_KEY = 'outbox_stuck_local_v1'

function newId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  return `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

type Listener = () => void

class Store<T> {
  private snapshot: T
  private readonly listeners = new Set<Listener>()

  constructor(initial: T) {
    this.snapshot = initial
  }

  get = (): T => this.snapshot

  set(next: T): void {
    this.snapshot = next
    for (const listener of this.listeners) {
      listener()
    }
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

export class Runtime {
  readonly db: MushroomDb
  readonly api: ApiClient
  readonly sync = new Store<SyncSnapshot>({
    state: 'idle',
    pendingCount: 0,
    failedCount: 0,
    reachable: true,
    lastSyncAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  })
  readonly toasts = new Store<Toast[]>([])

  private readonly collections: readonly string[]
  private readonly flushIntervalMs: number
  private readonly pullIntervalMs: number
  private readonly toastTtlMs: number
  private readonly now: () => number
  private flushTimer: ReturnType<typeof setInterval> | null = null
  private pullTimer: ReturnType<typeof setInterval> | null = null
  private readonly unauthorizedListeners = new Set<Listener>()
  private pumping = false
  private pulling = false
  /** Requests that arrived while a pull was running are re-run, never dropped. */
  private readonly deferredCollections = new Set<string>()
  private deferredFullPull = false
  private deferredWaiters: Array<() => void> = []

  constructor(options: RuntimeOptions = {}) {
    this.db = options.db ?? createDb()
    this.api = new ApiClient({ baseUrl: options.baseUrl ?? apiBaseUrl(), fetchImpl: options.fetchImpl })
    this.collections = options.collections ?? SYNC_COLLECTIONS
    this.flushIntervalMs = options.flushIntervalMs ?? FLUSH_INTERVAL_MS
    this.pullIntervalMs = options.pullIntervalMs ?? PULL_INTERVAL_MS
    this.toastTtlMs = options.toastTtlMs ?? TOAST_TTL_MS
    this.now = options.now ?? (() => Date.now())
  }

  toast(tone: ToastTone, text: ReactNode, options: { sticky?: boolean; correlationId?: string | null } = {}): void {
    const toast: Toast = {
      id: newId(),
      tone,
      text,
      sticky: options.sticky ?? tone === 'error',
      correlationId: options.correlationId ?? null,
    }
    this.toasts.set([...this.toasts.get(), toast])
    if (!toast.sticky) {
      setTimeout(() => this.dismissToast(toast.id), this.toastTtlMs)
    }
  }

  dismissToast(id: string): void {
    this.toasts.set(this.toasts.get().filter((toast) => toast.id !== id))
  }

  setToken(token: string | null): void {
    this.api.setToken(token)
    if (token !== null) {
      void this.refresh({ silent: true })
    }
  }

  onUnauthorized(listener: Listener): () => void {
    this.unauthorizedListeners.add(listener)
    return () => {
      this.unauthorizedListeners.delete(listener)
    }
  }

  /** A 401 anywhere means the memory-only token is gone: lock, never silent-retry. */
  sessionExpired(): void {
    this.api.setToken(null)
    for (const listener of this.unauthorizedListeners) {
      listener()
    }
  }

  private update(patch: Partial<SyncSnapshot>): void {
    const merged = { ...this.sync.get(), ...patch }
    merged.state = deriveState(merged)
    this.sync.set(merged)
  }

  /**
   * Optimistic write: cache row + durable outbox row in one transaction (INV-4).
   * A second identical submit while the first is unsent is refused, not queued
   * twice (PLAN §12 risk 1).
   */
  async submitWrite(input: WriteInput): Promise<WriteResult> {
    // A second *create* while one is unsent is refused, not queued twice
    // (PLAN §12 risk 1). Update/delete instead coalesce onto the pending row
    // inside `enqueueWrite`, so edit-then-delete needs no waiting or retry.
    if (input.op === 'create' && (await hasPendingWrite(this.db, input.collection, input.docId))) {
      return { queued: false, duplicate: true, message: null }
    }
    await enqueueWrite(this.db, {
      collection: input.collection,
      op: input.op,
      docId: input.docId,
      payload: input.payload,
      ifMatch: input.ifMatch ?? null,
      idempotencyKey: input.idempotencyKey,
    })
    await this.countRows()
    void this.pump()
    return { queued: true, duplicate: false, message: null }
  }

  /**
   * Re-queue a rejected row after the user fixes it. The current `rev` is pulled
   * first so the retry carries a fresh `If-Match` instead of conflicting again.
   */
  async retryFailed(seq: number): Promise<void> {
    const row = await this.db.outbox.get(seq)
    if (row === undefined) {
      return
    }
    await this.db.outbox.delete(seq)
    await this.refresh({ collection: row.collection, silent: true })
    const doc = await readRecord(this.db, row.collection, row.doc_id)
    const rev = typeof doc?.['rev'] === 'number' ? doc['rev'] : null
    await this.submitWrite({
      collection: row.collection,
      op: row.op,
      docId: row.doc_id,
      payload: row.payload,
      ifMatch: row.op === 'create' ? null : rev,
      // The original key, so a create whose response was lost is recognised as a replay.
      idempotencyKey: row.idempotency_key,
    })
  }

  async discard(seq: number): Promise<void> {
    await discardFailed(this.db, seq)
    await this.countRows()
  }

  async countRows(): Promise<void> {
    const pendingCount = await this.db.outbox.where('state').equals('pending').count()
    const failedCount = await this.db.outbox.where('state').equals('failed').count()
    this.update({ pendingCount, failedCount })
  }

  /** Drain the outbox in seq order, then pull deltas (single in-flight pass). */
  async pump(): Promise<void> {
    if (this.pumping) {
      return
    }
    // A cold open lands on `/lock` with a durable queue and no token, and the flush timer runs from the
    // shell. An unauthenticated write is answered 401, which `isPermanentFailure` treats as permanent, so
    // pumping without a session would roll back and park every queued write before the farmer signs in.
    // The queue waits for the session instead: `setToken` pulls, and the timer drains right after.
    if (!this.api.hasToken()) {
      return
    }
    this.pumping = true
    try {
      for (;;) {
        const result = await flushOutbox(this.db, this.api, { now: this.now })
        if (result.sent > 0) {
          await this.countRows()
        }
        if (result.error === undefined) {
          if (result.sent > 0) {
            await this.refresh({ silent: true })
          }
          return
        }
        const error = result.error
        this.update({
          reachable: error.code !== NETWORK_ERROR_CODE,
          lastErrorCode: error.code,
          lastErrorMessage: error.message,
        })
        if (error.code === NETWORK_ERROR_CODE) {
          return
        }
        if (error.status === 401) {
          this.sessionExpired()
          return
        }
        await this.countRows()
        this.toast('error', error.message, { correlationId: error.correlationId })
        return
      }
    } finally {
      this.pumping = false
    }
  }

  /** Pull every collection since the stored server time (never the device clock). */
  async refresh(options: { silent?: boolean; collection?: string } = {}): Promise<void> {
    if (this.pulling) {
      if (options.collection === undefined) {
        this.deferredFullPull = true
      } else {
        this.deferredCollections.add(options.collection)
      }
      // The caller still gets a promise that settles when its data has landed.
      return new Promise<void>((resolve) => {
        this.deferredWaiters.push(resolve)
      })
    }
    if (!this.api.hasToken()) {
      return
    }
    this.pulling = true
    try {
      const result = options.collection !== undefined
        ? await pullCollection(this.db, this.api, options.collection)
        : await syncAll(this.db, this.api, this.collections)
      this.update({
        reachable: true,
        lastSyncAt: result.serverTime,
        lastErrorCode: null,
        lastErrorMessage: null,
      })
      await this.countRows()
    } catch (err) {
      const error = err instanceof ClientError ? err : this.toUnknown(err)
      this.update({ reachable: error.code !== NETWORK_ERROR_CODE, lastErrorCode: error.code, lastErrorMessage: error.message })
      if (error.status === 401) {
        this.sessionExpired()
      } else if (options.silent !== true) {
        this.toast('error', error.message, { correlationId: error.correlationId })
      }
    } finally {
      this.pulling = false
      void this.drainDeferredRefreshes()
    }
  }

  private async drainDeferredRefreshes(): Promise<void> {
    try {
      if (this.deferredFullPull) {
        this.deferredFullPull = false
        this.deferredCollections.clear()
        await this.refresh({ silent: true })
        return
      }
      if (this.deferredCollections.size === 0) {
        return
      }
      const collections = [...this.deferredCollections]
      this.deferredCollections.clear()
      for (const collection of collections) {
        await this.refresh({ collection, silent: true })
      }
    } finally {
      const waiters = this.deferredWaiters
      this.deferredWaiters = []
      for (const resolve of waiters) {
        resolve()
      }
    }
  }

  private toUnknown(err: unknown): ClientError {
    if (err instanceof ClientError) {
      return err
    }
    return new ClientError({
      code: 'INTERNAL',
      message: COPY.states.errorUnexpected,
      status: 0,
      retryable: true,
      details: { cause: err instanceof Error ? err.message : String(err) },
    })
  }

  /** One-time on app start: park failed rows that reference a local-* id the server never got. */
  private async discardStuckLocalRows(): Promise<void> {
    if ((await getMeta(this.db, STUCK_LOCAL_MIGRATION_KEY)) !== null) {
      return
    }
    const count = await discardStuckLocalRows(this.db)
    await setMeta(this.db, STUCK_LOCAL_MIGRATION_KEY, new Date(this.now()).toISOString())
    console.info(`[outbox] discarded ${count} stuck local-* rows`)
    await this.countRows()
  }

  /** Start the app loop: flush while pending, pull while visible. */
  start(): () => void {
    const onOnline = (): void => {
      this.update({ reachable: true })
      void this.pump()
      void this.refresh({ silent: true })
    }
    const onOffline = (): void => {
      this.update({ reachable: false })
    }
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        void this.refresh({ silent: true })
      }
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    document.addEventListener('visibilitychange', onVisibility)

    this.flushTimer = setInterval(() => {
      if (this.sync.get().pendingCount > 0 && this.sync.get().reachable) {
        void this.pump()
      }
    }, this.flushIntervalMs)
    this.pullTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && this.sync.get().reachable) {
        void this.refresh({ silent: true })
      }
    }, this.pullIntervalMs)

    void this.discardStuckLocalRows()
    void this.countRows()
    void this.refresh({ silent: true })

    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      document.removeEventListener('visibilitychange', onVisibility)
      if (this.flushTimer !== null) {
        clearInterval(this.flushTimer)
      }
      if (this.pullTimer !== null) {
        clearInterval(this.pullTimer)
      }
    }
  }

  /** Sign-out clears the memory-only token and wipes the local cache so the
   *  next user who opens the lock screen cannot read the previous user's rows.
   *  The sync engine repopulates from the server after the next login. */
  clearSession(): void {
    this.api.setToken(null)
    void (async () => {
      for (const table of this.db.tables) {
        await table.clear()
      }
    })()
    this.update({ lastSyncAt: null, lastErrorCode: null, lastErrorMessage: null })
  }
}

function deriveState(snapshot: SyncSnapshot): SyncState {
  if (!snapshot.reachable) {
    return 'offline'
  }
  if (snapshot.failedCount > 0) {
    return 'failed'
  }
  if (snapshot.lastErrorCode === 'CONFLICT_VERSION') {
    return 'blocked'
  }
  if (snapshot.pendingCount > 0) {
    return 'pending'
  }
  return 'idle'
}

let singleton: Runtime | null = null

export function getRuntime(): Runtime {
  if (singleton === null) {
    singleton = new Runtime()
  }
  return singleton
}

/** Test seam only — production code uses the singleton. */
export function setRuntime(runtime: Runtime | null): void {
  singleton = runtime
}
