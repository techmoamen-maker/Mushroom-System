import { createDb, type MushroomDb } from '@/src/lib/data/db'
import { Runtime, setRuntime } from '@/src/hooks/runtime'

/**
 * Test seam for the client project: a route-table `fetch` so UI tests exercise the
 * real `ApiClient` (envelope, `Idempotency-Key`, error mapping) without a server.
 */
export interface MockCall {
  method: string
  path: string
  search: string
  body: unknown
  headers: Record<string, string>
}

type Respond = (call: MockCall) => Response

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export function errorResponse(
  code: string,
  message: string,
  status: number,
  options: { retryable?: boolean; correlationId?: string; details?: unknown } = {},
): Response {
  return jsonResponse(
    {
      error: {
        code,
        message,
        retryable: options.retryable ?? false,
        correlation_id: options.correlationId ?? 'corr-test',
        ...(options.details === undefined ? {} : { details: options.details }),
      },
    },
    status,
  )
}

export class MockServer {
  readonly calls: MockCall[] = []
  /** Flipped by a test to make every request fail the way an unreachable device does. */
  offline = false
  private readonly table = new Map<string, Respond>()

  on(method: string, path: string, respond: Respond): this {
    this.table.set(`${method} ${path}`, respond)
    return this
  }

  onJson(method: string, path: string, data: unknown, status = 200): this {
    return this.on(method, path, () => jsonResponse(data, status))
  }

  /** Requests with a query string still match on the pathname. */
  handle: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost:3000')
    const raw = init?.body
    const call: MockCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      search: url.search,
      body: typeof raw === 'string' && raw !== '' ? JSON.parse(raw) : undefined,
      headers: Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]),
      ),
    }
    if (this.offline) {
      throw new TypeError('offline')
    }
    this.calls.push(call)
    const respond = this.table.get(`${call.method} ${call.path}`)
    if (respond === undefined) {
      return errorResponse('NOT_FOUND', `مفيش مسار ${call.path}`, 404)
    }
    return respond(call)
  }

  countFor(method: string, path: string): number {
    return this.calls.filter((call) => call.method === method && call.path === path).length
  }
}

export interface TestRuntime {
  runtime: Runtime
  db: MushroomDb
  server: MockServer
}

/** A fresh Dexie name per test keeps `fake-indexeddb` state from leaking between them. */
export function installRuntime(
  tag: string,
  server: MockServer,
  collections: readonly string[] = ['greenhouses'],
): TestRuntime {
  const db = createDb(`ui-test-${tag}-${Math.random().toString(36).slice(2)}`)
  const runtime = new Runtime({
    db,
    fetchImpl: server.handle,
    collections,
    flushIntervalMs: 60_000,
    pullIntervalMs: 60_000,
    // A confirmation toast self-dismisses 4 s after it appears. Reading it off the screen then depends
    // on how busy the machine is, not on the app, so the harness gives the toast long enough to be read
    // and `src/test/client/toast-ttl.test.ts` pins the dismissal rule against a controlled clock.
    toastTtlMs: 600_000,
  })
  setRuntime(runtime)
  return { runtime, db, server }
}

export function teardownRuntime(): void {
  setRuntime(null)
}
