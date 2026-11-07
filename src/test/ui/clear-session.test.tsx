import { describe, expect, it } from 'vitest'
import { Runtime } from '@/src/hooks/runtime'
import { MushroomDb } from '@/src/lib/data/db'

/**
 * `clearSession()` wipes the memory-only token *and* the local Dexie cache so the
 * next user who opens the lock screen on a shared device cannot read the previous
 * user's rows. The sync engine repopulates from the server after the next login.
 */
describe('clearSession wipes the local cache', () => {
  it('clears all Dexie tables on logout', async () => {
    const db = new MushroomDb(`clear-test-${Math.random().toString(36).slice(2)}`)
    await db.docs.put({
      key: 'users/1',
      collection: 'users',
      id: '1',
      data: { name: 'previous user' },
      rev: 1,
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    })
    await db.outbox.put({
      id: 'out-1',
      collection: 'users',
      op: 'create',
      doc_id: '1',
      payload: {},
      if_match: null,
      idempotency_key: 'k-1',
      base_doc: null,
      attempts: 0,
      next_retry_at: 0,
      state: 'pending',
      error_code: null,
      error_message: null,
    })
    await db.meta.put({ key: 'app', value: '{}' })

    expect(await db.docs.count()).toBe(1)
    expect(await db.outbox.count()).toBe(1)
    expect(await db.meta.count()).toBe(1)

    const runtime = new Runtime({ db })
    runtime.clearSession()

    // clearSession fires the table clear asynchronously; give it a tick.
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(await db.docs.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await db.meta.count()).toBe(0)
  })
})
