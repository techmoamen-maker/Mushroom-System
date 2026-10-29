import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { OWNER_PIN, WRONG_PIN, startSlice, type Slice } from './harness'

/**
 * INV-8 «المصادقة على السيرفر» and INV-5 «مفيش Web Storage للداتا التجارية» meet at one screen.
 * The lock screen has tests (`src/test/ui/lock.test.tsx`) against a route-table mock, and `/api/auth`
 * has tests against a bare `fetch` (`src/test/backend/p2/auth.test.ts`). Nothing ran the two
 * together: a PIN typed into the real keypad, verified by the real scrypt check on the real server,
 * with the lock the server imposes visible on the screen afterwards.
 */

let slice: Slice

beforeAll(async () => {
  slice = await startSlice('lock')
})

afterAll(async () => {
  await slice.close()
})

/** The keypad keeps the four digits a user typed (PLAN §4.1), so every attempt clears first. */
async function enterPin(pin: string): Promise<void> {
  const keypad = screen.getByTestId('pin-keypad')
  await userEvent.click(within(keypad).getByRole('button', { name: COPY.lock.clear }))
  for (const digit of pin) {
    await userEvent.click(within(keypad).getByRole('button', { name: digit }))
  }
}

async function submit(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: COPY.lock.enter }))
}

async function pickOwner(): Promise<void> {
  await userEvent.click(await screen.findByText(/مؤمن/))
}

/**
 * RTL cleanup unmounts between tests, so each test opens its own screen. The *server* keeps its
 * state (one repo for the file), which is the point: a mount is a reload, not a reset.
 */
async function mountLock(): Promise<void> {
  await slice.connect()
  slice.mountAt('/lock')
  await pickOwner()
}

describe('the lock screen and the auth server are one system', () => {
  it('a wrong PIN is refused by the server, named on screen, and counted there', async () => {
    await mountLock()
    await enterPin(WRONG_PIN)
    await submit()

    expect(await screen.findByText(COPY.lock.wrongPin)).toBeInTheDocument()
    // Still locked: no dashboard leaked through and the route never moved.
    expect(window.location.pathname).toBe('/lock')
    expect(screen.queryByText(COPY.dash.title)).toBeNull()

    // The server's own counter, read out of the store the routes write to.
    const user = await slice.repo.get('users', '1')
    expect(user?.['failed_attempts']).toBe(1)
    expect(user?.['locked_until']).toBeNull()
    expect(user?.['last_login_at']).toBeNull()
  })

  it('the fifth wrong PIN locks the account, and the correct PIN is then refused too', async () => {
    // A fresh mount of a farm that already has one failure: reopening the screen does not reset the
    // server's counter, and crossing `MAX_LOGIN_ATTEMPTS` (`api/lib/context.ts:23`) is the point.
    await mountLock()
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await enterPin(WRONG_PIN)
      await submit()
      await waitFor(() => expect(window.location.pathname).toBe('/lock'))
    }
    const locked = await slice.repo.get('users', '1')
    expect(locked?.['failed_attempts']).toBe(5)
    expect(typeof locked?.['locked_until']).toBe('string')

    await enterPin(OWNER_PIN)
    await submit()
    // A lock the client cannot talk its way out of: the right PIN, after the fifth, is still refused.
    expect(await screen.findByText(COPY.lock.locked)).toBeInTheDocument()
    expect(screen.queryByText(COPY.dash.title)).toBeNull()
  })

  it('a reload of a deep link lands on /lock with no token and no bypass', async () => {
    // A new runtime over the same database: the cache survives, the session token cannot.
    await slice.connect()
    slice.mountAt('/cycles/4')
    expect(window.location.pathname).toBe('/lock')
    // The tiles come from the live `/api/auth/users`; nothing about the session is stored locally.
    await pickOwner()
    expect(screen.getByText(COPY.lock.serverVerifyNote)).toBeInTheDocument()
  })
})
