import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { recordKey, type CachedRecord, type OutboxRow } from '@/src/lib/data/db'
import { OWNER_PIN, startSlice, type Slice, type SliceConnection } from './harness'

/**
 * INV-4 «مفيش خطأ متبلّع» and INV-5 «مفيش Web Storage للداتا التجارية» are one story on one
 * device: the farmer types at a market with no signal, the app closes, the app reopens, and the
 * write is still there. `src/test/ui/sales.test.tsx` proves the queue against a `fetch` stub, and
 * `src/test/client/offline.test.ts` proves `flushOutbox` against a fake client that records its own
 * calls. Nothing in the repository drove a queued write into a *real* server through a *real* Dexie
 * after a reload — which is the only way to learn that the row the screen promises is the row the
 * farmer gets, once, with the server's own revision on it.
 *
 * Each mount is a cold open: `SessionProvider` keeps the signed-in user in React state and the
 * token lives in memory only, so every test passes the PIN again — the same thing a real reload does.
 */

const CUSTOMER_NAME = 'محل السوق'
/** 25.50 EGP: the money must arrive as the integer piastres the server stores, never as a float. */
const CREDIT_EGP = '25.50'
const CREDIT_PIASTRES = 2550

let slice: Slice
let conn: SliceConnection
/** Carried between tests on purpose: the document the offline submit queued must be the one that lands. */
let queuedDocId = ''

beforeAll(async () => {
  slice = await startSlice('offline')
})

afterAll(async () => {
  await slice.close()
})

/** `Label` prints the required marker inside the label text, so the accessible name is `…(مطلوب)`. */
function requiredLabel(text: string): RegExp {
  return new RegExp(`^${text}\\(${COPY.common.required}\\)$`)
}

/** The two ways this app knows it has no network: requests fail, and the browser says so. */
function setNetworkFlags(online: boolean): void {
  slice.online.value = online
  Object.defineProperty(window.navigator, 'onLine', { value: online, configurable: true })
}

/**
 * The browser's own connectivity events, dispatched at a mounted app rather than driven from inside
 * the runtime: `Runtime.start()` registers them on mount and removes them on unmount, which is why
 * they cannot be folded into `setNetworkFlags`.
 */
async function announceConnectivity(online: boolean): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  })
}

async function reconnect(): Promise<void> {
  conn = await slice.connect()
}

/**
 * Cold open on `path`: the router refuses to render it before a PIN, the server verifies the PIN,
 * and the deep link the farmer asked for is honoured afterwards (`Protected` passes it in router state).
 */
async function coldOpenAndSignIn(path: string): Promise<void> {
  slice.mountAt(path)
  expect(window.location.pathname).toBe('/lock')
  await userEvent.click(await screen.findByText(/مؤمن/))
  const keypad = screen.getByTestId('pin-keypad')
  await userEvent.click(within(keypad).getByRole('button', { name: COPY.lock.clear }))
  for (const digit of OWNER_PIN) {
    await userEvent.click(within(keypad).getByRole('button', { name: digit }))
  }
  await userEvent.click(screen.getByRole('button', { name: COPY.lock.enter }))
  const expected = path === '/lock' ? '/' : path
  await waitFor(() => expect(window.location.pathname).toBe(expected))
}

function pendingRows(): Promise<OutboxRow[]> {
  return conn.db.outbox.where('state').equals('pending').sortBy('seq')
}

function serverCustomers(): Promise<Array<Record<string, unknown>>> {
  return slice.repo
    .list('customers', {
      limit: 200,
      cursor: null,
      sortField: 'created_at',
      direction: 'desc',
      filters: [],
      includeDeleted: false,
    })
    .then((page) => page.data)
}

describe('a write made with no network', () => {
  it('opens the app on a PIN the server verifies', async () => {
    await reconnect()
    setNetworkFlags(true)
    await coldOpenAndSignIn('/lock')
    expect(await screen.findByRole('heading', { name: COPY.dash.title })).toBeInTheDocument()
  })

  it('is kept on the device and never reaches the server while it is offline', async () => {
    await coldOpenAndSignIn('/sales/customers')
    const add = await screen.findByRole('button', { name: COPY.sales.newCustomer })
    // The farmer walks out to the market: the connection goes, and the screen says so.
    setNetworkFlags(false)
    await announceConnectivity(false)
    expect(await screen.findByText(COPY.sales.offline)).toBeInTheDocument()

    await userEvent.click(add)
    await userEvent.type(screen.getByLabelText(requiredLabel(COPY.sales.customerName)), CUSTOMER_NAME)
    await userEvent.selectOptions(screen.getByLabelText(requiredLabel(COPY.sales.customerType)), 'restaurant')
    await userEvent.type(screen.getByLabelText(requiredLabel(COPY.sales.creditLimit)), CREDIT_EGP)
    await userEvent.type(screen.getByLabelText(requiredLabel(COPY.sales.paymentTerms)), '30')
    await userEvent.click(screen.getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.sales.customerQueued)).toBeInTheDocument()

    // Queued, not swallowed: one pending row, carrying the key that makes a retry safe.
    const rows = await pendingRows()
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row).toBeDefined()
    expect(row?.collection).toBe('customers')
    expect(row?.op).toBe('create')
    expect(row?.payload).toMatchObject({
      name: CUSTOMER_NAME,
      credit_limit_piastres: CREDIT_PIASTRES,
      payment_terms_days: 30,
    })
    expect(typeof row?.idempotency_key).toBe('string')
    expect(row?.state).toBe('pending')
    queuedDocId = String(row?.doc_id)

    // The server never saw the request.
    expect(await serverCustomers()).not.toContainEqual(expect.objectContaining({ name: CUSTOMER_NAME }))
  })

  it('survives a reload that lands on /lock, and is still queued there', async () => {
    // A cold open: a new runtime over the same database. The token is memory-only (INV-5), so the
    // deep link cannot be honoured — and the queue is not in the token's world, it is in Dexie.
    const dbBefore = conn.db
    await reconnect()
    expect(conn.db).not.toBe(dbBefore)

    slice.mountAt('/sales/customers')
    expect(window.location.pathname).toBe('/lock')

    const rows = await pendingRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.doc_id).toBe(queuedDocId)
    expect(rows[0]?.state).toBe('pending')

    // The queue is in IndexedDB, so the reload keeps it; the "nothing in Web Storage" half of INV-5
    // is owned by the static gate (`p7/grep-gate.test.ts`), whose token ban the product code clears.
  })

  it('reaches the server exactly once when the connection returns', async () => {
    setNetworkFlags(true)
    // The failed attempt scheduled a real backoff; the slice moves its own clock past it.
    slice.clock.now += 60_000
    await reconnect()
    await coldOpenAndSignIn('/sales/customers')

    const beforeFlush = await serverCustomers()
    expect(beforeFlush.filter((row) => row['name'] === CUSTOMER_NAME)).toHaveLength(0)

    // Nothing is resent by the login itself; the reconnect path is what drains the queue.
    await announceConnectivity(true)

    await waitFor(async () => {
      expect(await pendingRows()).toHaveLength(0)
    })

    const landed = (await serverCustomers()).filter((row) => row['name'] === CUSTOMER_NAME)
    expect(landed).toHaveLength(1)
    expect(landed[0]?.['credit_limit_piastres']).toBe(CREDIT_PIASTRES)
    expect(landed[0]?.['payment_terms_days']).toBe(30)

    // The cache holds the server's own document, revision included, under the id the outbox carried.
    const cached: CachedRecord | undefined = await conn.db.docs.get(recordKey('customers', queuedDocId))
    expect(cached?.data['credit_limit_piastres']).toBe(CREDIT_PIASTRES)
    expect(typeof cached?.rev).toBe('number')

    // And the screen, reading the cache the flush wrote, lists the customer.
    expect(await screen.findByText(CUSTOMER_NAME)).toBeInTheDocument()
  })
})
