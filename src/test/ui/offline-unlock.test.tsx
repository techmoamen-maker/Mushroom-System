import { afterEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LockScreen } from '@/src/screens/Lock'
import { COPY } from '@/src/lib/i18n'
import { getRuntime } from '@/src/hooks/runtime'
import { useSession } from '@/src/hooks/useSession'
import { toSessionUser } from '@/src/hooks/api'
import {
  loadDeviceSession,
  MAX_LOCAL_ATTEMPTS,
  saveDeviceSession,
} from '@/src/lib/data/deviceSession'
import type { MushroomDb } from '@/src/lib/data/db'
import { OWNER_USER, loginResponse, renderWithProviders } from './render'
import { installRuntime, MockServer, teardownRuntime } from './mock-server'

/**
 * Offline open: a device that signed in online keeps a server token and an scrypt hash of the PIN,
 * so a cold start with no network can open the same user's cache. An expired session asks for a
 * connection; it never fakes a success.
 */
function forceOffline(): void {
  Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true })
}

function LockRoutes(): React.JSX.Element {
  return (
    <Routes>
      <Route path="/lock" element={<LockScreen />} />
      <Route path="/" element={<p>unlock-target</p>} />
    </Routes>
  )
}

async function seedDevice(
  db: MushroomDb,
  options: { pin?: string; expiresAt?: string } = {},
): Promise<void> {
  await saveDeviceSession(db, {
    token: 'tok-offline',
    expiresAt: options.expiresAt ?? new Date(Date.now() + 86_400_000).toISOString(),
    user: toSessionUser(OWNER_USER),
    pin: options.pin ?? '1234',
  })
}

async function typePin(user: ReturnType<typeof userEvent.setup>, pin: string): Promise<void> {
  for (const digit of pin) {
    await user.click(screen.getByRole('button', { name: digit }))
  }
}

afterEach(() => {
  Reflect.deleteProperty(window.navigator, 'onLine')
  teardownRuntime()
})

describe('offline unlock', () => {
  it('cold-starts with no network and opens with the stored session and the right PIN', async () => {
    const server = new MockServer()
    server.offline = true
    const { db } = installRuntime('offline-open', server)
    await seedDevice(db)
    forceOffline()
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    // The stored session supplies the only card there is.
    expect(await screen.findByRole('button', { name: new RegExp(OWNER_USER.name) })).toBeInTheDocument()
    await typePin(user, '1234')

    expect(await screen.findByText('unlock-target')).toBeInTheDocument()
    expect(getRuntime().api.hasToken()).toBe(true)
    expect(server.calls).toHaveLength(0)
  })

  it('refuses a wrong PIN, locks after the server limit, and keeps the lock after it', async () => {
    const server = new MockServer()
    server.offline = true
    const { db } = installRuntime('offline-wrong', server)
    await seedDevice(db)
    forceOffline()
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    await screen.findByRole('button', { name: new RegExp(OWNER_USER.name) })
    for (let attempt = 1; attempt <= MAX_LOCAL_ATTEMPTS; attempt += 1) {
      await typePin(user, attempt === 1 ? '0000' : '9999')
      if (attempt < MAX_LOCAL_ATTEMPTS) {
        expect(await screen.findByText(COPY.lock.wrongPin)).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: COPY.lock.clear }))
      }
    }

    expect(await screen.findByText(COPY.lock.locked)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: COPY.lock.clear }))
    await typePin(user, '1234')
    expect(await screen.findByText(COPY.lock.locked)).toBeInTheDocument()
    expect(screen.queryByText('unlock-target')).toBeNull()
  })

  it('shows «محتاج نت مرة واحدة عشان تدخل» with a retry button when the session expired offline', async () => {
    const server = new MockServer()
    server.offline = true
    const { db } = installRuntime('offline-expired', server)
    await seedDevice(db, { expiresAt: new Date(Date.now() - 1_000).toISOString() })
    forceOffline()
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    await screen.findByRole('button', { name: new RegExp(OWNER_USER.name) })
    expect(await screen.findByText(COPY.lock.deviceExpired)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: COPY.lock.retry })).toBeInTheDocument()
    expect(getRuntime().api.hasToken()).toBe(false)

    await typePin(user, '1234')
    expect(screen.queryByText('unlock-target')).toBeNull()
    expect(screen.getByText(COPY.lock.deviceExpired)).toBeInTheDocument()
  })
})

describe('stored session lifecycle', () => {
  function Probe(): React.JSX.Element {
    const session = useSession()
    return (
      <div>
        <p data-testid="status">{session.status}</p>
        <button type="button" onClick={() => void session.login('1', '1234')}>do-login</button>
        <button type="button" onClick={() => void session.logout()}>do-logout</button>
        <button type="button" onClick={() => session.markPinChanged()}>do-pin-change</button>
        <button type="button" onClick={() => getRuntime().sessionExpired()}>do-revoke</button>
      </div>
    )
  }

  function signedInServer(): MockServer {
    const server = new MockServer()
    server.onJson('POST', '/api/auth/login', loginResponse())
    server.on('POST', '/api/auth/logout', () => new Response(null, { status: 204 }))
    return server
  }

  it('stores the session after an online login and clears it on revoke', async () => {
    const server = signedInServer()
    const { db } = installRuntime('lifecycle-revoke', server, [])
    const user = userEvent.setup()
    renderWithProviders(<Probe />)

    await user.click(screen.getByRole('button', { name: 'do-login' }))
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'))
    await waitFor(async () => expect(await loadDeviceSession(db)).not.toBeNull())

    await user.click(screen.getByRole('button', { name: 'do-revoke' }))
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('locked'))
    await waitFor(async () => expect(await loadDeviceSession(db)).toBeNull())
  })

  it('clears session and hash on a PIN change', async () => {
    const server = signedInServer()
    const { db } = installRuntime('lifecycle-pin', server, [])
    const user = userEvent.setup()
    renderWithProviders(<Probe />)

    await user.click(screen.getByRole('button', { name: 'do-login' }))
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'))
    await waitFor(async () => expect(await loadDeviceSession(db)).not.toBeNull())

    await user.click(screen.getByRole('button', { name: 'do-pin-change' }))
    await waitFor(async () => expect(await loadDeviceSession(db)).toBeNull())
    expect(screen.getByTestId('status')).toHaveTextContent('ready')
  })

  it('clears the stored session and the whole cache on logout', async () => {
    const server = signedInServer()
    const { db } = installRuntime('lifecycle-logout', server, [])
    await seedDevice(db)
    const user = userEvent.setup()
    renderWithProviders(<Probe />)

    await user.click(screen.getByRole('button', { name: 'do-login' }))
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'))
    await waitFor(async () => expect(await loadDeviceSession(db)).not.toBeNull())

    await user.click(screen.getByRole('button', { name: 'do-logout' }))
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('locked'))
    await waitFor(async () => expect(await db.meta.count()).toBe(0))
    expect(await loadDeviceSession(db)).toBeNull()
    expect(server.countFor('POST', '/api/auth/logout')).toBe(1)
    expect(server.calls.some((call) => call.path === '/api/auth/login')).toBe(true)
  })
})
