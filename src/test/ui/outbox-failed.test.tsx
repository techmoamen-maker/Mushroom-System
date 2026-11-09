import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { OutboxFailedScreen } from '@/src/screens/OutboxFailed'
import { enqueueWrite } from '@/src/lib/data/outbox'
import { createDb } from '@/src/lib/data/db'
import { Runtime, setRuntime } from '@/src/hooks/runtime'
import { errorResponse, MockServer } from './mock-server'
import { renderWithProviders } from './render'

/**
 * `/outbox-failed` is the user-visible half of INV-4 («مفيش خطأ متبلّع»): a write the server
 * refused is rolled back in the cache and has to be listed here, in the server's own Arabic,
 * with two honest moves. Nothing tested it — the screen was imported by the router and by no
 * test at all, and `src/lib/data/outbox.ts:126` never reads `MAX_ATTEMPTS`, so the query this
 * screen runs (`state === 'failed'`) only ever empties.
 */

let clock = Date.parse('2026-10-24T09:00:00.000Z')

function serverFailingForever(status = 500): MockServer {
  return new MockServer()
    .onJson('GET', '/api/expenses', { data: [], next_cursor: null })
    .on('POST', '/api/expenses', () =>
      errorResponse('INTERNAL', 'حصل خطأ غير متوقع، جرّب تاني', status, { retryable: true }),
    )
}

function mount(server: MockServer, tag: string): Runtime {
  const db = createDb(`ui-${tag}-${Math.random().toString(36).slice(2)}`)
  const runtime = new Runtime({
    db,
    fetchImpl: server.handle,
    collections: ['expenses'],
    flushIntervalMs: 60_000,
    pullIntervalMs: 60_000,
    now: () => clock,
  })
  // A queue only drains inside a session: pumping without one would answer 401 and park every write as
  // failed, which is why the offline client waits for the sign-in. This screen is reached by a signed-in
  // farmer whose server keeps failing, so the runtime is given the session it would have.
  runtime.setToken('session-token')
  setRuntime(runtime)
  return runtime
}

async function queueExpense(runtime: Runtime, docId: string): Promise<void> {
  await enqueueWrite(runtime.db, {
    collection: 'expenses',
    op: 'create',
    docId,
    payload: { amount_piastres: 50000 },
    idempotencyKey: `key-${docId}`,
  })
}

beforeEach(() => {
  clock = Date.parse('2026-10-24T09:00:00.000Z')
})

afterEach(() => {
  setRuntime(null)
  vi.useRealTimers()
})

describe('the rejected-writes screen', () => {
  it('lists a rejected row with the server message, the code and the attempt count', async () => {
    const runtime = mount(serverFailingForever(), 'outbox-list')
    await runtime.db.outbox.add({
      id: 'row-1',
      collection: 'expenses',
      op: 'create',
      doc_id: 'GH01-E-14',
      payload: { amount_piastres: 50000 },
      if_match: null,
      idempotency_key: 'row-1',
      base_doc: null,
      attempts: 3,
      next_retry_at: 0,
      state: 'failed',
      error_code: 'VALIDATION_FAILED',
      error_message: 'المبلغ لازم يكون رقم صحيح',
    })
    renderWithProviders(<OutboxFailedScreen />)

    expect(await screen.findByText('GH01-E-14')).toBeInTheDocument()
    expect(screen.getByText('البيانات المدخلة غير صحيحة')).toBeInTheDocument()
    expect(screen.queryByText('VALIDATION_FAILED')).not.toBeInTheDocument()
    expect(screen.getByText('المبلغ لازم يكون رقم صحيح')).toBeInTheDocument()
    expect(screen.getByText(`${COPY.sync.attempts}: 3`)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: COPY.nav.failedWrites })).toBeInTheDocument()
  })

  it('keeps a mixed-direction identifier readable inside Arabic prose', async () => {
    const runtime = mount(serverFailingForever(), 'outbox-bidi')
    await runtime.db.outbox.add({
      id: 'row-2',
      collection: 'expenses',
      op: 'create',
      doc_id: 'INV-2026-0142',
      payload: {},
      if_match: null,
      idempotency_key: 'row-2',
      base_doc: null,
      attempts: 1,
      next_retry_at: 0,
      state: 'failed',
      error_code: 'INTERNAL',
      error_message: 'حصل خطأ غير متوقع، جرّب تاني',
    })
    renderWithProviders(<OutboxFailedScreen />)

    const iso = await screen.findByText('INV-2026-0142')
    expect(iso.closest('bdi')).toHaveAttribute('dir', 'ltr')
  })

  it('says so when nothing was rejected, instead of an empty list', async () => {
    mount(serverFailingForever(), 'outbox-empty')
    renderWithProviders(<OutboxFailedScreen />)
    expect(await screen.findByText(COPY.sync.failedEmpty)).toBeInTheDocument()
  })

  it('sends the row back through retryFailed when the owner presses retry', async () => {
    const user = userEvent.setup()
    const runtime = mount(serverFailingForever(), 'outbox-retry')
    const seq = await runtime.db.outbox.add({
      id: 'row-3',
      collection: 'expenses',
      op: 'create',
      doc_id: 'e-3',
      payload: { amount_piastres: 50000 },
      if_match: null,
      idempotency_key: 'row-3',
      base_doc: null,
      attempts: 10,
      next_retry_at: 0,
      state: 'failed',
      error_code: 'INTERNAL',
      error_message: 'حصل خطأ غير متوقع، جرّب تاني',
    })
    const retry = vi.spyOn(runtime, 'retryFailed').mockResolvedValue(undefined)
    renderWithProviders(<OutboxFailedScreen />)

    const button = await screen.findByRole('button', { name: COPY.sync.retryRow })
    expect(button).toBeEnabled()
    await user.click(button)
    await waitFor(() => {
      expect(retry).toHaveBeenCalledWith(seq)
    })
  })

  it('refuses to re-queue a rejected row while another write is still unsent', async () => {
    const runtime = mount(serverFailingForever(), 'outbox-disabled')
    await runtime.db.outbox.add({
      id: 'row-4',
      collection: 'expenses',
      op: 'create',
      doc_id: 'e-4',
      payload: {},
      if_match: null,
      idempotency_key: 'row-4',
      base_doc: null,
      attempts: 1,
      next_retry_at: 0,
      state: 'failed',
      error_code: 'INTERNAL',
      error_message: 'حصل خطأ غير متوقع، جرّب تاني',
    })
    await queueExpense(runtime, 'e-pending')
    await runtime.countRows()
    renderWithProviders(<OutboxFailedScreen />)

    const button = await screen.findByRole('button', { name: COPY.sync.retryRow })
    expect(button).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(`${COPY.sync.pendingCount}: 1`)
  })

  it('reaches this screen by itself, without a hand-written failed row', async () => {
    const runtime = mount(serverFailingForever(), 'outbox-reachable')
    await queueExpense(runtime, 'e-dead')
    for (let attempt = 0; attempt < 10; attempt += 1) {
      clock += 61_000
      await runtime.pump()
    }
    const dead = await runtime.db.outbox.where('state').equals('failed').toArray()
    // Guards the path, not just the screen: src/lib/data/outbox.ts:206 ends a row at MAX_ATTEMPTS, so
    //   the write that fails ten times really does arrive here. With `state` left `pending`, this
    //   screen is unreachable code and the farmer is promised a failure UI that never opens.
    //   Owner: frontend lead (client data layer).
    expect(dead.map((row) => row.doc_id)).toEqual(['e-dead'])

    renderWithProviders(<OutboxFailedScreen />)
    // The heading renders either way, so the claim is about the row, not the title.
    expect(await screen.findByText('e-dead')).toBeInTheDocument()
    expect(screen.queryByText(COPY.sync.failedEmpty)).not.toBeInTheDocument()
  })
})
