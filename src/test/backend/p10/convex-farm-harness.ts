import { convexTest } from 'convex-test'
import schema from '../../../../convex/schema'
import { modules } from '../../../../convex/_test_modules.test'
import { internal } from '../../../../convex/_generated/api'
import { documentedSaltFor, hashPin } from '../../../../api/lib/pin'

/**
 * The Convex backend, in memory, driven over its own HTTP surface.
 *
 * This is the `convex/` twin of `src/test/backend/p8/farm-harness.ts`, and it is deliberately shaped
 * like it — same `Farm`, same `request`/`get`/`loginAs`/`data` calls — so the two suites read as one
 * specification with two backends. The fixture is `convex/seed.ts` (`seedDev`), which mirrors
 * `scripts/seed.ts`: users 1-4, greenhouse 1, variety 1, cycle 4 in harvesting, petty cash 1, the
 * four settings documents and the `meta` counters. Tests add only the rows the rule under test reads.
 *
 * Three differences from the Express harness are load-bearing, and no test here hides them:
 * 1. **The clock is real.** `convex-test` pins `Date` inside a transaction to the wall clock, so
 *    nothing here is frozen. Anything whose expected value would move with today's date (operating
 *    days, rent proration, `updated_at`) is asserted as a delta between two reads, never as an
 *    absolute number. Absolute numbers are asserted only where the fixture fixes them.
 * 2. **Rows arrive over the API, not through a repo back door.** The Express harness seeds with
 *    `repo.create(...)`, which skips validation. Here every row goes through the router, so the
 *    Convex validators are part of the test. Where a validator disagrees with the p8 fixture body,
 *    this file says so in a comment rather than quietly seeding around it.
 * 3. **`POST` needs an `idempotency-key`.** `convex/lib/idempotency.ts:26` rejects a missing or blank
 *    key with `VALIDATION_FAILED` for every generic create route, so `request()` mints a fresh key
 *    per call unless the caller brings its own.
 */

const SESSION_SECRET = 'test-session-secret-0123456789abcdef'
/**
 * `convex/lib/token.ts:17` reads `process.env.SESSION_SECRET` at signing time (≥32 chars or it throws
 * `INTERNAL`), so this is set when the harness module is evaluated — before any request runs. It is
 * invented here and belongs to no deployment.
 */
process.env.SESSION_SECRET = SESSION_SECRET

/** `convex/seed_node.ts:11-16` and `scripts/seed.ts:38-43`, byte for byte. */
const DOCUMENTED_PINS: Record<string, string> = {
  '1': '[PIN_USER_1_redacted]',
  '2': '[PIN_USER_2_redacted]',
  '3': '[PIN_USER_3_redacted]',
  '4': '[PIN_USER_4_redacted]',
}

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

function createBackend() {
  return convexTest(schema, modules)
}

export type TestBackend = ReturnType<typeof createBackend>

export interface Farm {
  /** The in-memory Convex deployment, for the rare direct internal call. */
  t: TestBackend
  ownerToken: string
  request(method: string, path: string, options?: RequestOptions): Promise<ApiResult>
  get(path: string, token?: string): Promise<ApiResult>
  post(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResult>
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

/** Body text of a response — the thing to paste into a failure report. */
export function describeResult(result: ApiResult): string {
  return `${result.status} ${JSON.stringify(result.body)}`
}

export async function startConvexFarm(): Promise<Farm> {
  const t = createBackend()

  // `api/lib/pin.ts:hashPin(pin, documentedSaltFor(id))` is what `scripts/seed.ts:66` and
  // `convex/seed_node.ts:36` both store; `convex/auth_node.ts:21` is the verifier under test. If the
  // two ever drift, the `loginAs('1', …)` at the bottom of this function throws AUTH_INVALID_PIN and
  // every file in this suite dies at `beforeAll` — a pinned hash parity check, not a silent fallback.
  const pins = Object.entries(DOCUMENTED_PINS).map(([id, pin]) => ({
    id,
    pinHash: hashPin(pin, documentedSaltFor(id)),
  }))
  const seeded = await t.mutation(internal.seed.seedDev, { pins })
  if (seeded.written === 0) {
    throw new Error(`seedDev wrote nothing: ${JSON.stringify(seeded)}`)
  }

  let idempotencyCounter = 0
  const farm: Farm = {
    t,
    ownerToken: '',
    async request(method, path, options = {}) {
      const headers: Record<string, string> = { ...options.headers }
      const hasBody = options.body !== undefined && method !== 'GET' && method !== 'HEAD'
      if (hasBody) {
        headers['content-type'] = 'application/json'
      }
      if (method === 'POST' && headers['idempotency-key'] === undefined) {
        headers['idempotency-key'] = `p10-${process.pid}-${idempotencyCounter++}`
      }
      if (options.ifMatch !== undefined) {
        headers['if-match'] = `"${options.ifMatch}"`
      }
      const token = options.token === null ? undefined : (options.token ?? farm.ownerToken)
      if (token !== undefined) {
        headers.authorization = `Bearer ${token}`
      }
      const response = await t.fetch(`/api${path}`, {
        method,
        headers,
        body: hasBody ? JSON.stringify(options.body) : undefined,
      })
      const text = await response.text()
      return {
        status: response.status,
        body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
        headers: response.headers,
      }
    },
    get(path, token) {
      return farm.request('GET', path, token === undefined ? {} : { token })
    },
    post(path, body, options = {}) {
      return farm.request('POST', path, { ...options, body })
    },
    async loginAs(userId, pin) {
      const res = await farm.request('POST', '/auth/login', {
        body: { user_id: userId, pin },
        token: null,
      })
      if (res.status !== 200) {
        throw new Error(`login failed for ${userId}: ${describeResult(res)}`)
      }
      return (res.body['data'] as { token: string }).token
    },
    async close() {
      // Nothing listens on a port and nothing outlives the `convexTest` instance: every farm in this
      // suite owns its own in-memory database, so a new `startConvexFarm()` is a new farm.
    },
  }

  farm.ownerToken = await farm.loginAs('1', DOCUMENTED_PINS['1'] as string)
  return farm
}

/**
 * Cycle 4 as seeded, with a known cost base: one material issue and one grade-A harvest — the same
 * two rows `p8/farm-harness.ts:201` calls `addCycle4Costs`.
 *
 * The field values are copied from the Express fixture. Two legs are added because `convex/` refuses
 * to shortcut them: `inventory_movements` is not creatable over the generic router
 * (`convex/lib/resources.ts:500` sets `create: null`), so the issue goes through
 * `POST /api/inventory/issue`, whose unit cost is the item's weighted average
 * (`convex/inventory_ops.ts:233`) and which therefore needs the matching `POST /api/inventory/receive`
 * first. Receiving 4000 milli at 100000 puts the average back at exactly 100000, so the issued row
 * carries the p8 fixture's `unit_cost_piastres`, and the materials pool is
 * `divRound(4000 × 100000, 1000)` = 400 000 piastres.
 *
 * Timestamps carry non-zero milliseconds on purpose: `convex/lib/validate.ts:16` (`isIsoUtc`) rejects
 * any instant written with `.000Z`, which the Express repo double never checks.
 */
export async function addCycle4Costs(farm: Farm): Promise<void> {
  const item = await farm.post('/inventory-items', {
    name: 'كمبوست الصوبة',
    category: 'compost',
    base_unit: 'kg',
    pack_size_milli: null,
    safety_stock_qty: 0,
    default_unit_cost_piastres: 100000,
    supplier_id: null,
    is_active: true,
  })
  if (item.status !== 201) {
    throw new Error(`inventory item create failed: ${describeResult(item)}`)
  }
  // `optionalStr`/`positiveInt` in `convex/inventory_ops.ts` read a JSON `null` as a value of the wrong
  // type and answer VALIDATION_FAILED, so the optional legs of this body are left out, not nulled.
  const received = await farm.post('/inventory/receive', {
    item_id: '1',
    qty_milli: 4000,
    unit_cost_piastres: 100000,
    occurred_at: '2026-07-16T08:00:00.001Z',
  })
  if (received.status !== 201) {
    throw new Error(`inventory receive failed: ${describeResult(received)}`)
  }
  const issued = await farm.post('/inventory/issue', {
    item_id: '1',
    cycle_id: '4',
    qty_milli: 4000,
    occurred_at: '2026-07-18T08:00:00.001Z',
  })
  if (issued.status !== 201) {
    throw new Error(`inventory issue failed: ${describeResult(issued)}`)
  }
  const harvested = await farm.post('/production', {
    cycle_id: '4',
    grade: 'A',
    flush_no: 1,
    harvest_date: '2026-07-18',
    gross_weight_g: 1300000,
    net_weight_g: 1234567,
    worker_id: '1',
    qty_unit: 'kg',
  })
  if (harvested.status !== 201) {
    throw new Error(`production create failed: ${describeResult(harvested)}`)
  }
}

/**
 * A maintenance ledger row for cycle 4. The p8 twin seeds `status: 'pending'` straight into the repo;
 * `convex/schema.ts:574` only accepts `draft | pending_approval | approved | rejected`, and the
 * approved-only rule that the fix under test depends on keys off `'approved'`, so the unapproved copy
 * here is `'pending_approval'` — the canonical spelling of the same state
 * (`src/lib/data/schema/group-finance.ts:35`).
 *
 * `status: 'approved'` cannot be sent: `convex/lib/resources.ts:579` answers FIELD_DERIVED, so
 * approval goes through `POST /api/expenses/:id/approve` — the step that makes this row money at all.
 */
export function maintenanceExpense(
  amountPiastres: number,
  status: 'draft' | 'pending_approval' = 'pending_approval',
  note = 'maintenance-job',
): Record<string, unknown> {
  return {
    cycle_id: '4',
    expense_type: 'maintenance',
    allocated_from: 'direct',
    amount_piastres: amountPiastres,
    occurred_at: '2026-07-16T09:00:00.001Z',
    payment_method: 'cash',
    status,
    petty_cash_id: null,
    supplier_id: null,
    note,
    receipt_url: null,
  }
}

/** The maintenance schedule row: `p8/farm-harness.ts:34`, field for field. */
export function maintenanceLog(
  costPiastres: number,
  note: string,
  performedAt = '2026-07-16T09:00:00.001Z',
): Record<string, unknown> {
  return {
    asset_id: '1',
    performed_at: performedAt,
    cost_piastres: costPiastres,
    type: 'corrective',
    cycle_id: '4',
    vendor: 'ورشة الصيانة',
    note,
  }
}
