import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LockScreen } from '@/src/screens/Lock'
import { COPY } from '@/src/lib/i18n'
import { OWNER_USER, loginResponse, renderWithProviders } from './render'
import { errorResponse, installRuntime, MockServer, teardownRuntime } from './mock-server'

/**
 * PLAN §4.1: the PIN is verified by the server on every open, four digits only,
 * submit blocked until a user and four digits exist, and a device with no stored
 * session cannot unlock offline (`src/test/ui/offline-unlock.test.tsx` covers the
 * stored-session path) — never a fake success.
 *
 * FE-3: the users are role cards (managers row one, then supervisor/operator)
 * and the fourth keypad press submits automatically — Enter is only a fallback.
 */
function lockOnly(tag: string): MockServer {
  const server = new MockServer()
  installRuntime(tag, server)
  server.onJson('GET', '/api/auth/users', {
    data: [{ id: OWNER_USER.id, name: OWNER_USER.name, color: '#1d3f28' }],
    refresh_hint_ms: 300_000,
  })
  return server
}

/** Four accounts in scrambled server order — the grid must regroup them by role. */
function lockWithRoles(tag: string): MockServer {
  const server = new MockServer()
  installRuntime(tag, server)
  server.onJson('GET', '/api/auth/users', {
    data: [
      { id: '3', name: 'المشرف المناوب', color: '059669', role: 'supervisor' },
      { id: '1', name: 'الإدارة العامة (مؤمن)', color: '8B5CF6', role: 'owner' },
      { id: '4', name: 'المشغل الفني', color: 'D97706', role: 'harvesting_lead' },
      { id: '2', name: 'الإدارة العامة (محمود)', color: '2563EB', role: 'owner' },
    ],
    refresh_hint_ms: 300_000,
  })
  return server
}

/** `/lock` plus a marker route so a successful unlock is observable. */
function LockRoutes(): React.JSX.Element {
  return (
    <Routes>
      <Route path="/lock" element={<LockScreen />} />
      <Route path="/" element={<p>unlock-target</p>} />
    </Routes>
  )
}

async function typePin(user: ReturnType<typeof userEvent.setup>, pin: string): Promise<void> {
  for (const digit of pin) {
    await user.click(screen.getByRole('button', { name: digit }))
  }
}

function gridNames(): string[] {
  // Stable markers: name + role tag per card (the avatar dot stays aria-hidden).
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="lock-role-grid"] button'),
  ).map((card) => {
    const name = card.querySelector('[data-testid="lock-card-name"]')?.textContent ?? ''
    const role = card.querySelector('[data-testid="lock-card-role"]')?.textContent ?? ''
    return `${name}${role}`
  })
}

function forceOffline(): void {
  Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true })
}

afterEach(() => {
  Reflect.deleteProperty(window.navigator, 'onLine')
  teardownRuntime()
})

describe('F1 — lock screen', () => {
  beforeEach(() => {
    teardownRuntime()
  })

  it('blocks submit until a user and exactly four digits are present', async () => {
    lockOnly('gate')
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    const enter = screen.getByRole('button', { name: COPY.lock.enter })
    expect(enter).toBeDisabled()

    await user.click(await screen.findByRole('button', { name: OWNER_USER.name }))
    expect(enter).toBeDisabled()

    await typePin(user, '739')
    expect(screen.getByRole('button', { name: COPY.lock.enter })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: COPY.lock.clear }))
    expect(screen.getByRole('button', { name: COPY.lock.enter })).toBeDisabled()
  })

  it('submits on its own on the fourth digit — Enter is only a fallback', async () => {
    const server = lockOnly('autosubmit')
    server.onJson('POST', '/api/auth/login', loginResponse())
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    await user.click(await screen.findByRole('button', { name: OWNER_USER.name }))
    await typePin(user, '1234')

    expect(await screen.findByText('unlock-target')).toBeInTheDocument()
    expect(server.countFor('POST', '/api/auth/login')).toBe(1)
  })

  it('groups the role grid — the two managers on row one, then supervisor and operator', async () => {
    lockWithRoles('rolegrid')
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    await screen.findByRole('button', { name: /الإدارة العامة \(مؤمن\)/ })
    expect(gridNames()).toEqual([
      'الإدارة العامة (مؤمن)مالك',
      'الإدارة العامة (محمود)مالك',
      'المشرف المناوبمشرف',
      'المشغل الفنيمسؤول القطف',
    ])
  })

  it('shows the server Arabic on a wrong PIN and keeps the keypad usable', async () => {
    const server = lockOnly('wrong')
    server.on('POST', '/api/auth/login', () =>
      errorResponse('AUTH_INVALID_PIN', 'الرقم السري غلط', 401, { correlationId: 'corr-lock' }),
    )
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    await user.click(await screen.findByRole('button', { name: OWNER_USER.name }))
    await typePin(user, '0000')

    expect(await screen.findByText(COPY.lock.wrongPin)).toBeInTheDocument()
    expect(screen.queryByText('unlock-target')).toBeNull()
    expect(server.countFor('POST', '/api/auth/login')).toBe(1)

    // The digits stay on a wrong PIN; extra presses must not re-submit.
    await user.click(screen.getByRole('button', { name: '5' }))
    expect(server.countFor('POST', '/api/auth/login')).toBe(1)

    await user.click(screen.getByRole('button', { name: COPY.lock.clear }))
    expect(screen.queryByText(COPY.lock.wrongPin)).toBeNull()
    await typePin(user, '1234')
    expect(await screen.findByText(COPY.lock.wrongPin)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/auth/login')).toBe(2)
  })

  it('refuses to unlock without a connection', async () => {
    const server = lockOnly('offline')
    server.onJson('POST', '/api/auth/login', loginResponse())
    forceOffline()
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    await user.click(await screen.findByRole('button', { name: OWNER_USER.name }))
    await typePin(user, '1234')

    expect(await screen.findByText(COPY.lock.offline)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: COPY.lock.enter })).toBeDisabled()
    expect(screen.queryByText('unlock-target')).toBeNull()
    expect(server.countFor('POST', '/api/auth/login')).toBe(0)
  })

  it('unlocks with a server-accepted PIN and lands on the app', async () => {
    const server = lockOnly('success')
    server.onJson('POST', '/api/auth/login', loginResponse())
    const user = userEvent.setup()
    renderWithProviders(<LockRoutes />, '/lock')

    await user.click(await screen.findByRole('button', { name: OWNER_USER.name }))
    await typePin(user, '739')
    await user.click(screen.getByRole('button', { name: COPY.lock.enter }))
    expect(screen.getByRole('button', { name: COPY.lock.enter })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '1' }))

    expect(await screen.findByText('unlock-target')).toBeInTheDocument()
    expect(server.countFor('POST', '/api/auth/login')).toBe(1)
  })
})
