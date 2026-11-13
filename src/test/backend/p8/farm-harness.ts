import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp } from '../../../../api/index'
import { createServerContext, type ServerContext } from '../../../../api/lib/context'
import { generateDeviceKey, hashDeviceKey } from '../../../../api/lib/device-auth'
import { MemoryRepo } from '../../../../api/lib/repo/memory'
import type { RepoBackend } from '../../../../api/lib/repo/repo'
import { runSeed } from '../../../../scripts/seed'
import { devPinFor } from '../../../../api/lib/dev-pins'

/**
 * One server, one farm: the fixture is `scripts/seed.ts` (the deploy truth), not a
 * second hand-written farm. Tests add only the rows the rule under test reads.
 */

export const FROZEN_NOW = '2026-07-18T08:00:00.000Z'
const SESSION_SECRET = 'test-session-secret-0123456789abcdef'
/**
 * Invented here, never deployed: with no pepper configured `authenticateDevice` answers 500 before
 * it looks at a key, so the device lane would be untestable.
 */
const DEVICE_PEPPER = 'test-device-pepper-0123456789abcdef'

export interface ApiResult {
  status: number
  body: Record<string, unknown>
  headers: Headers
}

export interface RequestOptions {
  body?: unknown
  token?: string | null
  ifMatch?: number
  headers?: Record<string, string>
}

export interface Farm {
  ctx: ServerContext
  repo: RepoBackend
  ownerToken: string
  request(method: string, path: string, options?: RequestOptions): Promise<ApiResult>
  get(path: string, token?: string): Promise<ApiResult>
  loginAs(userId: string, pin: string): Promise<string>
  close(): Promise<void>
}

export function data<T>(result: ApiResult): T {
  return result.body['data'] as T
}

export function errorCode(result: ApiResult): string | undefined {
  return (result.body['error'] as { code: string } | undefined)?.code
}

export function errorDetails(result: ApiResult): Record<string, unknown> | undefined {
  return (result.body['error'] as { details?: Record<string, unknown> } | undefined)?.details
}

/**
 * A real user with a real role, created over `POST /api/users` and logged in over
 * `/api/auth/login`. The seeded farm carries only owner/supervisor/harvesting_lead, so
 * the two roles that hold an approval limit (`storekeeper`, `accountant`) need a user.
 * The PIN is invented here and belongs to no deployed system.
 */
export async function addUserWithRole(farm: Farm, name: string, role: string, pin: string): Promise<string> {
  const created = await farm.request('POST', '/users', {
    body: { name, role, pin, is_active: true, color: '112233' },
  })
  if (created.status !== 201) {
    throw new Error(`user create failed: ${created.status} ${JSON.stringify(created.body)}`)
  }
  const id = (created.body['data'] as { id: string }).id
  return farm.loginAs(id, pin)
}

export async function startFarm(): Promise<Farm> {
  return startFarmOn(new MemoryRepo({ now: () => FROZEN_NOW }))
}

/**
 * The same farm over any `RepoBackend`, so a test can drive the routes through the deployed Firestore
 * adapter rather than the in-memory double. The seed runs through that backend too — `runSeed` speaks
 * `RepoBackend` — so the rows arrive with the adapter's own stamps, cursors and conflict rules.
 */
export async function startFarmOn(repo: RepoBackend): Promise<Farm> {
  await runSeed(repo, { withDevPins: true })
  const ctx = createServerContext({
    repo,
    now: () => new Date(FROZEN_NOW),
    sessionSecret: SESSION_SECRET,
    devicePepper: DEVICE_PEPPER,
  })
  const server = createApp(ctx).listen(0)
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const farm: Farm = {
    ctx,
    repo,
    ownerToken: '',
    async request(method, path, options = {}) {
      const headers: Record<string, string> = { ...options.headers }
      if (options.body !== undefined) {
        headers['content-type'] = 'application/json'
      }
      if (options.ifMatch !== undefined) {
        headers['if-match'] = `"${options.ifMatch}"`
      }
      const token = options.token === null ? undefined : (options.token ?? farm.ownerToken)
      if (token !== undefined) {
        headers.authorization = `Bearer ${token}`
      }
      const res = await fetch(`${baseUrl}/api${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
      const text = await res.text()
      return {
        status: res.status,
        body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
        headers: res.headers,
      }
    },
    get(path, token) {
      return farm.request('GET', path, token === undefined ? {} : { token })
    },
    async loginAs(userId, pin) {
      const res = await farm.request('POST', '/auth/login', {
        body: { user_id: userId, pin },
        token: null,
      })
      if (res.status !== 200) {
        throw new Error(`login failed for ${userId}: ${res.status} ${JSON.stringify(res.body)}`)
      }
      return (res.body['data'] as { token: string }).token
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }

  farm.ownerToken = await farm.loginAs('1', devPinFor('1'))
  return farm
}

export async function addRow(
  farm: Farm,
  collection: string,
  id: string,
  record: Record<string, unknown>,
): Promise<void> {
  await farm.repo.create(collection, { id, data: record, actor: 'seed' })
}

export async function readRev(farm: Farm, collection: string, id: string): Promise<number> {
  const doc = await farm.repo.get(collection, id)
  if (doc === null) {
    throw new Error(`missing ${collection}/${id}`)
  }
  return doc['rev'] as number
}

/**
 * A registered probe, minted with an id the caller chooses. Over `POST /api/devices` a key is
 * returned exactly once and the id is a `randomUUID()` (`api/routes/telemetry.ts:127-168`), so a
 * fixture of two hundred of them would sort in an order nobody can predict. The stored shape is the
 * route's own: `key_hash` with the harness pepper, `last_seen_at` null.
 */
export async function addDeviceFixture(farm: Farm, id: string, name: string): Promise<string> {
  const key = generateDeviceKey()
  await farm.repo.create('devices', {
    id,
    actor: 'seed',
    data: {
      chamber_id: '1',
      name,
      is_active: true,
      firmware: null,
      key_hash: hashDeviceKey(key, DEVICE_PEPPER),
      last_seen_at: null,
    },
  })
  return key
}

/** A customer carrying every field `customerConfig.required` demands of a real write. */
export async function addWholesaleCustomer(farm: Farm): Promise<void> {
  await addRow(farm, 'customers', '1', {
    name: 'تاجر الجملة',
    type: 'wholesale',
    phone: null,
    credit_limit_piastres: 0,
    payment_terms_days: 30,
    is_active: true,
    notes: null,
  })
}

/** Cycle 4 as seeded, with a known cost base: one material issue and one grade-A harvest. */
export async function addCycle4Costs(farm: Farm): Promise<void> {
  await addRow(farm, 'inventory_movements', 'm1', {
    item_id: '1',
    type: 'issue',
    qty_milli: 4000,
    cycle_id: '4',
    chamber_id: '1',
    supplier_id: null,
    unit_cost_piastres: 100000,
    occurred_at: '2026-07-18T08:00:00.000Z',
    reason: null,
    waste_category: null,
    ref_doc_id: null,
  })
  await addRow(farm, 'production', 'p1', {
    cycle_id: '4',
    grade: 'A',
    flush_no: 1,
    harvest_date: '2026-07-18',
    gross_weight_g: 1300000,
    net_weight_g: 1234567,
    worker_id: '1',
    qty_unit: 'kg',
  })
}
