import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ClientError } from '../../../src/lib/errors'
import { backoffMs, enqueueWrite, flushOutbox, type OutboxClient } from '../../../src/lib/data/outbox'
import { createDb, type MushroomDb, type OutboxRow } from '../../../src/lib/data/db'
import { installRuntime, jsonResponse, MockServer, teardownRuntime } from '../ui/mock-server'

/**
 * INV-4 («مفيش خطأ متبلّع», prd.md:910) says a write that keeps failing has to surface, and
 * PLAN-backend.md:517 gives it a death: `MAX_ATTEMPTS = 10` after which the row becomes
 * `state:'failed'` and reaches `/outbox-failed`.
 *
 * `src/lib/data/outbox.ts:126` declares `MAX_ATTEMPTS` and never reads it — the only occurrence
 * in the repository. The retryable branch (:205-215) increments `attempts`, schedules a backoff
 * and leaves `state` at `'pending'` forever. So the row never becomes `'failed'`,
 * `src/screens/OutboxFailed.tsx` — the only failure UI in the product — lists nothing, the sync
 * badge never reads `failed`, and a farm that lost one day of harvest records discovers it when
 * the owner asks where the milk money went.
 */

const RETRYABLE = new ClientError({
  code: 'NETWORK_OFFLINE',
  message: 'الشبكة مش متاحة',
  status: 0,
  retryable: true,
})

class AlwaysFailingClient implements OutboxClient {
  calls = 0

  async post(): Promise<never> {
    this.calls += 1
    throw RETRYABLE
  }

  async patch(): Promise<never> {
    return this.post()
  }

  async delete(): Promise<never> {
    return this.post()
  }
}

let db: MushroomDb
let client: AlwaysFailingClient
let clock: number

beforeEach(async () => {
  db = createDb(`outbox-death-${Math.random().toString(36).slice(2)}`)
  await db.delete()
  await db.open()
  client = new AlwaysFailingClient()
  clock = Date.parse('2026-10-24T09:00:00.000Z')
})

afterEach(() => {
  teardownRuntime()
})

async function row(): Promise<OutboxRow> {
  const rows = await db.outbox.toArray()
  if (rows.length !== 1) {
    throw new Error(`expected one outbox row, found ${rows.length}`)
  }
  return rows[0] as OutboxRow
}

/** One drain per attempt, with the clock pushed past the 60 s backoff cap each time. */
async function drain(times: number): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    clock += 61_000
    await flushOutbox(db, client, { now: () => clock })
  }
}

async function enqueueExpense(): Promise<void> {
  await enqueueWrite(db, {
    collection: 'expenses',
    op: 'create',
    docId: 'e-dead',
    payload: {
      cycle_id: '4',
      expense_type: 'general',
      amount_piastres: 50000,
      occurred_at: '2026-10-24T09:00:00.001Z',
      payment_method: 'cash',
    },
    idempotencyKey: 'fixed-key-for-death-path',
  })
}

describe('a permanently failing write dies instead of retrying forever', () => {
  it('keeps the row pending and scheduled inside the attempt budget', async () => {
    await enqueueExpense()
    await drain(3)
    const current = await row()
    expect(current.attempts).toBe(3)
    expect(current.state).toBe('pending')
    expect(current.next_retry_at).toBe(clock + backoffMs(3))
  })

  it('gives up after ten attempts and marks the row failed', async () => {
    await enqueueExpense()
    await drain(10)
    const current = await row()
    // Guards the fix at src/lib/data/outbox.ts:206: `attempts >= MAX_ATTEMPTS` now ends the row, so
    //   attempt 10 is the last one. `MAX_ATTEMPTS` was declared and never read before it.
    expect(current.state).toBe('failed')
    expect(current.attempts).toBe(10)
  })

  it('stops sending on the eleventh drain once the row has died', async () => {
    await enqueueExpense()
    await drain(10)
    const sentAtDeath = client.calls
    expect(sentAtDeath).toBe(10)
    await drain(1)
    // A dead row must not keep the device dialling the same failing request every minute.
    // Guards the same branch from the caller's side: a dead row leaves `flushOutbox`'s pickup set,
    //   so the farm stops paying for a write that will never succeed.
    expect(client.calls).toBe(sentAtDeath)
  })

  it('exposes the dead row to the failure screen, not just to the console', async () => {
    await enqueueExpense()
    await drain(10)
    const failed = await db.outbox.where('state').equals('failed').toArray()
    // This query is what `src/screens/OutboxFailed.tsx:63` runs, and INV-4's user-visible half
    //   depends on it being non-empty: a dead row must reach the farmer's failure screen.
    expect(failed.length).toBe(1)
  })
})

describe('backoff', () => {
  it('doubles from one second and stops at the sixty second cap', () => {
    expect(backoffMs(1)).toBe(1_000)
    expect(backoffMs(4)).toBe(8_000)
    expect(backoffMs(30)).toBe(60_000)
  })
})

describe('a retried row carries the idempotency key it was created with', () => {
  it('keeps the same key across automatic retries', async () => {
    const recorder = new KeyRecorder()
    await enqueueWrite(db, {
      collection: 'expenses',
      op: 'create',
      docId: 'e-auto',
      payload: { amount_piastres: 1000 },
      idempotencyKey: 'stable-key',
    })
    for (let index = 0; index < 3; index += 1) {
      clock += 61_000
      await flushOutbox(db, recorder, { now: () => clock })
    }
    // `db.ts:26` promises the key outlives the attempt, so the server can recognise the replay.
    expect(recorder.keys).toEqual(['stable-key', 'stable-key', 'stable-key'])
  })

  it('re-uses the stored key when the owner retries from the failure screen', async () => {
    const server = new MockServer()
      .onJson('GET', '/api/expenses', { data: [], next_cursor: null })
      .on('POST', '/api/expenses', () => jsonResponse({ data: { id: 'e-dead', rev: 1 } }, 201))
    const { runtime, db: runtimeDb } = installRuntime('key-reuse', server, ['expenses'])
    // `enqueueWrite`, not `submitWrite`: nothing may reach the server before the retry, so the
    // single POST below can only be the retry and the assertion cannot match the original.
    const queued = await enqueueWrite(runtimeDb, {
      collection: 'expenses',
      op: 'create',
      docId: 'e-dead',
      payload: { amount_piastres: 50000 },
      idempotencyKey: 'key-of-the-original-attempt',
    })
    // The row only reaches `failed` by hand today, because nothing sets it — the defect above.
    await runtimeDb.outbox.update(queued.seq as number, { state: 'failed' })

    await runtime.retryFailed(queued.seq as number)

    // Asserted on the re-queued row, which is what `sendRow` will put on the wire: `pump()` is
    // fired with `void` from `submitWrite`, so waiting on the socket here would race the test.
    const after = await runtimeDb.outbox.toArray()
    expect(after.length).toBe(1)
    // `src/lib/data/db.ts:26` documents the field as "Persisted so a retry can never create the
    // record twice." `retryFailed` deletes the row and re-submits without the key, so
    // `enqueueWrite` mints a fresh one: a create whose response was lost duplicates the record.
    // Guards the fix at src/hooks/runtime.ts:231: the re-enqueue carries `row.idempotency_key`, so a
    //   retry is the same intent, not a second one.
    expect(after[0]?.idempotency_key).toBe('key-of-the-original-attempt')
    teardownRuntime()
  })
})

/** Records the key each attempt carries, and fails the way a dropped network does. */
class KeyRecorder implements OutboxClient {
  readonly keys: string[] = []

  async post(_path: string, _body: unknown, options?: { idempotencyKey?: string }): Promise<never> {
    this.keys.push(options?.idempotencyKey ?? '(none)')
    throw RETRYABLE
  }

  async patch(): Promise<never> {
    throw RETRYABLE
  }

  async delete(): Promise<never> {
    throw RETRYABLE
  }
}
