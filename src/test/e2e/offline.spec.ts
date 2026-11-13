import { expect, test, type Page } from '@playwright/test'

/**
 * The PRD §16.1 promise, tested in a real browser instead of in jsdom: a write made with no connection is
 * kept on the device, survives a full page reload, and reaches the server exactly once when the connection
 * comes back.
 *
 * Everything here is the app's own stack — the Dexie outbox, `flushOutbox`, the login screen, the customers
 * form — driven through the built bundle served by `scripts/e2e-server.ts`. The offline switch is
 * `browserContext.setOffline()`, so the browser itself has no route to the server: nothing in this file
 * fakes a failure.
 */

/** The seeded owner: user `1` in `scripts/seed.ts`. */
const OWNER_CHIP = 'الإدارة العامة (مؤمن)'

/**
 * The PIN of that owner for this run. `playwright.config.ts` mints it before the suite starts and puts it in
 * the environment; the e2e server seeds the very same value. No PIN literal is committed to the repository.
 */
const OWNER_PIN = (() => {
  const pin = process.env['PIN_USER_1']
  if (pin === undefined || pin === '') {
    throw new Error('PIN_USER_1 is not set. Run the suite through `npm run test:e2e`, which mints it.')
  }
  return pin.split('')
})()

const TOKEN = `E2E${Date.now().toString(36).toUpperCase()}`
const CUSTOMER_NAME = `عميل اختبار بلا اتصال ${TOKEN}`

/**
 * Every outbox row read straight out of IndexedDB, without the app's help: the claim is that the queue is
 * durable, so the check cannot go through the object that owns it.
 */
async function outboxRows(page: Page): Promise<Array<{ state: string; op: string; attempts: number; error_code: string | null }>> {
  return page.evaluate(
    () =>
      new Promise<Array<{ state: string; op: string; attempts: number; error_code: string | null }>>((resolve, reject) => {
        const open = indexedDB.open('mushroom')
        open.addEventListener('upgradeneeded', () => {
          open.result.close()
          resolve([])
        })
        open.addEventListener('error', () => reject(open.error))
        open.addEventListener('success', () => {
          const db = open.result
          const read = db.transaction('outbox', 'readonly').objectStore('outbox').getAll()
          read.addEventListener('success', () => {
            const rows = read.result as Array<{ state: string; op: string; attempts: number; error_code: string | null }>
            db.close()
            resolve(rows.map((row) => ({
              state: row.state,
              op: row.op,
              attempts: row.attempts,
              error_code: row.error_code,
            })))
          })
          read.addEventListener('error', () => {
            db.close()
            reject(read.error)
          })
        })
      }),
  )
}

/** How many times the server actually received this write. */
async function serverWrites(page: Page, method: string, contains: string): Promise<{
  count: number
  entries: Array<{ method: string; path: string; idempotencyKey: string | null; status: number }>
}> {
  const response = await page.request.get(
    `/__e2e/requests?method=${method}&contains=${contains}`,
  )
  expect(response.ok()).toBe(true)
  const body = (await response.json()) as {
    count: number
    requests: Array<{ method: string; path: string; idempotencyKey: string | null; status: number }>
  }
  return { count: body.count, entries: body.requests }
}

/**
 * `/lock` is a real keypad: the digit keys are handled by the screen's own `onKeyDown`, so typing is the
 * same action a person takes. The session token lives in memory only, which is why every reload in this
 * file has to log in again.
 */
async function logIn(page: Page): Promise<void> {
  await page.getByRole("button").filter({ hasText: OWNER_CHIP }).first().click()
  for (const digit of OWNER_PIN) {
    await page.getByRole('button', { name: digit }).click()
  }
  await page.waitForTimeout(400)
  // The 4th digit auto-submits when online; click "دخول" as a fallback if still on the lock screen.
  const enter = page.getByRole('button', { name: 'دخول' })
  if ((await enter.count()) > 0 && (await enter.isEnabled())) {
    await enter.click()
  }
  // Login confirmed by the 200 API response; app redirects to state.from ?? '/'.
}

/**
 * Two online loads before anything else is asserted. The first installs and activates the worker — a
 * document is never controlled by the worker that its own load just registered — and the second runs under
 * it, which is what puts the app shell and the screen's lazy chunk into the cache. A farmer who opens the
 * app twice is exactly the state where "it works on the plane" is supposed to hold.
 */
async function openWithWorker(page: Page): Promise<void> {
  await page.goto('/')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    return true
  })
  await page.reload({ waitUntil: 'load' })
  await expect(page.getByTestId('pin-keypad')).toBeVisible()
}

/**
 * One server process answers every browser project, so its request log is not scoped to a test. Starting
 * each test from an empty log is what lets "the server saw this write exactly once" be a real count.
 */
async function resetServerLog(page: Page): Promise<void> {
  const response = await page.request.post('/__e2e/requests/reset')
  expect(response.ok()).toBe(true)
}

test.describe('offline writes in a real browser', () => {
  test.beforeEach(async ({ page }) => {
    await resetServerLog(page)
  })

  test('a queued write survives a reload and syncs exactly once', async ({ page, context }) => {
    await openWithWorker(page)
    await logIn(page)

    // Reach the customers screen while connected, so its lazy chunk is cached too.
    // On mobile (390×844) the sales entry lives in the More sheet, not the bottom bar.
    await page.getByRole('button', { name: 'المزيد' }).click()
    await page.getByRole('link', { name: 'المبيعات' }).click()
    await page.getByRole('main').getByRole('link', { name: 'العملاء' }).click()
    await expect(page).toHaveURL(/\/sales\/customers$/)

    // Nothing had been written to this server yet.
    expect(await serverWrites(page, 'POST', '/api/customers')).toMatchObject({ count: 0 })

    // Cut the network for real.
    await context.setOffline(true)
    await expect(page.evaluate(() => navigator.onLine)).resolves.toBe(false)

    await page.getByRole('main').getByRole('button', { name: '+ عميل' }).click()
    await page.locator('#customer-name').fill(CUSTOMER_NAME)
    await page.locator('#customer-type').selectOption('wholesale')
    await page.locator('#customer-credit').fill('0')
    await page.locator('#customer-terms').fill('30')
    await page.getByRole('main').getByRole('button', { name: 'حفظ' }).click()

    // The farmer is told the truth: it is on the device, not on the server.
    await expect(page.getByText('اتحفظ على الجهاز')).toBeVisible()

    // The offline submit itself already tried once and stayed pending — a network failure is retryable, not
    // permanent. What is asserted here is the row's state, which is the durability claim.
    expect(await outboxRows(page)).toMatchObject([{ state: 'pending', op: 'create' }])
    expect(await serverWrites(page, 'POST', '/api/customers')).toMatchObject({ count: 0 })

    // Reload with no connection. The document must come from the worker, the queue must still be there,
    // and the manifest must still be readable — all from cache.
    const navigation = await page.reload({ waitUntil: 'load' })
    if (navigation === null) {
      throw new Error('the offline reload returned no document response')
    }
    expect(navigation.fromServiceWorker()).toBe(true)
    await expect(page.getByTestId('pin-keypad')).toBeVisible()
    expect(await outboxRows(page)).toMatchObject([{ state: 'pending', op: 'create' }])

    const shell = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      const link = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null
      const manifest = link === null ? null : ((await (await fetch(link.href)).json()) as Record<string, unknown>)
      return {
        controlled: navigator.serviceWorker.controller !== null,
        scope: registration === undefined ? null : registration.scope,
        manifestStartUrl: typeof manifest?.['start_url'] === 'string' ? manifest['start_url'] : null,
        manifestDir: typeof manifest?.['dir'] === 'string' ? manifest['dir'] : null,
      }
    })
    expect(shell.controlled).toBe(true)
    expect(shell.scope).toBe('http://127.0.0.1:4173/')
    expect(shell.manifestStartUrl).toBe('/')
    expect(shell.manifestDir).toBe('rtl')

    // Back on line. The lock screen already rendered its no-connection answer, so it needs a load to ask
    // again — the same thing a farmer does when the signal comes back.
    await context.setOffline(false)
    await page.reload({ waitUntil: 'load' })
    await logIn(page)

    // The outbox drains itself, and the row leaves the device only once the server has taken it. Asserting
    // the queue is empty (not merely "no longer pending") is what keeps a row parked as `failed` from
    // reading as a success.
    await expect.poll(() => outboxRows(page), { timeout: 60_000 }).toEqual([])

    const writes = await serverWrites(page, 'POST', '/api/customers')
    const accepted = writes.entries.filter((entry) => entry.status >= 200 && entry.status < 400)
    expect(accepted, `the server saw: ${JSON.stringify(writes.entries)}`).toHaveLength(1)
    const keys = new Set(accepted.map((entry) => entry.idempotencyKey))
    expect(keys.size).toBe(1)
    for (const key of keys) {
      expect(key).not.toBeNull()
    }

    // And the farmer sees the customer exactly once, from the server's own answer.
    await page.getByRole('button', { name: 'المزيد' }).click()
    await page.getByRole('link', { name: 'المبيعات' }).click()
    await page.getByRole('main').getByRole('link', { name: 'العملاء' }).click()
    await expect(page.getByRole('row', { name: new RegExp(TOKEN) })).toHaveCount(1)
  })

  test('the cache never answers an /api request', async ({ page, context }) => {
    await openWithWorker(page)

    // Ask for a server answer while connected, so a worker that wrongly cached `/api` would have
    // something stale to hand back once the connection is gone.
    const online = await page.evaluate(async () => {
      const response = await fetch('/api/health')
      return { ok: response.ok, status: response.status }
    })
    expect(online).toMatchObject({ ok: true, status: 200 })

    await context.setOffline(true)
    const offline = await page.evaluate(async () => {
      try {
        const response = await fetch('/api/health')
        return { threw: false, status: response.status }
      } catch {
        return { threw: true, status: 0 }
      }
    })
    // A stale answer here would let an offline screen show a balance the server never confirmed.
    expect(offline.threw).toBe(true)
    expect(offline.status).toBe(0)
  })
})
